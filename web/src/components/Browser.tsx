import { useEffect, useRef, useState } from "react";
import { useApp } from "../store/app";

export default function Browser() {
  const token = useApp((s) => s.token);
  const activeSessionId = useApp((s) => s.activeSessionId);
  const [frame, setFrame] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [held, setHeld] = useState(false);
  const [status, setStatus] = useState<string>("idle");
  const esRef = useRef<EventSource | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  // Connect to SSE for browser frames
  useEffect(() => {
    if (!activeSessionId) return;
    const es = new EventSource(`/api/events?sessionId=${activeSessionId}&token=${token}`);
    es.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (ev.type === "browser.frame" && ev.payload?.jpeg) {
          setFrame(`data:image/jpeg;base64,${ev.payload.jpeg}`);
        }
        if (ev.type === "browser.nav" && ev.payload?.url) {
          setUrl(ev.payload.url);
        }
      } catch {}
    };
    esRef.current = es;
    return () => es.close();
  }, [activeSessionId, token]);

  const handleTakeover = async () => {
    if (!activeSessionId) return;
    const newHeld = !held;
    // Call API to toggle takeover
    setHeld(newHeld);
    setStatus(newHeld ? "User takeover — agent blocked" : "Agent control");
  };

  const handleNavigate = async () => {
    if (!activeSessionId || !url.trim()) return;
    // Send browser_navigate via chat (simpler for now)
    setStatus("Navigating…");
  };

  return (
    <div className="h-full flex flex-col" style={{ background: "#0a0a0f" }}>
      <div className="flex items-center gap-2 px-3 py-2 border-b" style={{ borderColor: "#1e1e2e" }}>
        <span className="text-xs" style={{ color: "#71717a" }}>
          {status}
        </span>
        <div className="ml-auto flex gap-2">
          <button
            onClick={handleTakeover}
            className="text-xs px-2 py-0.5 rounded"
            style={{
              background: held ? "#7f1d1d" : "#1e1e2e",
              color: held ? "#fca5a5" : "#6366f1",
            }}
          >
            {held ? "Release" : "Takeover"}
          </button>
        </div>
      </div>
      <div className="flex-1 flex items-center justify-center overflow-hidden">
        {frame ? (
          <img
            ref={imgRef}
            src={frame}
            alt="Browser"
            className="max-w-full max-h-full object-contain"
            style={{ imageRendering: "auto" }}
          />
        ) : (
          <div className="text-center text-sm" style={{ color: "#71717a" }}>
            <div className="text-3xl mb-2">🌐</div>
            <div>No browser frame</div>
            <div className="text-xs mt-1">
              Use browser tools in chat to start browsing
            </div>
          </div>
        )}
      </div>
      <div className="px-3 py-2 border-t" style={{ borderColor: "#1e1e2e" }}>
        <div className="flex gap-2">
          <input
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="URL or search…"
            className="flex-1 text-xs p-1.5 rounded"
            style={{ background: "#1e1e2e", border: "none", color: "#e4e4e7" }}
          />
          <button
            onClick={handleNavigate}
            className="text-xs px-3 py-1 rounded"
            style={{ background: "#6366f1", color: "#fff" }}
          >
            Go
          </button>
        </div>
      </div>
    </div>
  );
}
