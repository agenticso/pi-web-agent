// MCP REST API.
import type { IncomingMessage, ServerResponse } from "node:http";
import { connectMcpServer, disconnectMcpServer, listMcpServers, loadMcpRegistry, saveMcpRegistry } from "./bridge.ts";

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) body += chunk;
  try { return JSON.parse(body || "{}"); } catch { return {}; }
}

export async function handleMcp(req: IncomingMessage, res: ServerResponse, parts: string[]): Promise<boolean> {
  const method = req.method ?? "GET";

  // GET /api/mcp/servers — list all
  if (parts.length === 3 && method === "GET") {
    json(res, 200, { servers: listMcpServers() });
    return true;
  }

  // POST /api/mcp/servers — add + connect
  if (parts.length === 3 && method === "POST") {
    const body = (await readBody(req)) as any;
    if (!body.id || !body.transport) {
      json(res, 400, { error: "id and transport required" });
      return true;
    }
    const result = await connectMcpServer(body);
    if (result.ok) {
      const registry = loadMcpRegistry();
      const filtered = registry.filter((s) => s.id !== body.id);
      filtered.push(body);
      saveMcpRegistry(filtered);
    }
    json(res, result.ok ? 201 : 502, result);
    return true;
  }

  // DELETE /api/mcp/servers/:id — disconnect + remove
  if (parts.length === 4 && method === "DELETE") {
    const id = parts[3];
    await disconnectMcpServer(id);
    const registry = loadMcpRegistry().filter((s) => s.id !== id);
    saveMcpRegistry(registry);
    json(res, 200, { ok: true });
    return true;
  }

  // POST /api/mcp/servers/:id/reconnect
  if (parts.length === 5 && parts[4] === "reconnect" && method === "POST") {
    const id = parts[3];
    const spec = loadMcpRegistry().find((s) => s.id === id);
    if (!spec) { json(res, 404, { error: "not found" }); return true; }
    await disconnectMcpServer(id);
    const result = await connectMcpServer(spec);
    json(res, result.ok ? 200 : 502, result);
    return true;
  }

  return false;
}
