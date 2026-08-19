import WebSocket from "ws";
import { mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const PORT = 18999;
const wsName = "ws-e2e-" + Date.now();
const tmpParent = join(process.cwd(), ".e2e-tmp");
mkdirSync(tmpParent, { recursive: true });

let authCookie = "";
try {
	const dataDir = process.env.DS_WEB_DATA_DIR ?? join(homedir(), ".ds-web");
	const token = readFileSync(join(dataDir, "auth-token"), "utf8").trim();
	if (token) authCookie = `ds_web_auth=${token}`;
} catch { /* token-less server — connect anyway */ }

const ws = new WebSocket(`ws://localhost:${PORT}/ws`, {
	headers: authCookie ? { Cookie: authCookie } : {},
});
let step = 0;
const fail = (m) => { console.error("FAIL: " + m); process.exit(1); };
const timeout = setTimeout(() => fail("timeout at step " + step), 25000);
const isOur = (p) => p.endsWith("\\" + wsName) || p.endsWith("/" + wsName);

ws.on("open", () => ws.send(JSON.stringify({ type: "hello", clientId: "e2e-" + Date.now() })));
ws.on("error", (e) => fail("ws error " + e.message));
ws.on("close", (code, reason) => { if (step < 5) fail("ws closed early code=" + code + " reason=" + reason.toString()); });
ws.on("message", (data) => {
	const msg = JSON.parse(data.toString());
	if (msg.type === "ready" && step === 0) {
		step = 1;
		ws.send(JSON.stringify({ type: "list_projects" }));
	} else if (msg.type === "projects" && step === 1) {
		step = 2;
		// Relative path must be REJECTED — never joined to the current cwd.
		console.log("sending relative create_workspace (must be rejected)...");
		ws.send(JSON.stringify({ type: "create_workspace", path: "rel-" + wsName }));
	} else if (msg.type === "projects" && step === 2) {
		fail("relative path was accepted and a workspace was created");
	} else if (msg.type === "notice" && msg.level === "error" && step === 2) {
		step = 3;
		console.log("OK relative path rejected: " + msg.text);
		ws.send(JSON.stringify({ type: "create_workspace", path: join(tmpParent, wsName) }));
	} else if (msg.type === "projects" && step === 3) {
		const p = msg.projects.find((x) => isOur(x.path));
		if (!p) return;
		if (p.pinned !== true) return fail("created workspace not pinned: " + JSON.stringify(p));
		step = 4;
		console.log("OK create_workspace -> pinned: " + p.path);
		ws.send(JSON.stringify({ type: "remove_project", path: p.path }));
	} else if (msg.type === "projects" && step === 4) {
		const p = msg.projects.find((x) => isOur(x.path));
		if (!p) { console.log("OK remove_project -> gone from list"); finish(); return; }
		if (p.pinned === false) { console.log("OK remove_project -> unpinned, still in recent"); finish(); return; }
	} else if (msg.type === "notice" && msg.level === "error") {
		fail("server error notice: " + msg.text);
	}
});
function finish() {
	clearTimeout(timeout);
	rmSync(tmpParent, { recursive: true, force: true });
	console.log("E2E WORKSPACE WS TEST PASSED");
	process.exit(0);
}