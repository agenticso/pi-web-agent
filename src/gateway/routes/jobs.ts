// Jobs REST API using Scheduler.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Scheduler } from "../../runtime/scheduler.ts";

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) body += chunk;
  try { return JSON.parse(body || "{}"); } catch { return {}; }
}

export async function handleJobs(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[],
  scheduler: Scheduler,
): Promise<boolean> {
  const method = req.method ?? "GET";

  if (parts.length === 2 && method === "GET") {
    const jobs = await scheduler.listJobs();
    json(res, 200, { jobs });
    return true;
  }

  if (parts.length === 2 && method === "POST") {
    const body = (await readBody(req)) as {
      kind?: string; prompt?: string; sessionId?: string;
      cronExpr?: string; runAt?: number; maxRetries?: number;
    };
    if (!body.kind || !body.prompt || !body.sessionId) {
      json(res, 400, { error: "kind, prompt, sessionId required" });
      return true;
    }
    const id = await scheduler.addJob({
      kind: body.kind as "immediate" | "delayed" | "cron" | "retry",
      prompt: body.prompt,
      sessionId: body.sessionId,
      cronExpr: body.cronExpr,
      runAt: body.runAt,
      maxRetries: body.maxRetries,
    });
    json(res, 201, { id });
    return true;
  }

  if (parts.length === 3 && method === "DELETE") {
    const ok = await scheduler.cancelJob(parts[2]);
    json(res, ok ? 200 : 404, ok ? { ok: true } : { error: "not found" });
    return true;
  }

  return false;
}
