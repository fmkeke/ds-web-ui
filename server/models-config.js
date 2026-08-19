/**
 * models-config.js — built-in + custom LLM provider configuration.
 *
 * Persists to <dataDir>/models.json. Built-in providers (deepseek, openrouter)
 * need only an API key (+ model ids for openrouter). Custom providers carry the
 * full OpenAI-compatible endpoint config from the model-config modal.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

/** OpenRouter OpenAI-compatible endpoint ([docs](https://openrouter.ai/docs/quickstart)). */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Default context window for user-added OpenRouter models (advisory catalog). */
export const OPENROUTER_DEFAULT_CONTEXT = 200_000;

export const BUILTIN_PROVIDER_IDS = ["deepseek", "openrouter"];

const BUILTIN_META = {
	deepseek: { name: "DeepSeek" },
	openrouter: { name: "OpenRouter" },
};

function modelsPath(dataDir) {
	return join(dataDir, "models.json");
}

function emptyStore() {
	return { providers: {} };
}

/** @returns {{ providers: Record<string, object> }} */
export function loadModelsStore(dataDir) {
	const file = modelsPath(dataDir);
	try {
		const raw = JSON.parse(readFileSync(file, "utf8"));
		if (!raw || typeof raw !== "object") return emptyStore();
		return {
			providers:
				raw.providers && typeof raw.providers === "object" ? raw.providers : {},
		};
	} catch {
		return emptyStore();
	}
}

function writeModelsStore(dataDir, store) {
	mkdirSync(dataDir, { recursive: true });
	const file = modelsPath(dataDir);
	writeFileSync(file, JSON.stringify(store, null, 2), "utf8");
	if (process.platform !== "win32") {
		try {
			chmodSync(file, 0o600);
		} catch {
			/* best-effort */
		}
	}
}

function normalizeModelEntry(m) {
	if (!m || typeof m.id !== "string" || !m.id.trim()) return null;
	const id = m.id.trim();
	return {
		id,
		name: typeof m.name === "string" && m.name.trim() ? m.name.trim() : id,
		reasoning: m.reasoning === true || undefined,
		input: Array.isArray(m.input) ? m.input : undefined,
		contextWindow:
			typeof m.contextWindow === "number" && m.contextWindow > 0
				? m.contextWindow
				: OPENROUTER_DEFAULT_CONTEXT,
		maxTokens: typeof m.maxTokens === "number" && m.maxTokens > 0 ? m.maxTokens : undefined,
	};
}

/** Built-in provider rows for the model-config modal. */
export function listBuiltinProviders(dataDir, { deepseekConfigured }) {
	const store = loadModelsStore(dataDir);
	const or = store.providers.openrouter ?? {};
	const orKey = typeof or.apiKey === "string" ? or.apiKey.trim() : "";
	const orModels = Array.isArray(or.models) ? or.models : [];
	return [
		{
			id: "deepseek",
			name: BUILTIN_META.deepseek.name,
			configured: deepseekConfigured,
			source: deepseekConfigured ? "stored/env" : undefined,
		},
		{
			id: "openrouter",
			name: BUILTIN_META.openrouter.name,
			configured: orKey.length > 0,
			modelsCount: orModels.length,
			source: orKey.length > 0 ? "models.json" : undefined,
		},
	];
}

/** OpenRouter block from models.json (apiKey + models). */
export function getOpenRouterConfig(dataDir) {
	const or = loadModelsStore(dataDir).providers.openrouter ?? {};
	const apiKey = typeof or.apiKey === "string" ? or.apiKey.trim() : "";
	const models = (Array.isArray(or.models) ? or.models : [])
		.map(normalizeModelEntry)
		.filter(Boolean);
	return { apiKey, models, baseUrl: OPENROUTER_BASE_URL };
}

export function saveOpenRouterApiKey(dataDir, apiKey) {
	const store = loadModelsStore(dataDir);
	const prev = store.providers.openrouter ?? {};
	store.providers.openrouter = {
		...prev,
		baseUrl: OPENROUTER_BASE_URL,
		api: "openai-completions",
		apiKey: apiKey.trim(),
		models: Array.isArray(prev.models) ? prev.models : [],
	};
	writeModelsStore(dataDir, store);
}

export function saveOpenRouterModels(dataDir, models) {
	const store = loadModelsStore(dataDir);
	const prev = store.providers.openrouter ?? {};
	const normalized = models.map(normalizeModelEntry).filter(Boolean);
	store.providers.openrouter = {
		baseUrl: OPENROUTER_BASE_URL,
		api: "openai-completions",
		...prev,
		models: normalized,
	};
	writeModelsStore(dataDir, store);
}

/** Custom providers (everything except built-ins). */
export function listCustomProviders(dataDir) {
	const store = loadModelsStore(dataDir);
	return Object.entries(store.providers)
		.filter(([id]) => !BUILTIN_PROVIDER_IDS.includes(id))
		.map(([providerId, block]) => toUiProvider(providerId, block))
		.filter(Boolean);
}

function toUiProvider(providerId, block) {
	if (!block || typeof block !== "object") return null;
	const models = (Array.isArray(block.models) ? block.models : [])
		.map((m) => {
			const n = normalizeModelEntry(m);
			if (!n) return null;
			return {
				id: n.id,
				name: n.name,
				reasoning: n.reasoning,
				input: n.input,
				contextWindow: n.contextWindow,
				maxTokens: n.maxTokens,
			};
		})
		.filter(Boolean);
	return {
		providerId,
		name: typeof block.name === "string" ? block.name : undefined,
		api: typeof block.api === "string" ? block.api : undefined,
		baseUrl: typeof block.baseUrl === "string" ? block.baseUrl : undefined,
		apiKey: typeof block.apiKey === "string" ? block.apiKey : undefined,
		authHeader: block.authHeader === true || undefined,
		headers:
			block.headers && typeof block.headers === "object" ? block.headers : undefined,
		models,
	};
}

export function saveCustomProvider(dataDir, providerId, config) {
	if (BUILTIN_PROVIDER_IDS.includes(providerId)) {
		throw new Error(`"${providerId}" 是内置服务商，请使用对应的保存入口。`);
	}
	const store = loadModelsStore(dataDir);
	store.providers[providerId] = {
		name: config.name,
		api: config.api ?? "openai-completions",
		baseUrl: config.baseUrl,
		apiKey: config.apiKey,
		authHeader: config.authHeader,
		headers: config.headers,
		models: (config.models ?? []).map(normalizeModelEntry).filter(Boolean),
	};
	writeModelsStore(dataDir, store);
}

export function deleteCustomProvider(dataDir, providerId) {
	if (BUILTIN_PROVIDER_IDS.includes(providerId)) {
		throw new Error(`不能删除内置服务商 "${providerId}"。`);
	}
	const store = loadModelsStore(dataDir);
	delete store.providers[providerId];
	writeModelsStore(dataDir, store);
}

/** Whether DeepSeek credentials are available (env / dsh-key.json / pi auth). */
export function isDeepseekConfigured(dataDir) {
	try {
		const kf = JSON.parse(readFileSync(join(dataDir, "dsh-key.json"), "utf8"));
		if (typeof kf.apiKey === "string" && kf.apiKey.length > 0) return true;
	} catch {
		/* continue */
	}
	try {
		const auth = JSON.parse(readFileSync(join(homedir(), ".pi", "agent", "auth.json"), "utf8"));
		if (typeof auth?.deepseek?.key === "string" && auth.deepseek.key.length > 0) return true;
	} catch {
		/* continue */
	}
	return (
		typeof process.env.DEEPSEEK_API_KEY === "string" &&
		process.env.DEEPSEEK_API_KEY.length > 0
	);
}

/** Resolve runtime LLM env for the active model's provider route. */
export function resolveLlmEnv(dataDir, modelRoute) {
	if (modelRoute?.providerKind === "openrouter") {
		const { apiKey } = getOpenRouterConfig(dataDir);
		if (!apiKey) return {};
		return {
			DEEPSEEK_API_KEY: apiKey,
			DEEPSEEK_BASE_URL: OPENROUTER_BASE_URL,
		};
	}
	if (modelRoute?.providerKind === "custom") {
		const block = loadModelsStore(dataDir).providers[modelRoute.providerId];
		const key = typeof block?.apiKey === "string" ? block.apiKey.trim() : "";
		const base = typeof block?.baseUrl === "string" ? block.baseUrl.trim() : "";
		const env = {};
		if (key) env.DEEPSEEK_API_KEY = key;
		if (base) env.DEEPSEEK_BASE_URL = base.replace(/\/+$/, "");
		return env;
	}
	// deepseek-official
	try {
		const kf = JSON.parse(readFileSync(join(dataDir, "dsh-key.json"), "utf8"));
		const env = {};
		if (kf.apiKey) env.DEEPSEEK_API_KEY = kf.apiKey;
		if (kf.baseUrl) env.DEEPSEEK_BASE_URL = kf.baseUrl;
		if (Object.keys(env).length > 0) return env;
	} catch {
		/* continue */
	}
	try {
		const auth = JSON.parse(readFileSync(join(homedir(), ".pi", "agent", "auth.json"), "utf8"));
		const dk = auth?.deepseek;
		if (dk?.key) {
			const env = { DEEPSEEK_API_KEY: dk.key };
			if (dk.baseUrl) env.DEEPSEEK_BASE_URL = dk.baseUrl;
			return env;
		}
	} catch {
		/* continue */
	}
	return {};
}

/** Cordis llm-deepseek config override when routing through OpenRouter/custom. */
export function resolveLlmCordisConfig(dataDir, modelRoute) {
	if (modelRoute?.providerKind === "openrouter") {
		const { models, baseUrl } = getOpenRouterConfig(dataDir);
		if (models.length === 0) return null;
		return {
			baseURL: baseUrl,
			thinking: "disabled",
			models: models.map((m) => ({
				id: m.id,
				name: m.name ?? m.id,
				contextWindow: m.contextWindow ?? OPENROUTER_DEFAULT_CONTEXT,
				...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
			})),
		};
	}
	if (modelRoute?.providerKind === "custom") {
		const block = loadModelsStore(dataDir).providers[modelRoute.providerId];
		if (!block) return null;
		const models = (Array.isArray(block.models) ? block.models : [])
			.map(normalizeModelEntry)
			.filter(Boolean);
		if (models.length === 0) return null;
		const baseURL =
			typeof block.baseUrl === "string" && block.baseUrl.trim()
				? block.baseUrl.trim().replace(/\/+$/, "")
				: undefined;
		return {
			...(baseURL ? { baseURL } : {}),
			thinking: "disabled",
			models: models.map((m) => ({
				id: m.id,
				name: m.name ?? m.id,
				contextWindow: m.contextWindow ?? OPENROUTER_DEFAULT_CONTEXT,
				...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
			})),
		};
	}
	return null;
}

/** Flat model catalog for the top-bar picker. */
export function buildModelCatalog(dataDir, dshModels) {
	const out = dshModels.map((m) => ({
		id: m.id,
		name: m.name,
		provider: m.provider,
		providerKind: "deepseek",
		reasoning: false,
		vision: false,
		contextWindow: 1_000_000,
	}));

	const { models: orModels } = getOpenRouterConfig(dataDir);
	for (const m of orModels) {
		out.push({
			id: m.id,
			name: m.name ?? m.id,
			provider: "openrouter",
			providerKind: "openrouter",
			reasoning: m.reasoning ?? false,
			vision: Array.isArray(m.input) && m.input.includes("image"),
			contextWindow: m.contextWindow ?? OPENROUTER_DEFAULT_CONTEXT,
		});
	}

	for (const p of listCustomProviders(dataDir)) {
		for (const m of p.models) {
			out.push({
				id: m.id,
				name: m.name ?? m.id,
				provider: p.providerId,
				providerKind: "custom",
				providerId: p.providerId,
				reasoning: m.reasoning ?? false,
				vision: Array.isArray(m.input) && m.input.includes("image"),
				contextWindow: m.contextWindow ?? OPENROUTER_DEFAULT_CONTEXT,
			});
		}
	}
	return out;
}

/** Lookup one model id in the merged catalog. */
export function findModelRoute(dataDir, dshModels, modelId) {
	return buildModelCatalog(dataDir, dshModels).find((m) => m.id === modelId) ?? null;
}
