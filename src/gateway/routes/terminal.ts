// PTY terminal: spawn real shells per session, stream output over SSE, input via POST.
import type { IncomingMessage, ServerResponse } from "node:http";
import * as pty from "node-pty";
import type { SessionManager } from "../../runtime/sessions.ts";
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

type Terminal = {
  id: string;
  sessionId: string;
  proc: pty.IPty;
  createdAt: number;
  lastActivity: number;
};

const terminals = new Map<string, Terminal>();

// Idle reaper: kill terminals inactive for 30 minutes
setInterval(() => {
  const now = Date.now();
  for (const [id, term] of terminals) {
    if (now - term.lastActivity > 30 * 60 * 1000) {
      try { term.proc.kill("SIGHUP"); } catch {}
      terminals.delete(id);
      void bus.emit("terminal.exit", { terminalId: id, code: -1, reason: "idle timeout" }, term.sessionId);
    }
  }
}, 60 * 1000);

export async function handleTerminal(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[], // ["api","sessions",sid,"terminals",tid?,action?]
  sessions: SessionManager,
): Promise<boolean> {
  const method = req.method ?? "GET";
  const sid = parts[2];
  const meta = await sessions.get(sid);
  if (!meta) { json(res, 404, { error: "session not found" }); return true; }

  // POST /api/sessions/:sid/terminals — create
  if (parts.length === 4 && method === "POST") {
    const body = (await readBody(req)) as { cols?: number; rows?: number };
    const id = `term-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const proc = pty.spawn("bash", [], {
      name: "xterm-256color",
      cols: body.cols || 80,
      rows: body.rows || 30,
      cwd: meta.cwd,
      env: { ...process.env, TERM: "xterm-256color", PS1: "\\u@agent:\\w$ " },
    });
    const term: Terminal = { id, sessionId: sid, proc, createdAt: Date.now(), lastActivity: Date.now() };
    terminals.set(id, term);
    proc.onData((data) => {
      term.lastActivity = Date.now();
      void bus.emit("terminal.output", { terminalId: id, data }, sid);
    });
    proc.onExit(({ exitCode }) => {
      terminals.delete(id);
      void bus.emit("terminal.exit", { terminalId: id, code: exitCode }, sid);
    });
    json(res, 201, { terminalId: id, cols: body.cols || 80, rows: body.rows || 30 });
    return true;
  }

  // GET /api/sessions/:sid/terminals — list
  if (parts.length === 4 && method === "GET") {
    const list = [...terminals.values()]
      .filter((t) => t.sessionId === sid)
      .map((t) => ({ id: t.id, createdAt: t.createdAt }));
    json(res, 200, { terminals: list });
    return true;
  }

  const tid = parts[4];
  if (!tid) return false;
  const term = terminals.get(tid);
  if (!term || term.sessionId !== sid) { json(res, 404, { error: "terminal not found" }); return true; }

  // POST /api/terminals/:tid/input — write data
  if (parts.length === 6 && parts[5] === "input" && method === "POST") {
    const body = (await readBody(req)) as { data?: string };
    if (typeof body.data === "string") {
      term.proc.write(body.data);
      term.lastActivity = Date.now();
    }
    json(res, 200, { ok: true });
    return true;
  }

  // POST /api/terminals/:tid/resize
  if (parts.length === 6 && parts[5] === "resize" && method === "POST") {
    const body = (await readBody(req)) as { cols?: number; rows?: number };
    if (body.cols && body.rows) term.proc.resize(body.cols, body.rows);
    json(res, 200, { ok: true });
    return true;
  }

  // DELETE /api/terminals/:tid — kill
  if (parts.length === 5 && method === "DELETE") {
    try { term.proc.kill("SIGHUP"); } catch {}
    terminals.delete(tid);
    json(res, 200, { ok: true });
    return true;
  }

  return false;
}
