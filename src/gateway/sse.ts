// SSE endpoint: single multiplexed stream; clients resume with Last-Event-ID.
import type { IncomingMessage, ServerResponse } from "node:http";
import { bus, type BusEvent } from "../runtime/events.ts";
import type { SessionManager } from "../runtime/sessions.ts";

function writeEvent(res: ServerResponse, ev: BusEvent): void {
	res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
}

export async function handleEvents(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	sessions: SessionManager,
): Promise<void> {
	const sessionId = url.searchParams.get("sessionId"); // null = global stream (all sessions)
	const lastEventId = Number(req.headers["last-event-id"] ?? 0) || 0;

	// Load history for replay (this is the client's initial state).
	let historyItems: import("../runtime/sessions.ts").TimelineItem[] = [];
	if (sessionId) {
		await sessions.attach(sessionId);
		historyItems = await sessions.history(sessionId);
	}

	res.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
		"x-accel-buffering": "no",
	});
	res.write(`retry: 3000\n\n`);

	const filter = (ev: BusEvent): boolean => sessionId === null || ev.sessionId === sessionId || ev.sessionId === null;
	// Replay: entry/turn events from the ring buffer, plus the session's metadata
	// (sent at creation, may be gone from the ring by connect time).
	if (sessionId) {
		const meta = await sessions.get(sessionId);
		if (meta) writeEvent(res, { seq: 0, ts: meta.updatedAt, type: "session.updated", sessionId, payload: meta });
	}
	for (const item of historyItems) {
		writeEvent(res, {
			seq: 0,
			ts: Date.now(),
			type: "entry.committed",
			sessionId,
			payload: item,
		});
	}
	for (const ev of bus.replay(lastEventId, filter)) writeEvent(res, ev);
	res.write(`event: synced\ndata: ${JSON.stringify({ fromSeq: bus.replay(0, filter).at(-1)?.seq ?? lastEventId })}\n\n`);

	const unsub = bus.subscribe({
		lastSeq: lastEventId,
		filter,
		send: (ev) => writeEvent(res, ev),
	});
	req.on("close", unsub);
}

// Backwards-compatible sync signature for main.ts (calls sessions.attach internally).
export function handleEventsSync(req: IncomingMessage, res: ServerResponse, url: URL, sessions: SessionManager): void {
	void handleEvents(req, res, url, sessions).catch((err) => {
		console.error("SSE error:", err);
		if (!res.headersSent) res.writeHead(500);
		res.end();
	});
}
