// Permission tiers + durable approval gate (beforeTool hook pattern from pi-durable example 44).
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { ToolTask, defineExtension, defineSignal, hook } from "@earendil-works/pi-durable";
import type { SessionManager } from "./sessions.ts";
import { bus } from "./events.ts";

// Permission tiers: read-only < workspace-write < execution < external < sensitive-approval
export type ToolClass = "read" | "write" | "execution" | "external" | "sensitive";
export type Tier = "read-only" | "workspace-write" | "execution" | "external" | "sensitive-approval";

const TIER_ORDER: Record<Tier, number> = {
  "read-only": 0,
  "workspace-write": 1,
  "execution": 2,
  "external": 3,
  "sensitive-approval": 4,
};

export const CLASS_ORDER: Record<ToolClass, number> = {
  read: 0,
  write: 1,
  execution: 2,
  external: 3,
  sensitive: 4,
};

export function tierAllows(tier: Tier, klass: ToolClass): boolean {
  return CLASS_ORDER[klass] <= TIER_ORDER[tier];
}

// Tool classification by name + arguments
export function classifyTool(name: string, args: Record<string, unknown>): ToolClass {
  if (name === "bash") {
    const cmd = String(args.command || "");
    // Sensitive commands always need approval
    if (/rm\s+-rf|sudo|chmod\s+777|mkfs|dd\s+if=|shutdown|reboot/i.test(cmd)) return "sensitive";
    // External network commands
    if (/curl\s+.*http|wget\s+.*http|ssh\s+|scp\s+/i.test(cmd)) return "external";
    return "execution";
  }
  if (name === "read" || name === "edit" || name === "write") return "write";
  if (name === "browser_navigate" || name === "browser_click" || name === "browser_type") return "external";
  if (name.startsWith("browser_")) return "external";
  if (name === "web_search") return "external";
  return "write"; // default: treat as write
}

// ─── Durable approval signal ──────────────────────────────────────────────────

export const ApprovalSignal = defineSignal({
  name: "platform.approval",
  version: 1,
  schema: obj({ allow: bool(), comment: opt(str()) }),
});

const APPROVAL_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes

// In-memory registry of pending approvals (taskId → info for REST API)
export const pendingApprovals = new Map<
  string,
  { taskId: number; toolName: string; argumentsDigest: string; klass: ToolClass; sessionId: string; createdAt: number }
>();

export function buildApprovalGate(sessions: SessionManager) {
  return defineExtension({
    name: "approval-gate",
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, ctx) => {
          const klass = classifyTool(call.name, call.arguments as Record<string, unknown>);

          // Get session permission tier
          const convId = String(api.conversationId);
          const meta = await sessions.get(convId).catch(() => undefined);
          const tier: Tier = (meta?.permissionTier as Tier) || "workspace-write";

          // Read tools are always allowed
          if (klass === "read") return undefined;

          // Check if tier permits this class
          if (tierAllows(tier, klass)) return undefined;

          // Need approval — check if already decided
          const key = Buffer.from(JSON.stringify({ name: call.name, args: call.arguments })).toString("base64url");
          const state = await api.readSignal(ApprovalSignal, key, ctx);

          if (state === undefined) {
            // Register pending approval
            pendingApprovals.set(key, {
              taskId: Number(api.taskId),
              toolName: call.name,
              argumentsDigest: key,
              klass,
              sessionId: convId,
              createdAt: Date.now(),
            });
            // Emit SSE event
            await bus.emit(
              "approval.requested",
              {
                key,
                toolName: call.name,
                arguments: redactArguments(call.name, call.arguments as Record<string, unknown>),
                klass,
                sessionId: convId,
              },
              convId,
            );
            // Park the tool call until approved/rejected/timeout
            const until = await api.memo(`approval.until.${key}`, Date.now() + APPROVAL_TIMEOUT_MS, ctx);
            return { sleep: { signals: [ApprovalSignal.key(key)], until } };
          }

          // Decision exists
          pendingApprovals.delete(key);
          if (state.kind === "expired") {
            return { block: "Approval timed out" };
          }
          if (!state.value.allow) {
            return { block: `Rejected: ${state.value.comment || "no reason"}` };
          }
          return undefined; // approved
        },
      }),
    ],
  });
}

function redactArguments(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const redacted = { ...args };
  if (name === "bash" && typeof redacted.command === "string") {
    // Truncate long commands
    redacted.command = redacted.command.slice(0, 500);
  }
  // Redact anything that looks like a secret
  for (const key of Object.keys(redacted)) {
    if (/key|token|secret|password|auth/i.test(key)) {
      redacted[key] = "***";
    }
  }
  return redacted;
}
