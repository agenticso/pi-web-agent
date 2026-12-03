import { create } from "zustand";
import type { Lang } from "../lib/i18n";

export type SessionMeta = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  cwd: string;
  permissionTier: string;
  model: { provider: string; modelId: string };
  paused: boolean;
};

export type TimelineItem = {
  id: number;
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls?: { name: string; arguments: unknown }[];
  toolName?: string;
};

export type BusEvent = {
  seq: number;
  ts: number;
  type: string;
  sessionId: string | null;
  payload: unknown;
};

type AppState = {
  lang: Lang;
  theme: "dark" | "light";
  token: string;
  sessions: SessionMeta[];
  activeSessionId: string | null;
  timeline: Record<string, TimelineItem[]>;
  liveText: Record<string, string>;
  isWorking: Record<string, boolean>;
  connected: boolean;
  lastSeq: number;

  setLang: (l: Lang) => void;
  setTheme: (t: "dark" | "light") => void;
  setToken: (t: string) => void;
  setSessions: (s: SessionMeta[]) => void;
  setActiveSession: (id: string | null) => void;
  appendTimeline: (sessionId: string, item: TimelineItem) => void;
  setLiveText: (sessionId: string, text: string) => void;
  clearLiveText: (sessionId: string) => void;
  setIsWorking: (sessionId: string, working: boolean) => void;
  setConnected: (c: boolean) => void;
  setLastSeq: (s: number) => void;
};

export const useApp = create<AppState>((set) => ({
  lang: (localStorage.getItem("lang") as Lang) || "zh",
  theme: (localStorage.getItem("theme") as "dark" | "light") || "dark",
  token: new URLSearchParams(location.search).get("token") || localStorage.getItem("token") || "",
  sessions: [],
  activeSessionId: null,
  timeline: {},
  liveText: {},
  isWorking: {},
  connected: false,
  lastSeq: 0,

  setLang: (lang) => {
    localStorage.setItem("lang", lang);
    set({ lang });
  },
  setTheme: (theme) => {
    localStorage.setItem("theme", theme);
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },
  setToken: (token) => {
    localStorage.setItem("token", token);
    set({ token });
  },
  setSessions: (sessions) => set({ sessions }),
  setActiveSession: (activeSessionId) => set({ activeSessionId }),
  appendTimeline: (sessionId, item) =>
    set((state) => {
      const existing = state.timeline[sessionId] || [];
      if (existing.some((e) => e.id === item.id && e.id !== 0)) return state;
      return { timeline: { ...state.timeline, [sessionId]: [...existing, item] } };
    }),
  setLiveText: (sessionId, text) =>
    set((state) => ({ liveText: { ...state.liveText, [sessionId]: text } })),
  clearLiveText: (sessionId) =>
    set((state) => {
      const { [sessionId]: _, ...rest } = state.liveText;
      return { liveText: rest };
    }),
  setIsWorking: (sessionId, isWorking) =>
    set((state) => ({ isWorking: { ...state.isWorking, [sessionId]: isWorking } })),
  setConnected: (connected) => set({ connected }),
  setLastSeq: (lastSeq) => set({ lastSeq }),
}));

// Initialize theme
document.documentElement.dataset.theme = useApp.getState().theme;
