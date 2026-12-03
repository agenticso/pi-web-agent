// Session manager: one session = one durable conversation + own workspace + metadata doc.
// pi-durable has no conversation metadata/title API, so we keep our own session-scoped index doc.
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { Conversation, Harness } from "@earendil-works/pi-durable";
import { AssistantEntry, ToolResultEntry, UserEntry, UsageDoc, defineDoc } from "@earendil-works/pi-durable";
import { config, type PermissionTier } from "../config.ts";
import { context, defaultAgent } from "./harness.ts";
import { bus } from "./events.ts";

export type SessionMeta = {
	id: string; // conversation id
	legacy?: boolean; // true for the pre-platform root conversation
	title: string;
	createdAt: number;
	updatedAt: number;
	archived: boolean;
	cwd: string;
	permissionTier: PermissionTier;
	model: { provider: string; modelId: string };
	paused: boolean;
};

export type TimelineItem = {
	id: number;
	role: "user" | "assistant" | "tool";
	content: string;
	toolCalls?: { name: string; arguments: unknown }[];
	toolName?: string;
	ts?: number;
};

const SessionIndex = defineDoc<{ sessions: SessionMeta[] }>({
	kind: "platform.sessions",
	version: 1,
	scope: "session",
	checkpointWhen: (value) => value.sessions.length % 20 === 0,
	initial: () => ({ sessions: [] }),
});

const LEGACY_ROOT_ID = "root"; // marker only; the real id is whatever the harness minted

export class SessionManager {
	#harness: Harness;
	#watchHandles = new Map<string, { stop: () => Promise<void> }>();
	#booting = true;

	constructor(harness?: Harness) {
		this.#harness = harness!;
	}

	/** Wire the harness after construction (the gate needs the manager first). */
	setHarness(harness: Harness): void {
		this.#harness = harness;
	}

	async init(): Promise<void> {
		this.#booting = true;
		// Synthesize the legacy session if this database predates the platform.
		const index = await this.#readIndex();
		if (!index.sessions.some((s) => s.legacy)) {
			const root = await this.#harness.root(context, { agent: defaultAgent() });
			const meta: SessionMeta = {
				id: String(root.id),
				legacy: true,
				title: "Legacy chat",
				createdAt: Date.now(),
				updatedAt: Date.now(),
				archived: false,
				cwd: config.legacyWorkspace,
				permissionTier: config.defaultTier,
				model: { provider: "kimi-local", modelId: config.kimi.modelId },
				paused: false,
			};
			// A separate commit after root()'s own: write the index record.
			await this.#harness.commit(async (tx) => {
				(await tx.doc(SessionIndex)).sessions = [meta];
			}, context);
			await this.attach(String(root.id));
			return;
		}
		for (const s of index.sessions) {
			if (!s.archived) await this.attach(s.id);
		}
		this.#booting = false;
	}

	async #readIndex(): Promise<{ sessions: SessionMeta[] }> {
		const observation = await this.#harness.observeDoc(SessionIndex, { value: undefined }, context);
		return { sessions: observation?.value.sessions ?? [] };
	}

	async list(): Promise<SessionMeta[]> {
		const { sessions } = await this.#readIndex();
		return [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
	}

	async get(id: string): Promise<SessionMeta | undefined> {
		return (await this.#readIndex()).sessions.find((s) => s.id === id);
	}

	async create(opts: { title?: string; tier?: PermissionTier }): Promise<SessionMeta> {
		const now = Date.now();
		const meta: SessionMeta = {
			id: "pending",
			title: opts.title?.trim() || "New session",
			createdAt: now,
			updatedAt: now,
			archived: false,
			cwd: "",
			permissionTier: opts.tier ?? config.defaultTier,
			model: { provider: "kimi-local", modelId: config.kimi.modelId },
			paused: false,
		};
		const conv = await this.#harness.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: defaultAgent(),
				init: async (tx, convId) => {
					const cwd = path.join(config.workspacesDir, String(convId));
					meta.id = String(convId);
					meta.cwd = cwd;
					(await tx.doc(SessionIndex)).sessions.push(meta);
				},
			},
			context,
		);
		meta.id = String(conv.id);
		meta.cwd = path.join(config.workspacesDir, String(conv.id));
		mkdirSync(meta.cwd, { recursive: true });
		await conv.configure({ cwd: meta.cwd }, context);
		await this.attach(conv.id);
		await bus.emit("session.updated", meta, String(conv.id));
		return meta;
	}

	async setArchived(id: string, archived: boolean): Promise<void> {
		await this.#harness.commit(async (tx) => {
			const doc = await tx.doc(SessionIndex);
			const s = doc.sessions.find((x) => x.id === id);
			if (s) {
				s.archived = archived;
				s.updatedAt = Date.now();
			}
		}, context);
		if (archived) await this.detach(id);
		else await this.attach(id);
		await bus.emit("session.updated", await this.get(id), String(id));
	}

	async rename(id: string, title: string): Promise<void> {
		await this.#harness.commit(async (tx) => {
			const doc = await tx.doc(SessionIndex);
			const s = doc.sessions.find((x) => x.id === id);
			if (s) {
				s.title = title.trim() || s.title;
				s.updatedAt = Date.now();
			}
		}, context);
		await bus.emit("session.updated", await this.get(id), String(id));
	}

	/** Reattach (idempotent) the conversation watch that pumps events for one session. */
	async attach(id: string): Promise<void> {
		if (this.#watchHandles.has(id)) return;
		const conv = await this.#harness.conversation(id as never, context).catch(() => undefined);
		if (!conv) return;
		const page = await conv.entries({}, 500, undefined, context);
		for (const entry of page.items) this.#emitted.add(entry.id);
		const watch = await conv.watch(context, { min: 50, max: 200 });
		let lastLive = "";
		await watch.start(async (call) => {
			if (call.kind !== "value") return;
			const view = call.value;
			for (const entry of view.entries) {
				try {
					await this.#emitEntry(id, entry);
				} catch (err) {
					console.error(`[sessions] emitEntry error for ${id}:`, err);
				}
			}
			const live = view.docs["pi.live"] as { generation?: { message?: { content?: { type: string; text?: string }[] } } } | undefined;
			const block = live?.generation?.message?.content?.find((c) => c.type === "text");
			const text = block?.text ?? "";
			if (text && text !== lastLive) {
				lastLive = text;
				await bus.emit("live.text", { text }, id);
			}
		});
		this.#watchHandles.set(id, watch);
	}

	async detach(id: string): Promise<void> {
		const h = this.#watchHandles.get(id);
		if (h) {
			this.#watchHandles.delete(id);
			await h.stop().catch(() => {});
		}
	}

	#emitted = new Set<number>();

	async #emitEntry(sessionId: string, entry: { id: number; kind: string; model?: unknown }): Promise<void> {
		if (this.#emitted.has(entry.id)) return;
		this.#emitted.add(entry.id);
		if (this.#emitted.size > 20_000) {
			// bound the seen-set; entries are also recoverable from history API
			this.#emitted = new Set([...this.#emitted].slice(-10_000));
		}
		if (UserEntry.is(entry as never)) {
			const msg = (entry as { model?: { content?: unknown }[] }).model?.[0];
			const content = typeof msg?.content === "string" ? msg.content : "";
			await this.#touch(sessionId);
			await bus.emit("entry.committed", { id: entry.id, role: "user", content }, sessionId);
			return;
		}
		if (AssistantEntry.is(entry as never)) {
			const msg = (entry as { model?: { role?: string; content?: { type: string; text?: string }[] }[] }).model?.[0];
			const text =
				msg?.role === "assistant"
					? (msg.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("")
					: "";
			const toolCalls =
				msg?.role === "assistant"
					? (msg.content ?? [])
							.filter((c) => c.type === "toolCall")
							.map((c) => ({ name: (c as { name?: string }).name ?? "tool", arguments: (c as { arguments?: unknown }).arguments }))
					: [];
			if (toolCalls.length === 0 && !text) return; // skip empty/failed generations
			await this.#touch(sessionId);
			await bus.emit("entry.committed", { id: entry.id, role: "assistant", content: text, toolCalls }, sessionId);
			return;
		}
		if (ToolResultEntry.is(entry as never)) {
			const msg = (entry as { model?: { toolName?: string; content?: { type: string; text?: string }[] }[] }).model?.[0];
			const text = (msg?.content ?? []).map((c) => (c.type === "text" ? c.text ?? "" : "")).join("");
			await bus.emit(
				"entry.committed",
				{ id: entry.id, role: "tool", toolName: msg?.toolName ?? "tool", content: text.slice(0, 8000) },
				sessionId,
			);
		}
	}

	async #touch(id: string): Promise<void> {
		// updatedAt drives the session list ordering; throttle commits.
		const now = Date.now();
		const s = await this.get(id);
		if (!s || now - s.updatedAt < 5000) return;
		await this.#harness.commit(async (tx) => {
			const doc = await tx.doc(SessionIndex);
			const x = doc.sessions.find((y) => y.id === id);
			if (x) x.updatedAt = now;
		}, context).catch(() => {});
	}

	/** Submit a user turn; returns the submission id for correlation. */
	async chat(id: string, content: string): Promise<{ submissionId: string }> {
		const conv: Conversation = await this.#harness.conversation(id as never, context);
		const requestId = `turn:${id}:${Date.now()}`;
		const submission = await conv.submit({ type: "input", content, requestId }, context);
		submission.wait(context).then(
			async (settled) => {
				await bus.emit(
					"turn.settled",
					{ requestId, status: settled.status, ...(settled.status !== "done" ? { detail: (settled as { reason?: string }).reason } : {}) },
					id,
				);
			},
			async (err) => bus.emit("error", { message: String((err as Error)?.message ?? err), context: "turn" }, id),
		);
		return { submissionId: requestId };
	}

	/** Newest-first transcript projection for the UI. */
	async history(id: string, limit = 200): Promise<TimelineItem[]> {
		const conv = await this.#harness.conversation(id as never, context);
		const page = await conv.entries({}, limit, undefined, context);
		const items: TimelineItem[] = [];
		for (const entry of [...page.items].reverse()) {
			if (UserEntry.is(entry)) {
				const msg = entry.model?.[0];
				items.push({ id: entry.id, role: "user", content: typeof msg?.content === "string" ? msg.content : "" });
			} else if (AssistantEntry.is(entry)) {
				const msg = entry.model?.[0];
				const text =
					msg?.role === "assistant"
						? msg.content.filter((c) => c.type === "text").map((c) => c.text).join("")
						: "";
				const toolCalls =
					msg?.role === "assistant"
						? msg.content.filter((c) => c.type === "toolCall").map((c) => ({ name: c.name, arguments: c.arguments }))
						: [];
				if (toolCalls.length === 0 && !text) continue;
				items.push({ id: entry.id, role: "assistant", content: text, toolCalls });
			} else if (ToolResultEntry.is(entry)) {
				const msg = entry.model?.[0];
				const text = msg?.content.map((c) => (c.type === "text" ? c.text : "")).join("") ?? "";
				items.push({ id: entry.id, role: "tool", toolName: msg?.toolName ?? "tool", content: text.slice(0, 20_000) });
			}
		}
		return items;
	}

	#entriesToTimeline(entries: { id: number; kind: string; model?: unknown }[]): TimelineItem[] {
		const items: TimelineItem[] = [];
		for (const entry of entries) {
			if (UserEntry.is(entry as never)) {
				const msg = (entry as { model?: { content?: unknown }[] }).model?.[0];
				items.push({ id: entry.id, role: "user", content: typeof msg?.content === "string" ? msg.content : "" });
			} else if (AssistantEntry.is(entry as never)) {
				const msg = (entry as { model?: { role?: string; content?: { type: string; text?: string }[] }[] }).model?.[0];
				const text = msg?.role === "assistant" ? (msg.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("") : "";
				const toolCalls = msg?.role === "assistant" ? (msg.content ?? []).filter((c) => c.type === "toolCall").map((c) => ({ name: (c as { name?: string }).name ?? "tool", arguments: (c as { arguments?: unknown }).arguments })) : [];
				if (toolCalls.length === 0 && !text) continue;
				items.push({ id: entry.id, role: "assistant", content: text, toolCalls });
			} else if (ToolResultEntry.is(entry as never)) {
				const msg = (entry as { model?: { toolName?: string; content?: { type: string; text?: string }[] }[] }).model?.[0];
				const text = (msg?.content ?? []).map((c) => (c.type === "text" ? c.text ?? "" : "")).join("");
				items.push({ id: entry.id, role: "tool", toolName: msg?.toolName ?? "tool", content: text.slice(0, 20_000) });
			}
		}
		return items;
	}

	async usage(id: string): Promise<unknown> {
		// Per-conversation usage lives in the pi.usage document; read it via a one-shot observation.
		const observation = await this.#harness.observeDoc(UsageDoc, id as never, { value: undefined }, context);
		return observation?.value ?? null;
	}

	async shutdown(): Promise<void> {
		for (const id of [...this.#watchHandles.keys()]) await this.detach(id);
	}
}

export function workspaceExists(cwd: string): boolean {
	return existsSync(cwd);
}
