// Configuration: .env loading, paths, constants.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// .env (mode 600) — secrets never leave this file's consumers.
const envFile = path.join(root, ".env");
if (existsSync(envFile)) {
	for (const line of readFileSync(envFile, "utf8").split("\n")) {
		const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
		if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
	}
}

export const config = {
	root,
	port: Number(process.env.PORT || 4174),
	// Phase 1 dev database; the legacy server keeps data/agent.db exclusively until the Phase 2 switch.
	dbPath: process.env.AGENT_DB || path.join(root, "data", "agent-dev.db"),
	tokenFile: path.join(root, "data", "access-token"),
	workspacesDir: path.join(root, "workspaces"),
	legacyWorkspace: path.join(root, "workspace"),

	kimi: {
		baseUrl: (process.env.KIMI_BASE_URL || process.env.ANTHROPIC_BASE_URL || "").replace(/\/+$/, ""),
		apiKey: process.env.KIMI_API_KEY || process.env.ANTHROPIC_API_KEY || "",
		modelId: process.env.KIMI_MODEL || "k3.1-pro",
	},
	braveApiKey: process.env.BRAVE_API_KEY || "",

	defaultTier: (process.env.DEFAULT_PERMISSION_TIER || "workspace-write") as PermissionTier,
};

export type PermissionTier = "read-only" | "workspace-write" | "execution" | "external" | "sensitive-approval";
export const PERMISSION_TIERS: PermissionTier[] = [
	"read-only",
	"workspace-write",
	"execution",
	"external",
	"sensitive-approval",
];

if (!config.kimi.baseUrl || !config.kimi.apiKey) {
	console.error("config: KIMI_BASE_URL/KIMI_API_KEY (or ANTHROPIC_* equivalents) required");
	process.exit(1);
}
