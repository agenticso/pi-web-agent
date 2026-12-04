import { useState, useRef, useEffect } from "react";
import { useApp } from "../store/app";
import { t } from "../lib/i18n";

export default function Composer({ onSend }: { onSend: (content: string) => void }) {
  const lang = useApp((s) => s.lang);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const isWorking = useApp((s) => (s.activeSessionId ? s.isWorking[s.activeSessionId] : undefined)) ?? false;
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, [activeSessionId]);

  const handleSubmit = () => {
    if (!value.trim() || !activeSessionId) return;
    onSend(value);
    setValue("");
  };

  return (
    <div className="p-3 border-t" style={{ background: "var(--panel)", borderColor: "var(--border)" }}>
      <div className="flex gap-2 max-w-4xl mx-auto">
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder={t(lang, "inputPlaceholder")}
          rows={2}
          className="flex-1 p-3 rounded-lg text-sm resize-none focus:outline-none focus:ring-1"
          style={{
            background: "var(--bg)",
            border: "1px solid var(--border)",
            color: "var(--text)",
            "--tw-ring-color": "var(--accent)",
          } as React.CSSProperties}
        />
        <div className="flex flex-col gap-1">
          <button
            onClick={handleSubmit}
            disabled={!value.trim() || !activeSessionId}
            className="px-4 py-2 rounded-lg text-sm font-medium disabled:opacity-40"
            style={{ background: "var(--accent)", color: "#fff" }}
          >
            {t(lang, "send")}
          </button>
          {isWorking && (
            <button
              className="px-4 py-1 rounded-lg text-xs font-medium"
              style={{ background: "#7f1d1d", color: "#fca5a5" }}
            >
              {t(lang, "stop")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
