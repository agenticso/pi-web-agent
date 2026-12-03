// The one place that opens the durable Harness. Everything else goes through here.
import path from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import * as openaiCompletionsApi from "@earendil-works/pi-ai/api/openai-completions";
import {
	Harness,
	createRegistry,
	defineExtension,
	section,
	type ExecutionEnv,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { createWebSearchTool } from "../tools/web_search.ts";
import { createBrowserTools } from "../tools/browser/tools.ts";
import { createSkillsTools } from "../tools/skills/loader.ts";
import { createSubagentTool } from "../tools/subagent.ts";
import { config } from "../config.ts";

export const context = BACKGROUND_CONTEXT;

// Kimi gateway speaks the OpenAI completions API; 429s are retried with backoff at the harness level.
function kimiProvider() {
	const base = `${config.kimi.baseUrl}/v1`;
	return createProvider({
		id: "kimi-local",
		name: "Kimi (local gateway)",
		baseUrl: base,
		auth: {
			apiKey: {
				name: "Kimi API key",
				resolve: async () => ({ auth: { apiKey: config.kimi.apiKey }, source: "environment" }),
			},
		},
		models: [
			{
				id: config.kimi.modelId,
				name: "Kimi K3.1 Pro",
				api: "openai-completions",
				provider: "kimi-local",
				baseUrl: base,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				reasoning: true,
				contextWindow: 1_000_000,
				maxTokens: 64_000,
			},
		],
		api: openaiCompletionsApi,
	});
}

export function buildRegistry(approvalGate?: ReturnType<typeof defineExtension>): ReturnType<typeof createRegistry> {
	const registry = createRegistry();
	registry.install(CodingTools);
	registry.install(defineExtension({ name: "web-tools", tools: [createWebSearchTool()] }));
	registry.install(defineExtension({ name: "browser-tools", tools: createBrowserTools() }));
	registry.install(defineExtension({ name: "skills", tools: createSkillsTools() }));
	registry.install(defineExtension({ name: "subagent-cap", tools: [createSubagentTool()] }));
	if (approvalGate) registry.install(approvalGate);
	registry.install(
		defineExtension({
			name: "platform-prompt",
			sections: [
				section(
					"identity",
					() =>
						[
							"You are an autonomous agent inside a durable runtime (pi-durable).",
							"Your cwd is your session workspace; use read/write/edit/bash to do real work.",
							"Work autonomously: plan, act, observe results, fix, and verify before reporting.",
							"When you finish, summarize what you did, the evidence, and anything left undone.",
						].join("\n"),
					{ tag: false },
				),
			],
		}),
	);
	return registry;
}

export async function openHarness(approvalGate?: ReturnType<typeof defineExtension>): Promise<Harness> {
	const storage = await openNodeSqliteStorage(config.dbPath);
	const models = createModels();
	models.setProvider(kimiProvider());
	const harness = await Harness.open(
		storage,
		{
			models,
			registry: buildRegistry(approvalGate),
			env: (target): ExecutionEnv | undefined => {
				const cwd = target.cwd;
				return cwd ? new NodeExecutionEnv({ cwd }) : undefined;
			},
			settings: {
				retry: { enabled: true, maxRetries: 4, baseDelayMs: 1500, maxAgentDelayMs: 30_000 },
				restartLimit: 5,
			},
		},
		context,
	);
	harness.resume();
	return harness;
}

export function defaultAgent(modelId = config.kimi.modelId) {
	return { model: { provider: "kimi-local", modelId } };
}
