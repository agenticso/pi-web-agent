import { useState, useEffect, useCallback } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { useApp } from "../store/app";
import { t } from "../lib/i18n";
import { connectSSE, fetchSessions, createSession, fetchHistory, sendChat } from "../lib/api";
import SessionList from "./SessionList";
import Timeline from "./Timeline";
import Composer from "./Composer";
import ApprovalPanel from "./ApprovalPanel";
import Terminal from "./Terminal";
import Browser from "./Browser";

export default function Shell() {
  const lang = useApp((s) => s.lang);
  const theme = useApp((s) => s.theme);
  const token = useApp((s) => s.token);
  const sessions = useApp((s) => s.sessions);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const connected = useApp((s) => s.connected);
  const setLang = useApp((s) => s.setLang);
  const setTheme = useApp((s) => s.setTheme);
  const setToken = useApp((s) => s.setToken);
  const setSessions = useApp((s) => s.setSessions);
  const setActiveSession = useApp((s) => s.setActiveSession);
  const appendTimeline = useApp((s) => s.appendTimeline);
  const setLiveText = useApp((s) => s.setLiveText);
  const clearLiveText = useApp((s) => s.clearLiveText);
  const setIsWorking = useApp((s) => s.setIsWorking);
  const setConnected = useApp((s) => s.setConnected);

  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(false);
  const [rightTab, setRightTab] = useState<"terminal" | "tasks">("terminal");

  // Load sessions on mount
  useEffect(() => {
    fetchSessions()
      .then((list) => {
        setSessions(list);
        if (list.length > 0 && !useApp.getState().activeSessionId) {
          const first = list.find((s) => !s.archived) || list[0];
          setActiveSession(first.id);
        }
      })
      .catch(console.error);
  }, []);

  // Load history when active session changes
  useEffect(() => {
    if (!activeSessionId) return;
    fetchHistory(activeSessionId)
      .then((items) => {
        const state = useApp.getState();
        // Clear existing timeline for this session and load fresh
        state.timeline[activeSessionId] = [];
        items.forEach((item) => appendTimeline(activeSessionId, item));
      })
      .catch(console.error);
  }, [activeSessionId]);

  // SSE connection for active session
  useEffect(() => {
    if (!activeSessionId) return;
    const disconnect = connectSSE(
      activeSessionId,
      (ev) => {
        const state = useApp.getState();
        switch (ev.type) {
          case "entry.committed": {
            const payload = ev.payload as { id: number; role: string; content: string; toolCalls?: unknown[]; toolName?: string };
            if (payload.role) {
              appendTimeline(activeSessionId, {
                id: payload.id,
                role: payload.role as "user" | "assistant" | "tool",
                content: payload.content,
                toolCalls: payload.toolCalls as { name: string; arguments: unknown }[] | undefined,
                toolName: payload.toolName,
              });
              if (payload.role === "assistant") {
                clearLiveText(activeSessionId);
                setIsWorking(activeSessionId, false);
              }
            }
            break;
          }
          case "live.text":
            setLiveText(activeSessionId, (ev.payload as { text: string }).text);
            setIsWorking(activeSessionId, true);
            break;
          case "turn.settled": {
            const p = ev.payload as { status: string };
            setIsWorking(activeSessionId, p.status !== "done");
            if (p.status === "done") clearLiveText(activeSessionId);
            // Refresh sessions list for updated titles
            fetchSessions().then(setSessions).catch(() => {});
            break;
          }
          case "session.updated": {
            const meta = ev.payload as { id: string; title: string };
            const existing = useApp.getState().sessions;
            const idx = existing.findIndex((s) => s.id === meta.id);
            if (idx >= 0) {
              const updated = [...existing];
              updated[idx] = { ...updated[idx], ...meta };
              setSessions(updated);
            }
            break;
          }
        }
      },
      () => setConnected(true),
      () => setConnected(false),
    );
    return disconnect;
  }, [activeSessionId]);

  const handleNewSession = useCallback(async () => {
    try {
      const meta = await createSession();
      const list = await fetchSessions();
      setSessions(list);
      setActiveSession(meta.id);
    } catch (err) {
      console.error("Failed to create session:", err);
    }
  }, []);

  const handleSend = useCallback(
    async (content: string) => {
      if (!activeSessionId || !content.trim()) return;
      setIsWorking(activeSessionId, true);
      try {
        await sendChat(activeSessionId, content);
      } catch (err) {
        console.error("Failed to send:", err);
        setIsWorking(activeSessionId, false);
      }
    },
    [activeSessionId],
  );

  if (!token) {
    return (
      <div className="h-screen flex items-center justify-center" style={{ background: "var(--bg)" }}>
        <div className="w-80 p-6 rounded-lg" style={{ background: "var(--panel)", border: "1px solid var(--border)" }}>
          <h2 className="text-lg font-semibold mb-4">{t(lang, "appName")}</h2>
          <input
            type="password"
            placeholder="Access token"
            className="w-full p-2 rounded mb-3"
            style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const val = (e.target as HTMLInputElement).value;
                if (val) setToken(val);
              }
            }}
          />
          <button
            className="w-full p-2 rounded font-medium"
            style={{ background: "var(--accent)", color: "#fff" }}
            onClick={() => {
              const input = document.querySelector("input[type=password]") as HTMLInputElement;
              if (input?.value) setToken(input.value);
            }}
          >
            {t(lang, "send")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col" style={{ background: "var(--bg)", color: "var(--text)" }}>
      {/* Header */}
      <header
        className="flex items-center gap-3 px-4 py-2 border-b"
        style={{ background: "var(--panel)", borderColor: "var(--border)" }}
      >
        <button
          onClick={() => setLeftOpen(!leftOpen)}
          className="p-1.5 rounded hover:opacity-70"
          style={{ color: "var(--muted)" }}
        >
          ☰
        </button>
        <h1 className="text-sm font-semibold">{t(lang, "appName")}</h1>
        <div className="ml-auto flex items-center gap-3">
          <span
            className="text-xs px-2 py-0.5 rounded-full"
            style={{
              background: connected ? "#064e3b" : "#7f1d1d",
              color: connected ? "#6ee7b7" : "#fca5a5",
            }}
          >
            {connected ? t(lang, "connected") : t(lang, "disconnected")}
          </span>
          <select
            value={lang}
            onChange={(e) => setLang(e.target.value as "zh" | "en")}
            className="text-xs p-1 rounded"
            style={{ background: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)" }}
          >
            <option value="zh">中文</option>
            <option value="en">EN</option>
          </select>
          <button
            onClick={() => setRightOpen(!rightOpen)}
            className="text-xs p-1 rounded"
            style={{ color: "var(--muted)" }}
          >
            {rightOpen ? "→" : "←"}
          </button>
          <button
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="text-xs p-1 rounded"
            style={{ color: "var(--muted)" }}
          >
            {theme === "dark" ? "☀️" : "🌙"}
          </button>
        </div>
      </header>

      <ApprovalPanel />
      {/* Main content */}
      <div className="flex-1 overflow-hidden">
        <PanelGroup direction="horizontal">
          {leftOpen && (
            <>
              <Panel defaultSize={20} minSize={15} maxSize={30}>
                <SessionList onNewSession={handleNewSession} />
              </Panel>
              <PanelResizeHandle
                className="w-0.5 hover:bg-indigo-500 transition-colors"
                style={{ background: "var(--border)" }}
              />
            </>
          )}
          <Panel defaultSize={leftOpen ? (rightOpen ? 55 : 80) : 100} minSize={30}>
            <div className="h-full flex flex-col">
              <Timeline />
              <Composer onSend={handleSend} />
            </div>
          </Panel>
          {rightOpen && (
            <>
              <PanelResizeHandle
                className="w-0.5 hover:bg-indigo-500 transition-colors"
                style={{ background: "var(--border)" }}
              />
              <Panel defaultSize={30} minSize={20} maxSize={50}>
                <div className="h-full flex flex-col" style={{ background: "var(--panel)" }}>
                  <div className="flex border-b" style={{ borderColor: "var(--border)" }}>
                    {(["terminal", "browser", "tasks"] as const).map((tab) => (
                      <button
                        key={tab}
                        onClick={() => setRightTab(tab)}
                        className="px-4 py-2 text-xs font-medium"
                        style={{
                          color: rightTab === tab ? "var(--accent)" : "var(--muted)",
                          borderBottom: rightTab === tab ? "2px solid var(--accent)" : "none",
                        }}
                      >
                        {tab === "terminal" ? "Terminal" : tab === "browser" ? "Browser" : t(lang, "tasks")}
                      </button>
                    ))}
                  </div>
                  <div className="flex-1 overflow-hidden">
                    {rightTab === "terminal" ? <Terminal /> : rightTab === "browser" ? <Browser /> : (
                      <div className="h-full flex items-center justify-center text-sm" style={{ color: "var(--muted)" }}>
                        Task Center (Phase 8)
                      </div>
                    )}
                  </div>
                </div>
              </Panel>
            </>
          )}
        </PanelGroup>
      </div>
    </div>
  );
}
