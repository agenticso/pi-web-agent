// Subagent tool: delegate tasks to child agents with independent context.
// Uses durable signal-based waiting (pattern from pi-durable example 43).
import { defineTool, defineSignal, SubmissionSettled } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";

export function createSubagentTool() {
  return defineTool({
    name: "subagent",
    description:
      "Delegate a subtask to an independent agent with its own context. Returns the subagent's final answer. Use for parallelizable work.",
    parameters: obj({
      task: str(),
      model: opt(str()),
    }),
    replay: "safe",
    async execute({ task }, api, ctx) {
      // Check if we already have a settled result (idempotent replay)
      const settledState = await api.readSignal(SubmissionSettled, "answer", ctx);
      if (settledState?.kind === "value") {
        const settled = settledState.value;
        if (settled.status !== "done") {
          return { output: [{ type: "text", text: `Subagent ${settled.status}` }], isError: true };
        }
        const answerId = settled.answer;
        if (!answerId) return { output: [{ type: "text", text: "No answer" }], isError: true };
        const entry = await api.commit(async (tx) => tx.entry(answerId as never), ctx);
        const msg = entry?.model?.[0];
        const text = msg?.role === "assistant"
          ? msg.content.filter((c: { type: string }) => c.type === "text").map((c: { text?: string }) => c.text).join("")
          : "";
        return { output: [{ type: "text", text: `Subagent result:\n${text}` }] };
      }

      // Create or reuse child conversation (idempotent)
      const childId = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
        if (existing) return String(existing.id);
        const c = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        return String(c.id);
      }, ctx);

      const handle = await api.conversation(childId, ctx);

      // Submit and wait via signal
      await handle.submit(
        { type: "input", content: task, requestId: `subagent:${api.taskId}` },
        { notify: { taskId: api.taskId, key: "answer" } },
        ctx,
      );

      // Park until the submission settles
      return { kind: "sleep", signals: [SubmissionSettled.key("answer")] };
    },
  });
}
