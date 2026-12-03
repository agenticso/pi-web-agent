// Approval REST endpoints: list pending, approve, reject.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Harness } from "@earendil-works/pi-durable";
import { context } from "../../runtime/harness.ts";
import { pendingApprovals, ApprovalSignal } from "../../runtime/approvals.ts";
import { bus } from "../../runtime/events.ts";

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) body += chunk;
  try { return JSON.parse(body || "{}"); } catch { return {}; }
}

export async function handleApprovals(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[], // ["api", "approvals", key?, action?]
  harness: Harness,
): Promise<boolean> {
  const method = req.method ?? "GET";

  // GET /api/approvals — list all pending
  if (parts.length === 2 && method === "GET") {
    const list = [...pendingApprovals.entries()].map(([key, info]) => ({
      key,
      toolName: info.toolName,
      argumentsDigest: info.argumentsDigest,
      klass: info.klass,
      sessionId: info.sessionId,
      createdAt: info.createdAt,
    }));
    json(res, 200, { approvals: list });
    return true;
  }

  // POST /api/approvals/:key/approve  or  /reject
  if (parts.length === 4 && method === "POST") {
    const key = parts[2];
    const action = parts[3];
    const pending = pendingApprovals.get(key);
    if (!pending) {
      json(res, 404, { error: "approval not found or already decided" });
      return true;
    }
    const body = (await readBody(req)) as { comment?: string };
    const allow = action === "approve";
    if (action !== "approve" && action !== "reject") {
      json(res, 400, { error: "action must be approve or reject" });
      return true;
    }
    const result = await harness.signal(
      pending.taskId as never,
      ApprovalSignal,
      key,
      { allow, comment: body.comment || "" },
      context,
    );
    pendingApprovals.delete(key);
    await bus.emit(
      "approval.resolved",
      { key, toolName: pending.toolName, allow, comment: body.comment || "", sessionId: pending.sessionId },
      pending.sessionId,
    );
    json(res, 200, { ok: true, result });
    return true;
  }

  return false;
}
