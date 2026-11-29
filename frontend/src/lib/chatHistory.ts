import type { ChatMessage } from "../types/api";

/** Past AI coach conversations, kept per browser in localStorage (newest first). */
export interface ChatThread {
  id: string;
  title: string;
  seriesId: string;
  gameIndex: number;
  messages: ChatMessage[];
  updatedAt: number;
}

const KEY = "c9-ai-chat-history-v1";
const MAX_THREADS = 30;

export function loadThreads(): ChatThread[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as ChatThread[]) : [];
    return Array.isArray(list) ? list.filter((t) => t && Array.isArray(t.messages)) : [];
  } catch {
    return [];
  }
}

export function saveThreads(threads: ChatThread[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(threads.slice(0, MAX_THREADS)));
  } catch {
    /* storage full or blocked: history just isn't kept */
  }
}

export function threadTitle(messages: ChatMessage[]): string {
  const first = messages.find((m) => m.role === "user")?.text.trim() ?? "New chat";
  return first.length > 48 ? `${first.slice(0, 47)}…` : first;
}

/** Insert or update `thread` and move it to the top. */
export function upsertThread(threads: ChatThread[], thread: ChatThread): ChatThread[] {
  return [thread, ...threads.filter((t) => t.id !== thread.id)].slice(0, MAX_THREADS);
}

export function newThreadId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function relativeTime(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
