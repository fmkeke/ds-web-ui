#!/usr/bin/env node
/**
 * ds-web-ui server entry — Web chat interface for DeepSeek Harness (DSH).
 *
 * UI faithfully ported from pi-web-ui (same frontend bundle, same WebSocket
 * protocol); the agent backend is swapped from the pi SDK to the DSH runtime
 * spawned over stdio JSON-RPC (server/dsh-client.js). All JavaScript.
 *
 * Env:
 *   DS_WEB_PORT     HTTP port (default 8989)
 *   DS_WEB_CWD      workspace the agent operates in (default: process.cwd())
 *   DS_WEB_DATA_DIR per-client UI state + DSH session JSONL + dsh-key.json
 *                   (default: <home>/.ds-web)
 *   DSH_RUNTIME_BIN explicit path to the dsh-jsonrpc-agent executable
 *   DSH_CORDIS_CONFIG explicit cordis.yml (defaults: next to the runtime)
 *   DEEPSEEK_API_KEY / DEEPSEEK_BASE_URL — inherited by the runtime
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import express from "express";
import { spawn } from "node:child_process";
import { WebSocket, WebSocketServer } from "ws";
import { AgentService, previewKind, workspacePath } from "./agent-service.js";
import { SettingsStore } from "./settings.js";
import { ensureWindowsBash, windowsBashDir } from "./ensure-bash.js";

const argv = process.argv.slice(2);
const argvPort = argv.indexOf("--port");
const PORT = Number(
	argvPort !== -1 && argv[argvPort + 1]
		? argv[argvPort + 1]
		: (process.env.DS_WEB_PORT ?? process.env.PORT ?? 8989),
);
// Auto-open the browser unless opted out (--no-open or DS_WEB_NO_OPEN).
const noOpen = argv.includes("--no-open") || Boolean(process.env.DS_WEB_NO_OPEN);
const argvHost = argv.indexOf("--host");
// Bind host: loopback by default. Set DS_WEB_HOST=0.0.0.0 (or --host) to
// expose on the network — a security warning is printed when you do.
const HOST =
	argvHost !== -1 && argv[argvHost + 1]
		? argv[argvHost + 1]
		: (process.env.DS_WEB_HOST ?? "127.0.0.1");
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const hostIsLoopback = (h) => LOOPBACK_HOSTS.has(String(h ?? "").toLowerCase());
const boundLoopback = hostIsLoopback(HOST);

/** Open the default browser to `url`, best-effort and non-blocking. */
function openBrowser(url) {
	const { platform } = process;
	let child;
	if (platform === "win32") {
		child = spawn("cmd", ["/c", "start", "", url], {
			stdio: "ignore",
			detached: true,
			windowsHide: true,
		});
	} else if (platform === "darwin") {
		child = spawn("open", [url], { stdio: "ignore", detached: true });
	} else {
		child = spawn("xdg-open", [url], { stdio: "ignore", detached: true });
	}
	// ENOENT (headless server / missing xdg-open) fires an async 'error' event
	// that try/catch cannot swallow — attach a handler so the server stays up.
	child.on("error", (err) => {
		if (err?.code === "ENOENT") {
			console.warn(`[browser] no opener available (${err.path || "command not found"}); ` +
				"use --no-open or DS_WEB_NO_OPEN=1 to silence");
		} else {
			console.warn("[browser] failed to open:", err.message);
		}
	}).unref();
}
const CWD = resolve(process.env.DS_WEB_CWD ?? process.cwd());
const DATA_DIR = resolve(process.env.DS_WEB_DATA_DIR ?? join(homedir(), ".ds-web"));
const SESSION_DIR_ROOT = join(DATA_DIR, "sessions");

// ---------------------------------------------------------------------------
// Security: loopback-only binding by default + a per-install auth token.
// The token reaches the browser as an httpOnly SameSite=Strict cookie on the
// page response; the WebSocket handshake and /api/file require it, and
// cross-origin WebSocket connections are rejected (CSWSH defence).
// ---------------------------------------------------------------------------
try {
	mkdirSync(DATA_DIR, { recursive: true });
	if (process.platform !== "win32") chmodSync(DATA_DIR, 0o700);
} catch { /* best-effort */ }

const AUTH_TOKEN = (() => {
	const file = join(DATA_DIR, "auth-token");
	try {
		if (existsSync(file)) {
			const t = readFileSync(file, "utf8").trim();
			if (t.length >= 16) return t;
		}
	} catch { /* regenerate below */ }
	const t = randomBytes(32).toString("hex");
	try {
		mkdirSync(DATA_DIR, { recursive: true });
		writeFileSync(file, t + "\n", "utf8");
		if (process.platform !== "win32") chmodSync(file, 0o600);
	} catch { /* ephemeral token for this run only */ }
	return t;
})();

const AUTH_COOKIE = "ds_web_auth";
const AUTH_COOKIE_OPTS = {
	httpOnly: true,
	sameSite: "strict",
	path: "/",
	maxAge: 365 * 24 * 60 * 60 * 1000,
};
function cookieValue(header, name) {
	if (!header) return null;
	for (const part of header.split(";")) {
		const eq = part.indexOf("=");
		if (eq === -1) continue;
		if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
	}
	return null;
}
function tokenOk(token) {
	if (typeof token !== "string" || token.length !== AUTH_TOKEN.length) return false;
	try {
		return timingSafeEqual(Buffer.from(token, "utf8"), Buffer.from(AUTH_TOKEN, "utf8"));
	} catch {
		return false;
	}
}
function hostnameOf(host) {
	const h = String(host ?? "");
	if (h.startsWith("[")) {
		const end = h.indexOf("]");
		return end === -1 ? h : h.slice(1, end);
	}
	const colon = h.lastIndexOf(":");
	return colon === -1 ? h : h.slice(0, colon);
}
function authCookieOk(req) {
	return tokenOk(cookieValue(req.headers.cookie, AUTH_COOKIE));
}

const app = express();
app.use(express.json({ limit: "10mb" }));

// Loopback mode: reject requests whose Host header is not loopback —
// blocks DNS-rebinding tricks that point an attacker domain at 127.0.0.1.
if (boundLoopback) {
	app.use((req, res, next) => {
		if (!hostIsLoopback(hostnameOf(req.headers.host))) {
			res.status(403).end("forbidden host");
			return;
		}
		next();
	});
}

// Drop the auth cookie on every page/asset response so the browser holds
// it before the WebSocket / /api/file calls go out.
app.use((req, res, next) => {
	if (!req.path.startsWith("/api/") && req.path !== "/ws") {
		res.cookie(AUTH_COOKIE, AUTH_TOKEN, AUTH_COOKIE_OPTS);
	}
	next();
});

app.get("/api/health", (_req, res) => {
	res.json({ ok: true, dsh: true, cwd: CWD, pid: process.pid });
});

/** Stream a workspace file over HTTP (media preview / download). */
app.get("/api/file", async (req, res) => {
	if (!authCookieOk(req)) {
		res.status(403).end("forbidden");
		return;
	}
	try {
		const raw = typeof req.query.path === "string" ? req.query.path : "";
		const cid = typeof req.query.clientId === "string" ? req.query.clientId : "";
		const cs = cid ? service.get(cid) : undefined;
		const wp = workspacePath(cs?.cwd ?? CWD, raw);
		if (!wp) {
			res.status(400).end("path outside workspace");
			return;
		}
		const abs = wp.abs;
		const name = basename(abs);
		const kind = previewKind(name);
		const isDownload = req.query.download === "1";
		if (!isDownload && kind !== "image" && kind !== "video") {
			res.status(400).end("not a previewable media file");
			return;
		}
		const st = await stat(abs);
		if (!st.isFile()) {
			res.status(400).end("not a file");
			return;
		}
		if (isDownload) {
			res.download(abs, name);
		} else {
			res.sendFile(abs);
		}
	} catch {
		res.status(404).end("not found");
	}
});

// Serve the built frontend (web/dist) — the pi-web-ui bundle, unchanged.
const here = dirname(fileURLToPath(import.meta.url)); // <pkg>/server
const pkgRoot = resolve(here, "..");
const webDist = join(pkgRoot, "web", "dist");
if (existsSync(webDist)) {
	app.use(express.static(webDist));
	app.get(/^\/(?!api\/|ws).*/, (_req, res) => {
		res.sendFile(join(webDist, "index.html"));
	});
}

const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: "/ws" });

const heartbeatTimer = setInterval(() => {
	for (const ws of wss.clients) {
		if (ws.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify({ type: "heartbeat" }));
		}
	}
}, 10_000);

const service = new AgentService(
	CWD,
	join(DATA_DIR, "client-state.json"),
	new SettingsStore(DATA_DIR),
);

// /ds-web-ui:quit — clean shutdown (flushes sessions, kills runtimes). The
// process exits after the shutdown sequence completes; a supervisor (pm2 /
// systemd / docker restart policy) brings it back.
service.onQuit = () => {
	void shutdown();
	return true;
};

wss.on("connection", (ws, req) => {
	// Security gate: auth cookie, loopback Host (when bound to loopback) and
	// same-origin / loopback Origin (CSWSH). Non-browser clients (no Origin
	// header, e.g. e2e-test.mjs) are accepted when the cookie is valid.
	if (!authCookieOk(req)) {
		ws.close(1008, "unauthorized");
		return;
	}
	if (boundLoopback && !hostIsLoopback(hostnameOf(req.headers.host))) {
		ws.close(1008, "forbidden host");
		return;
	}
	const origin = req.headers.origin;
	if (origin) {
		if (origin === "null") {
			ws.close(1008, "forbidden origin");
			return;
		}
		let originHost = "";
		try {
			originHost = new URL(origin).hostname.toLowerCase();
		} catch { /* handled below */ }
		const reqHost = hostnameOf(req.headers.host).toLowerCase();
		if (!hostIsLoopback(originHost) && originHost !== reqHost) {
			ws.close(1008, "forbidden origin");
			return;
		}
	}
	let clientId = null;
	let closed = false;
	let pending = [];

	const send = (msg) => {
		if (!closed && ws.readyState === WebSocket.OPEN) {
			ws.send(JSON.stringify(msg));
		}
	};

	const dispatch = (msg) => {
		if (!clientId) {
			pending.push(msg);
			return;
		}
		const cs = service.get(clientId);
		if (!cs) {
			pending.push(msg);
			return;
		}
		switch (msg.type) {
			case "prompt":
				void cs.prompt(msg.text, msg.attachments);
				break;
			case "abort":
				void cs.abort();
				break;
			case "new_chat":
				void cs.newChat();
				break;
			case "edit_message":
				void cs.editMessage(msg.messageId, msg.text);
				break;
			case "cycle_model":
				void cs.cycleModel();
				break;
			case "cycle_thinking":
				cs.cycleThinking();
				break;
			case "get_state":
				cs.flushSnapshot();
				break;
			case "get_commands":
				void cs.pushSlashCommands();
				break;
			case "list_sessions":
				void cs.refreshSessions();
				break;
			case "list_projects":
				void cs.pushProjects();
				break;
			case "switch_session":
				void cs.switchSession(msg.path);
				break;
			case "switch_conversation":
				void cs.switchConversation(msg.id);
				break;
			case "list_files":
				void cs.listFiles(msg.path);
				break;
			case "read_file":
				void cs.readFile(msg.path);
				break;
			case "list_models":
				void cs.listModels();
				break;
			case "set_model":
				void cs.setModel(msg.modelId);
				break;
			case "set_thinking":
				cs.setThinking(msg.level);
				break;
			case "set_cwd":
				void cs.setCwd(msg.path);
				break;
			case "create_workspace":
				void cs.createWorkspace(msg.path);
				break;
			case "add_project":
				void cs.addProject(msg.path);
				break;
			case "remove_project":
				void cs.removeProject(msg.path);
				break;
			case "complete_path":
				void cs.completePath(msg.path);
				break;
			case "dialog_response":
				cs.resolveDialog(msg.id, msg.value);
				break;
			case "install_pi_agent":
				void cs.installPiAgent();
				break;
			case "set_provider_api_key":
				void cs.setProviderApiKey(msg.provider, msg.apiKey);
				break;
			case "list_models_config":
				void cs.listModelsConfig();
				break;
			case "save_model_config":
				void cs.saveModelConfig(msg.providerId, msg.config);
				break;
			case "delete_model_config":
				void cs.deleteModelConfig(msg.providerId);
				break;
			case "list_providers":
				void cs.listProviders();
				break;
			case "check_update":
				void cs.checkUpdate();
				break;
			case "update_app":
				void cs.updateApp();
				break;
			case "terminal_create":
				cs.terminals.create(msg.terminalId, msg.cwd, msg.cols, msg.rows, cs.cwd);
				break;
			case "terminal_input":
				cs.terminals.input(msg.terminalId, msg.data);
				break;
			case "terminal_resize":
				cs.terminals.resize(msg.terminalId, msg.cols, msg.rows);
				break;
			case "terminal_kill":
				cs.terminals.kill(msg.terminalId);
				break;
			case "run_command":
				cs.terminals.runCommand(msg.terminalId, msg.command, msg.cols, msg.rows, cs.cwd);
				break;
			case "list_commands":
				void cs.listCommands();
				break;
			case "save_commands":
				void cs.saveCommands(msg.commands);
				break;
			case "list_settings":
				void cs.listSettings();
				break;
			case "set_preset":
				void cs.setPreset(msg.id);
				break;
			case "set_default_preset":
				void cs.setDefaultPreset(msg.id);
				break;
			case "create_preset":
				void cs.createPreset({ fromId: msg.fromId, id: msg.id, name: msg.name });
				break;
			case "update_preset":
				void cs.updatePreset({
					id: msg.id,
					name: msg.name,
					description: msg.description,
					extraRows: msg.extraRows,
				});
				break;
			case "delete_preset":
				void cs.deletePreset(msg.id);
				break;
			case "save_active_preset":
				void cs.saveActivePreset({ plugins: msg.plugins, config: msg.config });
				break;
			case "view_preset":
				void cs.viewPreset(msg.id);
				break;
			default:
				break;
		}
	};

	ws.on("message", (data) => {
		let msg;
		try {
			msg = JSON.parse(data.toString());
		} catch {
			return;
		}
		if (msg.type === "hello") {
			const cid = msg.clientId || randomUUID();
			clientId = cid;
			service
				.attach(cid, send)
				.then((cs) => {
					if (closed) return;
					send({ type: "ready", clientId: cid, serverVersion: "0.1.0" });
					cs.flushSnapshot();
					const queued = pending;
					pending = [];
					for (const m of queued) dispatch(m);
				})
				.catch((err) => {
					send({
						type: "notice",
						level: "error",
						text: `会话初始化失败：${err.message}`,
					});
				});
			return;
		}
		dispatch(msg);
	});

	ws.on("close", () => {
		closed = true;
		pending = [];
		if (clientId) service.detach(clientId, send);
	});
});

httpServer.listen(PORT, () => {
	console.log("");
	console.log("  ⚡ ds-web-ui — web chat for DeepSeek Harness");
	console.log(`    http://localhost:${PORT}`);
	console.log(`    workspace   : ${CWD}`);
	console.log("");
	if (!noOpen) openBrowser(`http://localhost:${PORT}`);
	console.log(`    session dir : ${SESSION_DIR_ROOT}`);
	console.log("");
});

// Windows: ensure a bash.exe exists (Git Bash or busybox-w32 fallback) and
// prepend its dir to PATH so the terminal and any bash-using tool agree on
// the same shell. Fire-and-forget — never blocks startup, never throws.
if (process.platform === "win32") {
	ensureWindowsBash().then((bashPath) => {
		if (bashPath) {
			process.env.PATH = `${windowsBashDir()}${delimiter}${process.env.PATH ?? ""}`;
			console.log(`    bash fallback: ${bashPath}`);
		}
	});
}

let shuttingDown = false;
async function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;
	console.log("\nshutting down…");
	clearInterval(heartbeatTimer);
	await service.disposeAll();
	wss.close();
	httpServer.close();
	process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
