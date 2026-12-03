import { useEffect, useRef, useState, useCallback } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useApp } from "../store/app";

type TerminalInfo = { id: string; createdAt: number };

export default function Terminal() {
  const token = useApp((s) => s.token);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const containerRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [activeTerm, setActiveTerm] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);

  // Load terminals when session changes
  useEffect(() => {
    if (!activeSessionId) return;
    fetch(`/api/sessions/${activeSessionId}/terminals`, { headers: { authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((d) => setTerminals(d.terminals || []))
      .catch(() => {});
  }, [activeSessionId]);

  // Create terminal
  const createTerminal = useCallback(async () => {
    if (!activeSessionId) return;
    const res = await fetch(`/api/sessions/${activeSessionId}/terminals`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ cols: 80, rows: 24 }),
    });
    const data = await res.json();
    setTerminals((prev) => [...prev, { id: data.terminalId, createdAt: Date.now() }]);
    setActiveTerm(data.terminalId);
  }, [activeSessionId, token]);

  // Setup xterm when active terminal changes
  useEffect(() => {
    if (!activeTerm || !containerRef.current) return;

    // Cleanup previous
    if (xtermRef.current) {
      xtermRef.current.dispose();
      xtermRef.current = null;
    }
    esRef.current?.close();

    const term = new XTerm({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "Menlo, Monaco, 'Courier New', monospace",
      theme: {
        background: "#0a0a0f",
        foreground: "#e4e4e7",
        cursor: "#6366f1",
        selectionBackground: "#6366f155",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    fit.fit();
    xtermRef.current = term;
    fitRef.current = fit;

    // Connect to terminal output via SSE
    const es = new EventSource(`/api/events?sessionId=${activeSessionId}&token=${token}`);
    es.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (ev.type === "terminal.output" && ev.payload?.terminalId === activeTerm) {
          term.write(ev.payload.data);
        }
        if (ev.type === "terminal.exit" && ev.payload?.terminalId === activeTerm) {
          term.write("\r\n[Terminal closed]\r\n");
        }
      } catch {}
    };
    esRef.current = es;

    // Handle input
    term.onData((data) => {
      fetch(`/api/sessions/${activeSessionId}/terminals/${activeTerm}/input`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ data }),
      }).catch(() => {});
    });

    // Handle resize
    const handleResize = () => {
      fit.fit();
      fetch(`/api/sessions/${activeSessionId}/terminals/${activeTerm}/resize`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ cols: term.cols, rows: term.rows }),
      }).catch(() => {});
    };
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      es.close();
      term.dispose();
      xtermRef.current = null;
    };
  }, [activeTerm, activeSessionId, token]);

  if (!activeSessionId) return null;

  return (
    <div className="h-full flex flex-col" style={{ background: "#0a0a0f" }}>
      <div className="flex items-center gap-2 px-3 py-2 border-b" style={{ borderColor: "#1e1e2e" }}>
        <span className="text-xs font-medium" style={{ color: "#71717a" }}>
          Terminal
        </span>
        <div className="flex gap-1 ml-2">
          {terminals.map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTerm(t.id)}
              className="text-xs px-2 py-0.5 rounded"
              style={{
                background: t.id === activeTerm ? "#6366f1" : "#1e1e2e",
                color: t.id === activeTerm ? "#fff" : "#71717a",
              }}
            >
              {t.id.slice(-6)}
            </button>
          ))}
        </div>
        <button
          onClick={createTerminal}
          className="ml-auto text-xs px-2 py-0.5 rounded"
          style={{ background: "#1e1e2e", color: "#6366f1" }}
        >
          + New
        </button>
      </div>
      <div className="flex-1 relative">
        {terminals.length === 0 ? (
          <div className="h-full flex items-center justify-center">
            <button
              onClick={createTerminal}
              className="px-4 py-2 rounded text-sm font-medium"
              style={{ background: "#6366f1", color: "#fff" }}
            >
              Open Terminal
            </button>
          </div>
        ) : (
          <div ref={containerRef} className="absolute inset-0 p-2" />
        )}
      </div>
    </div>
  );
}
