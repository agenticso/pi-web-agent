import { useEffect, useRef } from "react";
import { useApp, type TimelineItem } from "../store/app";

const EMPTY_ITEMS: TimelineItem[] = [];
import { t } from "../lib/i18n";

export default function Timeline() {
  const lang = useApp((s) => s.lang);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const timelineRaw = useApp((s) => (s.activeSessionId ? s.timeline[s.activeSessionId] : undefined));
  const liveText = useApp((s) => (s.activeSessionId ? s.liveText[s.activeSessionId] : undefined));
  const timeline = timelineRaw ?? EMPTY_ITEMS;
  const isWorking = useApp((s) => (s.activeSessionId ? s.isWorking[s.activeSessionId] : undefined)) ?? false;
  const sessions = useApp((s) => s.sessions);
  const bottomRef = useRef<HTMLDivElement>(null);

  const session = sessions.find((s) => s.id === activeSessionId);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [timeline.length, liveText]);

  if (!activeSessionId) {
    return (
      <div className="flex-1 flex items-center justify-center" style={{ color: "var(--muted)" }}>
        Select or create a session
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {session && (
        <div className="text-xs pb-2 border-b" style={{ color: "var(--muted)", borderColor: "var(--border)" }}>
          {session.title} · {session.model.modelId} · {session.permissionTier}
        </div>
      )}
      {timeline.map((item, idx) => (
        <div key={`${item.id}-${idx}`}>
          {item.role === "user" && (
            <div className="flex justify-end">
              <div
                className="max-w-[80%] px-4 py-2 rounded-lg text-sm whitespace-pre-wrap"
                style={{ background: "var(--user)", color: "var(--text)" }}
              >
                {item.content}
              </div>
            </div>
          )}
          {item.role === "assistant" && (
            <div
              className="px-4 py-3 rounded-lg text-sm whitespace-pre-wrap"
              style={{ background: "var(--panel)", border: "1px solid var(--border)" }}
            >
              {item.content}
              {item.toolCalls && item.toolCalls.length > 0 && (
                <div className="mt-2 space-y-1">
                  {item.toolCalls.map((tc, i) => (
                    <div key={i} className="text-xs px-2 py-1 rounded" style={{ background: "var(--bg)", color: "var(--accent)" }}>
                      ⚙ {tc.name}({JSON.stringify(tc.arguments).slice(0, 80)})
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {item.role === "tool" && (
            <details className="text-xs px-3 py-2 rounded border border-dashed" style={{ borderColor: "var(--border)", color: "var(--muted)" }}>
              <summary className="cursor-pointer" style={{ color: "var(--accent)" }}>
                🔧 {item.toolName}
              </summary>
              <pre className="mt-2 whitespace-pre-wrap overflow-x-auto" style={{ maxHeight: "200px", overflowY: "auto" }}>
                {item.content.slice(0, 2000)}
              </pre>
            </details>
          )}
        </div>
      ))}
      {liveText != null && liveText !== "" && (
        <div
          className="px-4 py-3 rounded-lg text-sm whitespace-pre-wrap"
          style={{ background: "var(--panel)", border: "1px solid var(--accent)" }}
        >
          {liveText}
          <span className="inline-block w-2 h-4 ml-1 animate-pulse" style={{ background: "var(--accent)" }} />
        </div>
      )}
      {isWorking && !liveText && (
        <div className="flex items-center gap-2 text-sm" style={{ color: "var(--muted)" }}>
          <div className="w-2 h-2 rounded-full animate-pulse" style={{ background: "var(--accent)" }} />
          {t(lang, "working")}
        </div>
      )}
      <div ref={bottomRef} />
    </div>
  );
}
