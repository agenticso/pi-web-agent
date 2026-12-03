import { useApp } from "../store/app";
import { t } from "../lib/i18n";
import { renameSession, archiveSession } from "../lib/api";
import { useState } from "react";

export default function SessionList({ onNewSession }: { onNewSession: () => void }) {
  const lang = useApp((s) => s.lang);
  const sessions = useApp((s) => s.sessions);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const setActiveSession = useApp((s) => s.setActiveSession);
  const setSessions = useApp((s) => s.setSessions);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [showArchived, setShowArchived] = useState(false);

  const active = sessions.filter((s) => !s.archived);
  const archived = sessions.filter((s) => s.archived);
  const display = showArchived ? archived : active;

  const handleRename = async (id: string) => {
    if (!editTitle.trim()) return;
    await renameSession(id, editTitle);
    const updated = sessions.map((s) => (s.id === id ? { ...s, title: editTitle } : s));
    setSessions(updated);
    setEditingId(null);
  };

  const handleArchive = async (id: string, archive: boolean) => {
    await archiveSession(id, archive);
    const updated = sessions.map((s) => (s.id === id ? { ...s, archived: archive } : s));
    setSessions(updated);
  };

  return (
    <div
      className="h-full flex flex-col"
      style={{ background: "var(--panel)", borderRight: "1px solid var(--border)" }}
    >
      <div className="p-3 border-b" style={{ borderColor: "var(--border)" }}>
        <button
          onClick={onNewSession}
          className="w-full p-2 rounded text-sm font-medium"
          style={{ background: "var(--accent)", color: "#fff" }}
        >
          + {t(lang, "newSession")}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">
        {display.length === 0 && (
          <div className="p-4 text-center text-sm" style={{ color: "var(--muted)" }}>
            {showArchived ? "No archived sessions" : "No sessions yet"}
          </div>
        )}
        {display.map((session) => (
          <div
            key={session.id}
            className={`px-3 py-2 cursor-pointer border-l-2 group ${
              session.id === activeSessionId ? "border-indigo-500" : "border-transparent"
            }`}
            style={{
              background: session.id === activeSessionId ? "rgba(99,102,241,0.1)" : "transparent",
            }}
            onClick={() => setActiveSession(session.id)}
          >
            {editingId === session.id ? (
              <input
                autoFocus
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                onBlur={() => handleRename(session.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleRename(session.id);
                  if (e.key === "Escape") setEditingId(null);
                }}
                className="w-full text-sm p-1 rounded"
                style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
              />
            ) : (
              <div className="flex items-center justify-between">
                <span className="text-sm truncate flex-1">{session.title}</span>
                <div className="hidden group-hover:flex gap-1">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingId(session.id);
                      setEditTitle(session.title);
                    }}
                    className="text-xs opacity-50 hover:opacity-100"
                  >
                    ✏️
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleArchive(session.id, !session.archived);
                    }}
                    className="text-xs opacity-50 hover:opacity-100"
                  >
                    {session.archived ? "↩️" : "🗃️"}
                  </button>
                </div>
              </div>
            )}
            <div className="text-xs mt-0.5" style={{ color: "var(--muted)" }}>
              {new Date(session.updatedAt).toLocaleDateString()} {session.permissionTier}
            </div>
          </div>
        ))}
      </div>
      <div className="p-2 border-t" style={{ borderColor: "var(--border)" }}>
        <button
          onClick={() => setShowArchived(!showArchived)}
          className="w-full text-xs p-1 rounded hover:opacity-70"
          style={{ color: "var(--muted)" }}
        >
          {showArchived ? "← Active" : `Archived (${archived.length})`}
        </button>
      </div>
    </div>
  );
}
