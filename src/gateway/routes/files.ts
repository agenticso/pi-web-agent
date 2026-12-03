// File management: tree, read, write, upload — all jail-checked to session cwd.
import type { IncomingMessage, ServerResponse } from "node:http";
import { promises as fs, createReadStream, existsSync } from "node:fs";
import path from "node:path";
import type { SessionManager } from "../../runtime/sessions.ts";

function json(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  let body = "";
  for await (const chunk of req) body += chunk;
  try { return JSON.parse(body || "{}"); } catch { return {}; }
}

/** Resolve and jail-check a path against the session workspace. */
function resolvePath(cwd: string, relPath: string): string | null {
  const resolved = path.resolve(cwd, relPath);
  const normalized = path.normalize(resolved);
  if (!normalized.startsWith(path.normalize(cwd) + path.sep) && normalized !== path.normalize(cwd)) {
    return null; // path traversal attempt
  }
  return normalized;
}

async function buildTree(dir: string, baseDir: string, depth = 0, maxDepth = 4): Promise<unknown[]> {
  if (depth > maxDepth) return [];
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue; // skip hidden
      const fullPath = path.join(dir, entry.name);
      const relPath = path.relative(baseDir, fullPath);
      if (entry.isDirectory()) {
        items.push({
          name: entry.name,
          path: relPath,
          type: "dir",
          children: await buildTree(fullPath, baseDir, depth + 1, maxDepth),
        });
      } else {
        const stat = await fs.stat(fullPath);
        items.push({
          name: entry.name,
          path: relPath,
          type: "file",
          size: stat.size,
          modified: stat.mtimeMs,
        });
      }
    }
    return items.sort((a: any, b: any) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  } catch {
    return [];
  }
}

export async function handleFiles(
  req: IncomingMessage,
  res: ServerResponse,
  parts: string[], // ["api","sessions",sid,"files"...]
  sessions: SessionManager,
): Promise<boolean> {
  const method = req.method ?? "GET";
  const sid = parts[2];
  const meta = await sessions.get(sid);
  if (!meta) { json(res, 404, { error: "session not found" }); return true; }
  const cwd = meta.cwd;
  const subPath = parts[4] || "";

  // GET /api/sessions/:sid/files — tree (parts: [api, sessions, sid, files])
  if (parts.length === 4 && parts[3] === "files" && method === "GET") {
    const tree = await buildTree(cwd, cwd);
    json(res, 200, { tree });
    return true;
  }

  // GET /api/sessions/:sid/file?path=xxx — read file (parts: [api, sessions, sid, file])
  if (parts.length === 4 && parts[3] === "file" && method === "GET") {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const relPath = url.searchParams.get("path") || "";
    const fullPath = resolvePath(cwd, relPath);
    if (!fullPath) { json(res, 403, { error: "path traversal blocked" }); return true; }
    if (!existsSync(fullPath)) { json(res, 404, { error: "not found" }); return true; }
    const stat = await fs.stat(fullPath);
    if (stat.size > 1024 * 1024) { json(res, 413, { error: "file too large (>1MB)" }); return true; }
    const content = await fs.readFile(fullPath, "utf8");
    const ext = path.extname(fullPath).slice(1);
    json(res, 200, { path: relPath, content, language: ext, size: stat.size });
    return true;
  }

  // PUT /api/sessions/:sid/file — write file
  if (parts.length === 4 && parts[3] === "file" && method === "PUT") {
    const body = (await readBody(req)) as { path?: string; content?: string };
    if (!body.path || typeof body.content !== "string") {
      json(res, 400, { error: "path and content required" });
      return true;
    }
    const fullPath = resolvePath(cwd, body.path);
    if (!fullPath) { json(res, 403, { error: "path traversal blocked" }); return true; }
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, body.content);
    json(res, 200, { ok: true, path: body.path });
    return true;
  }

  // POST /api/sessions/:sid/file/diff?path=xxx — git diff
  if (parts.length === 5 && parts[4] === "diff" && method === "GET") {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const relPath = url.searchParams.get("path") || ".";
    const fullPath = resolvePath(cwd, relPath);
    if (!fullPath) { json(res, 403, { error: "path traversal blocked" }); return true; }
    const { execSync } = await import("node:child_process");
    try {
      const diff = execSync(`git diff -- "${relPath}" 2>/dev/null || true`, { cwd, encoding: "utf8", timeout: 5000 });
      const status = execSync(`git status --porcelain -- "${relPath}" 2>/dev/null || true`, { cwd, encoding: "utf8", timeout: 5000 });
      json(res, 200, { diff, status });
    } catch {
      json(res, 200, { diff: "", status: "" });
    }
    return true;
  }

  return false;
}
