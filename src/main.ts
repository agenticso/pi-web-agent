// pi-web-agent platform entry point (Phase 1: multi-session runtime + SSE).
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.ts";
import { context, openHarness } from "./runtime/harness.ts";
import { SessionManager } from "./runtime/sessions.ts";
import { bus } from "./runtime/events.ts";
import { buildApprovalGate, pendingApprovals, ApprovalSignal } from "./runtime/approvals.ts";
import { checkAuth, loadToken, rotateToken } from "./gateway/auth.ts";
import { handleEventsSync } from "./gateway/sse.ts";
import { handleSessions } from "./gateway/routes/sessions.ts";
import { handleApprovals } from "./gateway/routes/approvals.ts";
import { handleFiles } from "./gateway/routes/files.ts";
import { handleTerminal } from "./gateway/routes/terminal.ts";
import { handleMcp } from "./tools/mcp/route.ts";
import { handleJobs } from "./gateway/routes/jobs.ts";
import { Scheduler } from "./runtime/scheduler.ts";

const publicDir = path.join(config.root, "web", "dist");

async function main(): Promise<void> {
	loadToken();
	const sessions = new SessionManager();
	const approvalGate = buildApprovalGate(sessions);
	const harness = await openHarness(approvalGate);
	sessions.setHarness(harness);
	bus.attachHarness(harness);
	await bus.init(harness);
	await sessions.init();
	const scheduler = new Scheduler(harness, sessions);
	scheduler.start();

	// Task graph → event bus (task center / observability in later phases).
	type GraphNode = {
		id: string;
		kind: string;
		conversationId: string;
		background: boolean;
		abortRequested: boolean;
		state?: { status?: string; phase?: string };
	};
	const taskGraphWatch = await harness.watchTaskGraph(context);
	await taskGraphWatch.start(async (call) => {
		if (call.kind === "value") {
			const tasks = (call.value as { tasks: Record<string, GraphNode> }).tasks;
			await bus.emit(
				"task.graph",
				{
					live: Object.values(tasks).map((n) => ({
						id: n.id,
						kind: n.kind,
						conversationId: n.conversationId,
						status: n.state?.status,
						phase: n.state?.phase,
						abortRequested: n.abortRequested,
					})),
				},
				null,
			);
		}
	});

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
		const pathname = url.pathname;
		try {
			if (pathname === "/" && req.method === "GET") {
				const html = await readFile(path.join(publicDir, "index.html"));
				res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
				res.end(html);
				return;
			}
			if (pathname === "/api/health") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, port: config.port }));
				return;
			}
			// Static build assets carry no Authorization header; serve them without auth.
			if (pathname.startsWith("/assets/") || pathname === "/favicon.ico") {
				const filePath = path.join(publicDir, pathname);
				try {
					const data = await readFile(filePath);
					const ext = path.extname(pathname);
					const mime =
						ext === ".js" ? "text/javascript" :
						ext === ".css" ? "text/css" :
						ext === ".png" ? "image/png" :
						ext === ".svg" ? "image/svg+xml" :
						"application/octet-stream";
					res.writeHead(200, { "content-type": mime, "cache-control": "public, max-age=3600" });
					res.end(data);
					return;
				} catch {
					res.writeHead(404, { "content-type": "application/json" });
					res.end(JSON.stringify({ error: "not found" }));
					return;
				}
			}
			if (!checkAuth(req, url)) {
				res.writeHead(401, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "unauthorized" }));
				return;
			}
			if (pathname === "/api/events" && req.method === "GET") {
				handleEventsSync(req, res, url, sessions);
				return;
			}
			if (pathname === "/api/auth/rotate" && req.method === "POST") {
				const token = rotateToken();
				await bus.emit("auth.rotated", { at: Date.now() }, null);
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, token }));
				return;
			}
			const parts = pathname.split("/").filter(Boolean);
			if (parts[0] === "api" && parts[1] === "sessions") {
				if (await handleSessions(req, res, parts, sessions)) return;
			}
			if (parts[0] === "api" && parts[1] === "approvals") {
				if (await handleApprovals(req, res, parts, harness)) return;
			}
			if (parts[0] === "api" && parts[1] === "sessions" && (parts[3] === "files" || parts[3] === "file")) {
				if (await handleFiles(req, res, parts, sessions)) return;
			}
			if (parts[0] === "api" && parts[1] === "sessions" && parts[3] === "terminals") {
				if (await handleTerminal(req, res, parts, sessions)) return;
			}
			if (parts[0] === "api" && parts[1] === "mcp") {
				if (await handleMcp(req, res, parts)) return;
			}
			if (parts[0] === "api" && parts[1] === "jobs") {
				if (await handleJobs(req, res, parts, scheduler)) return;
			}
			res.writeHead(404, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "not found" }));
		} catch (err) {
			console.error("request error:", err);
			if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: String((err as Error)?.message ?? err) }));
		}
	});

	server.listen(config.port, "0.0.0.0", () => {
		console.log(`pi-web-agent (platform) listening on 0.0.0.0:${config.port}, db=${config.dbPath}`);
	});

	const shutdown = async (): Promise<void> => {
		await taskGraphWatch.stop().catch(() => {});
		await sessions.shutdown();
		await harness.close(context);
		server.close();
		process.exit(0);
	};
	process.on("SIGTERM", () => void shutdown());
	process.on("SIGINT", () => void shutdown());
}

main().catch((err) => {
	console.error("fatal:", err);
	process.exit(1);
});
