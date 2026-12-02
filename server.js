// pi-durable web agent — a durable agent harness with a web chat UI.
// Model: local Kimi gateway (OpenAI-compatible) via pi-ai custom provider.
// Storage: SQLite (durable across restarts; interrupted runs resume).
import http from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import * as openaiCompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import { Harness, LiveDoc, AssistantEntry, UserEntry, ToolResultEntry, createRegistry, defineExtension, section } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const context = BACKGROUND_CONTEXT;

// ---------------------------------------------------------------- env
// Load .env (KIMI_BASE_URL / KIMI_API_KEY) if present.
const envFile = path.join(__dirname, ".env");
if (existsSync(envFile)) {
	for (const line of readFileSync(envFile, "utf8").split("\n")) {
		const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
		if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
	}
}
const baseUrl = (process.env.KIMI_BASE_URL || process.env.ANTHROPIC_BASE_URL || "").replace(/\/+$/, "");
const apiKey = process.env.KIMI_API_KEY || process.env.ANTHROPIC_API_KEY || "";
const MODEL_ID = process.env.KIMI_MODEL || "k3.1-pro";
if (!baseUrl || !apiKey) {
	console.error("Missing KIMI_BASE_URL/KIMI_API_KEY (or ANTHROPIC_* equivalents).");
	process.exit(1);
}

// Access token for the public URL (the published port is world-reachable).
const dataDir = path.join(__dirname, "data");
const tokenFile = path.join(dataDir, "access-token");
let token;
if (existsSync(tokenFile)) {
	token = readFileSync(tokenFile, "utf8").trim();
} else {
	token = crypto.randomBytes(18).toString("hex");
	await mkdir(dataDir, { recursive: true });
	await (await import("node:fs/promises")).writeFile(tokenFile, token, { mode: 0o600 });
}

// ---------------------------------------------------------------- model provider
const providerBase = `${baseUrl}/v1`;
const kimiProvider = createProvider({
	id: "kimi-local",
	name: "Kimi (local gateway)",
	baseUrl: providerBase,
	auth: {
		apiKey: {
			name: "Kimi API key",
			resolve: async () => ({ auth: { apiKey }, source: "environment" }),
		},
	},
	models: [
		{
			id: MODEL_ID,
			name: "Kimi K3.1 Pro",
			api: "openai-completions",
			provider: "kimi-local",
			baseUrl: providerBase,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			reasoning: true,
			contextWindow: 1000000,
			maxTokens: 64000,
		},
	],
	api: openaiCompletionsApi,
});

// ---------------------------------------------------------------- harness
const agentCwd = path.join(__dirname, "workspace");
await mkdir(agentCwd, { recursive: true });

const models = createModels();
models.setProvider(kimiProvider);

const registry = createRegistry();
registry.install(CodingTools);
registry.install(
	defineExtension({
		name: "web-agent-prompt",
		sections: [
			section("identity", () =>
				[
					"You are a helpful coding agent accessed through a web chat.",
					`You work inside the directory ${agentCwd} (your cwd).`,
					"You have read, write, edit, and bash tools. Use them when they help answer the user.",
					"Be concise in chat; use tools for anything non-trivial.",
				].join("\n"),
					{ tag: false },
				),
		],
	}),
);

const storage = await openNodeSqliteStorage(path.join(dataDir, "agent.db"));
const harness = await Harness.open(
	storage,
	{ models, registry, env: (target) => new NodeExecutionEnv({ cwd: target.cwd ?? agentCwd }) },
	context,
);
await harness.resume(context);

const root = await harness.root(
	context,
	{ agent: { model: { provider: "kimi-local", modelId: MODEL_ID }, cwd: agentCwd } },
);

// ---------------------------------------------------------------- streaming
const sseClients = new Set();
function broadcast(payload) {
	const line = `data: ${JSON.stringify(payload)}\n\n`;
	for (const res of sseClients) {
		try {
			res.write(line);
		} catch {
			sseClients.delete(res);
		}
	}
}

// Live partial text from the in-flight generation (committed throttled partials).
const liveWatch = (await harness.watchDoc(LiveDoc, root.id, context)) ?? null;
let lastLiveText = "";
liveWatch?.start(async (call) => {
	if (call.kind !== "value") return;
	const message = call.value?.generation?.message;
	const block = message?.content?.find((c) => c.type === "text");
	if (block?.type === "text" && block.text !== lastLiveText) {
		lastLiveText = block.text;
		broadcast({ type: "live", text: block.text });
	}
});

// New committed entries → typed events.
const seenEntryIds = new Set();
let historyPrimed = false;
async function pollEntries() {
	try {
		const batch = await root.entries({}, 100, undefined, context);
		const items = [...batch.items].reverse(); // oldest first
		for (const entry of items) {
			if (seenEntryIds.has(entry.id)) continue;
			seenEntryIds.add(entry.id);
			if (!historyPrimed) continue; // skip everything before server start
			if (UserEntry.is(entry)) {
				const msg = entry.model?.[0];
				broadcast({ type: "user", id: entry.id, content: typeof msg?.content === "string" ? msg.content : "" });
			} else if (AssistantEntry.is(entry)) {
				const msg = entry.model?.[0];
				const text =
					msg?.role === "assistant"
						? msg.content.filter((c) => c.type === "text").map((c) => c.text).join("")
						: "";
				const toolCalls =
					msg?.role === "assistant"
						? msg.content.filter((c) => c.type === "toolCall").map((c) => ({ name: c.name, arguments: c.arguments }))
						: [];
				if (toolCalls.length === 0 && !text) continue; // skip empty/failed generations
				lastLiveText = "";
				broadcast({ type: "assistant", id: entry.id, text, toolCalls });
			} else if (ToolResultEntry.is(entry)) {
				const msg = entry.model?.[0];
				const text = msg?.content?.map((c) => (c.type === "text" ? c.text : "")).join("") ?? "";
				broadcast({ type: "tool-result", id: entry.id, toolName: msg?.toolName ?? "tool", text });
			}
		}
		historyPrimed = true;
	} catch (err) {
		console.error("entry poll error:", err?.message);
	}
}
setInterval(pollEntries, 700);

// ---------------------------------------------------------------- http
const PORT = Number(process.env.PORT || 4173);

function unauthorized(res) {
	res.writeHead(401, { "content-type": "text/plain", "www-authenticate": 'Bearer realm="pi-web-agent"' });
	res.end("unauthorized");
}

function checkAuth(req, url) {
	const q = url.searchParams.get("token");
	const h = req.headers.authorization;
	const given = q ?? (h?.startsWith("Bearer ") ? h.slice(7) : undefined);
	if (!given) return false;
	const a = Buffer.from(String(given));
	const b = Buffer.from(token);
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://${req.headers.host}`);
	if (url.pathname !== "/" && !checkAuth(req, url)) return unauthorized(res);

	try {
		if (url.pathname === "/" && req.method === "GET") {
			const html = await readFile(path.join(__dirname, "public", "index.html"));
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			res.end(html);
		} else if (url.pathname === "/api/stream" && req.method === "GET") {
			res.writeHead(200, {
				"content-type": "text/event-stream",
				"cache-control": "no-cache",
				connection: "keep-alive",
				"x-accel-buffering": "no",
			});
			res.write(`data: ${JSON.stringify({ type: "hello" })}\n\n`);
			sseClients.add(res);
			req.on("close", () => sseClients.delete(res));
		} else if (url.pathname === "/api/history" && req.method === "GET") {
			const batch = await root.entries({}, 200, undefined, context);
			const items = [...batch.items].reverse().filter((e) => seenEntryIds.has(e.id) || true).map((entry) => {
				if (UserEntry.is(entry)) {
					const msg = entry.model?.[0];
					return { id: entry.id, role: "user", content: typeof msg?.content === "string" ? msg.content : "" };
				}
				if (AssistantEntry.is(entry)) {
					const msg = entry.model?.[0];
					const text = msg?.role === "assistant" ? msg.content.filter((c) => c.type === "text").map((c) => c.text).join("") : "";
					const toolCalls = msg?.role === "assistant" ? msg.content.filter((c) => c.type === "toolCall").map((c) => ({ name: c.name, arguments: c.arguments })) : [];
					if (toolCalls.length === 0 && !text) return null; // skip empty/failed generations
					return { id: entry.id, role: "assistant", content: text, toolCalls };
				}
				if (ToolResultEntry.is(entry)) {
					const msg = entry.model?.[0];
					const text = msg?.content?.map((c) => (c.type === "text" ? c.text : "")).join("") ?? "";
					return { id: entry.id, role: "tool", toolName: msg?.toolName ?? "tool", content: text };
				}
				return null;
			}).filter(Boolean);
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ items }));
		} else if (url.pathname === "/api/chat" && req.method === "POST") {
			let body = "";
			for await (const chunk of req) body += chunk;
			const { content } = JSON.parse(body || "{}");
			if (typeof content !== "string" || !content.trim()) {
				res.writeHead(400, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "empty content" }));
				return;
			}
			lastLiveText = "";
			const submission = await root.submit({ type: "input", content }, context);
			// Settle in the background; failures surface as an SSE error.
			submission.wait(context).then(
				(settled) => {
					if (settled.status !== "done") {
						broadcast({ type: "error", message: `turn failed: ${settled.reason ?? "unknown"} ${settled.detail ?? ""}` });
					}
				},
				(err) => broadcast({ type: "error", message: String(err?.message ?? err) }),
			);
			res.writeHead(202, { "content-type": "application/json" });
			res.end(JSON.stringify({ ok: true }));
		} else {
			res.writeHead(404, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "not found" }));
		}
	} catch (err) {
		console.error("request error:", err);
		if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: String(err?.message ?? err) }));
	}
});

server.listen(PORT, "0.0.0.0", () => {
	console.log(`pi-web-agent listening on 0.0.0.0:${PORT}`);
});
