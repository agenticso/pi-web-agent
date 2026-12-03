// Unified event bus: every outbound event gets a durable seq; SSE clients resume with Last-Event-ID.
import type { Harness } from "@earendil-works/pi-durable";
import { defineDoc } from "@earendil-works/pi-durable";
import { context } from "./harness.ts";

export type BusEvent = {
	seq: number;
	ts: number;
	type: string;
	sessionId: string | null;
	payload: unknown;
};

const SeqDoc = defineDoc<{ value: number }>({
	kind: "platform.seq",
	version: 1,
	scope: "session",
	checkpointWhen: () => false,
	initial: () => ({ value: 0 }),
});

const RING_MAX = 10_000;

type Subscriber = {
	send: (ev: BusEvent) => void;
	filter: (ev: BusEvent) => boolean;
	lastSeq: number;
};

export class EventBus {
	#ring: BusEvent[] = [];
	#subs = new Set<Subscriber>();
	#seq = 0;

	async init(harness: Harness): Promise<void> {
		this.#seq = await harness.commit((tx) => tx.doc(SeqDoc).then((d) => d.value), context);
	}

	async emit(type: string, payload: unknown, sessionId: string | null): Promise<BusEvent> {
		const seq = this.#seq + 1;
		const ev: BusEvent = { seq, ts: Date.now(), type, sessionId, payload };
		this.#ring.push(ev);
		if (this.#ring.length > RING_MAX) this.#ring.splice(0, this.#ring.length - RING_MAX);
		this.#seq = seq;
		// Best-effort durable cursor (bounded: only every 50th event + milestones are worth a commit).
		if (seq % 50 === 0 || type.startsWith("approval.") || type === "job.event") {
			this.#harness
				?.commit((tx) => tx.doc(SeqDoc).then((d) => void (d.value = seq)), context)
				.catch(() => {});
		}
		for (const s of this.#subs) {
			if (ev.seq > s.lastSeq && s.filter(ev)) {
				try {
					s.send(ev);
					s.lastSeq = ev.seq;
				} catch {
					this.#subs.delete(s);
				}
			}
		}
		return ev;
	}

	/** Replay events after `afterSeq` (from the ring) — used for Last-Event-ID resume. */
	replay(afterSeq: number, filter: (ev: BusEvent) => boolean): BusEvent[] {
		return this.#ring.filter((ev) => ev.seq > afterSeq && filter(ev));
	}

	subscribe(sub: Subscriber): () => void {
		this.#subs.add(sub);
		return () => this.#subs.delete(sub);
	}

	#harness: Harness | null = null;
	attachHarness(h: Harness): void {
		this.#harness = h;
	}
}

export const bus = new EventBus();
