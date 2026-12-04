import { useApp } from "../store/app";
import type { BusEvent } from "../store/app";

function authHeaders(): Record<string, string> {
  const token = useApp.getState().token;
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function request(path: string, options: RequestInit = {}): Promise<Response> {
  return fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...authHeaders(), ...options.headers },
  });
}

export async function fetchSessions() {
  const res = await request("/api/sessions");
  if (!res.ok) throw new Error(`fetchSessions: ${res.status}`);
  const data = await res.json();
  return data.sessions as import("../store/app").SessionMeta[];
}

export async function createSession(title?: string) {
  const res = await request("/api/sessions", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw new Error(`createSession: ${res.status}`);
  return (await res.json()) as import("../store/app").SessionMeta;
}

export async function fetchHistory(sessionId: string) {
  const res = await request(`/api/sessions/${sessionId}/history`);
  if (!res.ok) throw new Error(`fetchHistory: ${res.status}`);
  const data = await res.json();
  return data.items as import("../store/app").TimelineItem[];
}

export async function sendChat(sessionId: string, content: string) {
  const res = await request(`/api/sessions/${sessionId}/chat`, {
    method: "POST",
    body: JSON.stringify({ content }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `sendChat: ${res.status}`);
  }
  return res.json();
}

export async function renameSession(sessionId: string, title: string) {
  await request(`/api/sessions/${sessionId}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

export async function archiveSession(sessionId: string, archived: boolean) {
  await request(`/api/sessions/${sessionId}`, {
    method: "PATCH",
    body: JSON.stringify({ archived }),
  });
}

export function connectSSE(
  sessionId: string | null,
  onEvent: (ev: BusEvent) => void,
  onConnected: () => void,
  onDisconnected: () => void,
): () => void {
  let es: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const connect = () => {
    if (stopped) return;
    const token = useApp.getState().token;
    const qs = new URLSearchParams();
    if (sessionId) qs.set("sessionId", sessionId);
    // EventSource cannot send Authorization headers; pass the token as a query param
    // (accepted by the server, logged as the deprecated-but-supported path).
    if (token) qs.set("token", token);
    const url = `/api/events?${qs.toString()}`;
    es = new EventSource(url);
    es.onopen = () => onConnected();
    es.onerror = () => {
      onDisconnected();
      es?.close();
      if (!stopped) retryTimer = setTimeout(connect, 3000);
    };
    es.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data) as BusEvent;
        onEvent(ev);
      } catch {
        /* ignore parse errors */
      }
    };
  };

  connect();
  return () => {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    es?.close();
  };
}
