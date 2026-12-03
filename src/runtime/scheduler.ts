// Durable job scheduler: immediate, delayed, cron, retry.
// Jobs persist in a session doc; a polling loop dispatches them (survives restart via durable state).
import { defineDoc } from "@earendil-works/pi-durable";
import { context } from "./harness.ts";
import type { Harness } from "@earendil-works/pi-durable";
import { bus } from "./events.ts";
import type { SessionManager } from "./sessions.ts";

export type JobSpec = {
  id: string;
  kind: "immediate" | "delayed" | "cron" | "retry";
  prompt: string;
  sessionId: string;
  cronExpr?: string;
  runAt?: number;
  maxRetries?: number;
  attempt: number;
  status: "pending" | "firing" | "fired" | "failed" | "cancelled";
  createdAt: number;
  lastFiredAt?: number;
};

const JobsDoc = defineDoc<{ jobs: JobSpec[] }>({
  kind: "platform.jobs",
  version: 1,
  scope: "session",
  checkpointWhen: () => true,
  initial: () => ({ jobs: [] }),
});

// Simple 5-field cron parser
export function nextCronRun(expr: string, from: number): number {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return from + 60_000;
  const [min, hour, dom, mon, dow] = parts;
  const date = new Date(from);
  date.setSeconds(0, 0);
  for (let i = 0; i < 525600; i++) {
    date.setMinutes(date.getMinutes() + 1);
    const m = date.getMinutes(), h = date.getHours(), d = date.getDate();
    const mo = date.getMonth() + 1, dw = date.getDay();
    if (matchField(min, m) && matchField(hour, h) && matchField(dom, d) && matchField(mon, mo) && matchField(dow, dw)) {
      return date.getTime();
    }
  }
  return from + 60_000;
}

function matchField(expr: string, val: number): boolean {
  if (expr === "*") return true;
  for (const part of expr.split(",")) {
    const range = part.split("-");
    if (range.length === 2) {
      const [s, e] = range.map(Number);
      if (val >= s && val <= e) return true;
      continue;
    }
    const step = part.split("/");
    if (step.length === 2) {
      const stride = Number(step[1]);
      if (step[0] === "*" && val % stride === 0) return true;
      continue;
    }
    if (Number(part) === val) return true;
  }
  return false;
}

export class Scheduler {
  #harness: Harness;
  #sessions: SessionManager;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(harness: Harness, sessions: SessionManager) {
    this.#harness = harness;
    this.#sessions = sessions;
  }

  async addJob(spec: Omit<JobSpec, "id" | "status" | "attempt" | "createdAt">): Promise<string> {
    const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const job: JobSpec = {
      ...spec,
      id,
      status: "pending",
      attempt: 0,
      createdAt: Date.now(),
      cronExpr: spec.cronExpr ?? null,
      runAt: spec.runAt ?? null,
      maxRetries: spec.maxRetries ?? null,
      lastFiredAt: null,
    } as JobSpec;
    await this.#harness.commit(async (tx) => {
      (await tx.doc(JobsDoc)).jobs.push(job);
    }, context);
    return id;
  }

  async listJobs(): Promise<JobSpec[]> {
    return this.#harness.commit(async (tx) => (await tx.doc(JobsDoc)).jobs, context);
  }

  async cancelJob(id: string): Promise<boolean> {
    let found = false;
    await this.#harness.commit(async (tx) => {
      const doc = await tx.doc(JobsDoc);
      const job = doc.jobs.find((j) => j.id === id);
      if (job) {
        job.status = "cancelled";
        found = true;
      }
    }, context);
    return found;
  }

  start(pollIntervalMs = 2000): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.#tick(), pollIntervalMs);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async #tick(): Promise<void> {
    try {
      const now = Date.now();
      const doc = await this.#harness.commit(async (tx) => {
        const d = await tx.doc(JobsDoc);
        return { jobs: d.jobs.map((j) => ({ ...j })) };
      }, context);

      for (const job of doc.jobs) {
        if (job.status === "cancelled" || job.status === "fired") continue;
        if (job.status === "firing") continue; // in-flight

        let shouldFire = false;
        if (job.kind === "immediate") shouldFire = true;
        else if (job.kind === "delayed" || job.kind === "retry") shouldFire = !job.runAt || job.runAt <= now;
        else if (job.kind === "cron" && job.cronExpr) {
          shouldFire = !job.lastFiredAt || nextCronRun(job.cronExpr, job.lastFiredAt) <= now;
        }

        if (!shouldFire) continue;

        // Mark as firing (prevent double-fire)
        await this.#harness.commit(async (tx) => {
          const d = await tx.doc(JobsDoc);
          const j = d.jobs.find((x) => x.id === job.id);
          if (j) j.status = "firing";
        }, context);

        await bus.emit("job.event", { jobId: job.id, status: "firing", kind: job.kind }, job.sessionId);

        try {
          await this.#sessions.chat(job.sessionId, `[Scheduled ${job.kind}] ${job.prompt}`);
          await this.#harness.commit(async (tx) => {
            const d = await tx.doc(JobsDoc);
            const j = d.jobs.find((x) => x.id === job.id);
            if (j) {
              j.status = "fired";
              j.lastFiredAt = now;
              // Re-arm cron
              if (j.kind === "cron") j.status = "pending";
            }
          }, context);
          await bus.emit("job.event", { jobId: job.id, status: "fired" }, job.sessionId);
        } catch (err) {
          await this.#harness.commit(async (tx) => {
            const d = await tx.doc(JobsDoc);
            const j = d.jobs.find((x) => x.id === job.id);
            if (j) {
              j.attempt += 1;
              if (j.kind === "retry" && j.attempt < (j.maxRetries || 3)) {
                j.status = "pending";
                j.runAt = now + Math.min(60_000 * 2 ** j.attempt, 3_600_000);
              } else {
                j.status = "failed";
              }
            }
          }, context);
          await bus.emit("job.event", { jobId: job.id, status: "failed", error: String(err) }, job.sessionId);
        }
      }
    } catch (err) {
      console.error("scheduler tick error:", err);
    }
  }
}
