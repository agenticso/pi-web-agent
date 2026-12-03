// Session + chat routes.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionManager } from "../../runtime/sessions.ts";

function json(res: ServerResponse, code: number, body: unknown): void {
	res.writeHead(code, { "content-type": "application/json" });
	res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
	let body = "";
	for await (const chunk of req) body += chunk;
	try {
		return JSON.parse(body || "{}");
	} catch {
		return {};
	}
}

export async function handleSessions(
	req: IncomingMessage,
	res: ServerResponse,
	parts: string[],
	sessions: SessionManager,
): Promise<boolean> {
	const method = req.method ?? "GET";
	// parts = ["api","sessions", ...]
	if (parts.length === 2) {
		if (method === "GET") {
			json(res, 200, { sessions: await sessions.list() });
			return true;
		}
		if (method === "POST") {
			const body = (await readBody(req)) as { title?: string };
			const meta = await sessions.create({ title: body.title });
			json(res, 201, meta);
			return true;
		}
	}
	const id = parts[2];
	if (!id) return false;
	if (parts.length === 3) {
		if (method === "GET") {
			const meta = await sessions.get(id);
			if (!meta) return json(res, 404, { error: "not found" }), true;
			const [history, usage] = await Promise.all([sessions.history(id), sessions.usage(id)]);
			json(res, 200, { ...meta, history, usage });
			return true;
		}
		if (method === "DELETE") {
			await sessions.setArchived(id, true);
			json(res, 200, { ok: true, archived: true });
			return true;
		}
		if (method === "PATCH") {
			const body = (await readBody(req)) as { archived?: boolean; title?: string };
			if (typeof body.archived === "boolean") await sessions.setArchived(id, body.archived);
			if (typeof body.title === "string") await sessions.rename(id, body.title);
			json(res, 200, { ok: true });
			return true;
		}
	}
	if (parts.length === 4 && parts[3] === "history" && method === "GET") {
		json(res, 200, { items: await sessions.history(id) });
		return true;
	}
	if (parts.length === 4 && parts[3] === "usage" && method === "GET") {
		json(res, 200, { usage: await sessions.usage(id) });
		return true;
	}
	if (parts.length === 4 && parts[3] === "chat" && method === "POST") {
		const body = (await readBody(req)) as { content?: string };
		if (typeof body.content !== "string" || !body.content.trim()) {
			json(res, 400, { error: "empty content" });
			return true;
		}
		const meta = await sessions.get(id);
		if (!meta) return json(res, 404, { error: "not found" }), true;
		if (meta.archived) return json(res, 409, { error: "session archived" }), true;
		const { submissionId } = await sessions.chat(id, body.content);
		json(res, 202, { ok: true, submissionId });
		return true;
	}
	return false;
}
