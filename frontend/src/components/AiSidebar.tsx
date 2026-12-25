"use client";

import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, History, Plus, Trash2 } from "lucide-react";
import { useCoachStore } from "../store/coachStore";
import { streamChatMessage, type MomentContextPayload } from "../lib/api";
import { clock } from "../lib/replayMath";
import { WINGMAN_ICON } from "../lib/valorantAssets";
import {
  type ChatThread,
  loadThreads,
  newThreadId,
  relativeTime,
  saveThreads,
  threadTitle,
  upsertThread,
} from "../lib/chatHistory";

export const READY_PROMPTS = [
  "Summarize this match",
  "Who made the most mistakes?",
  "What were the top blunders?",
  "Which drills should we run?",
];

const COLLAPSED_KEY = "c9-ai-sidebar-collapsed";

/** Gekko's Wingman, with a small inline fallback if the CDN image can't load. */
export function WingmanAvatar({ size = 28, className = "" }: { size?: number; className?: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <span
      className={`wingman-avatar inline-flex flex-shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#7dd3fc] to-[#008cd4] ${className}`}
      style={{ width: size, height: size }}
    >
      {broken ? (
        <svg viewBox="0 0 24 24" width={size * 0.62} height={size * 0.62} aria-hidden="true">
          <path
            d="M12 4c-1.6 0-2.6 1-3.2 2.2L6 4.5l.9 3.3C5.7 9 5 10.6 5 12.4 5 16.6 8.1 20 12 20s7-3.4 7-7.6c0-1.8-.7-3.4-1.9-4.6l.9-3.3-2.8 1.7C14.6 5 13.6 4 12 4Z"
            fill="#ecfeff"
          />
          <circle cx="9.6" cy="12" r="1.3" fill="#0c4a6e" />
          <circle cx="14.4" cy="12" r="1.3" fill="#0c4a6e" />
          <path d="M9.5 15.4c1.5 1.1 3.5 1.1 5 0" stroke="#0c4a6e" strokeWidth="1.2" fill="none" strokeLinecap="round" />
        </svg>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={WINGMAN_ICON}
          alt=""
          aria-hidden="true"
          onError={() => setBroken(true)}
          style={{ width: size * 0.7, height: size * 0.7 }}
          className="object-contain drop-shadow"
        />
      )}
    </span>
  );
}

export function AiSidebar() {
  const selectedSeriesId = useCoachStore((s) => s.selectedSeriesId);
  const currentGameIndex = useCoachStore((s) => s.currentGameIndex);
  const messages = useCoachStore((s) => s.chatMessages);
  const addChatMessage = useCoachStore((s) => s.addChatMessage);
  const updateLastAssistantMessage = useCoachStore((s) => s.updateLastAssistantMessage);
  const setChatMessages = useCoachStore((s) => s.setChatMessages);
  const activeReplayContext = useCoachStore((s) => s.activeReplayContext);
  const pinnedMoment = useCoachStore((s) => s.pinnedMoment);
  const setPinnedMoment = useCoachStore((s) => s.setPinnedMoment);

  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [hasStreamedToken, setHasStreamedToken] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [threadId, setThreadId] = useState<string>(() => newThreadId());
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setThreads(loadThreads());
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSED_KEY) === "1");
    } catch {
      /* ignore */
    }
    setHydrated(true);
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages, isSending]);

  // Keep the open conversation in the history as it grows.
  useEffect(() => {
    if (messages.length === 0) return;
    setThreads((prev) => {
      const existing = prev.find((t) => t.id === threadId);
      const next = upsertThread(prev, {
        id: threadId,
        title: threadTitle(messages),
        seriesId: existing?.seriesId ?? selectedSeriesId,
        gameIndex: existing?.gameIndex ?? currentGameIndex,
        messages,
        updatedAt: Date.now(),
      });
      saveThreads(next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, threadId]);

  function toggleCollapsed(next: boolean) {
    setCollapsed(next);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  function startNewChat() {
    setChatMessages([]);
    setThreadId(newThreadId());
    setShowHistory(false);
  }

  function openThread(t: ChatThread) {
    setThreadId(t.id);
    setChatMessages(t.messages);
    setShowHistory(false);
  }

  function deleteThread(id: string) {
    setThreads((prev) => {
      const next = prev.filter((t) => t.id !== id);
      saveThreads(next);
      return next;
    });
    if (id === threadId) startNewChat();
  }

  async function ask(text: string) {
    const question = text.trim();
    if (!question || isSending) return;
    const priorHistory = messages.slice(-8);
    setShowHistory(false);
    addChatMessage({ role: "user", text: question });
    setDraft("");
    setIsSending(true);
    setHasStreamedToken(false);
    let streamed = "";
    let startedBubble = false;
    try {
      const momentPayload: MomentContextPayload | null = pinnedMoment
        ? {
            round_number: pinnedMoment.roundNumber,
            replay_t: pinnedMoment.replayT,
            vod_t: pinnedMoment.vodT,
            pin: pinnedMoment.pin,
          }
        : activeReplayContext
          ? {
              round_number: activeReplayContext.roundNumber,
              replay_t: activeReplayContext.replayT,
              vod_t: activeReplayContext.vodT,
            }
          : null;
      const reply = await streamChatMessage(question, selectedSeriesId, currentGameIndex, momentPayload, {
        history: priorHistory,
        onToken: (chunk) => {
          streamed += chunk;
          if (!startedBubble) {
            startedBubble = true;
            setHasStreamedToken(true);
            addChatMessage({ role: "assistant", text: streamed });
          } else {
            updateLastAssistantMessage(streamed);
          }
        },
      });
      if (startedBubble) {
        updateLastAssistantMessage(reply);
      } else {
        addChatMessage({ role: "assistant", text: reply });
      }
    } catch {
      if (!startedBubble) {
        addChatMessage({
          role: "assistant",
          text: "Could not reach the coach service. Check that the backend is running on port 8000.",
        });
      }
    } finally {
      setIsSending(false);
      setHasStreamedToken(false);
    }
  }

  return (
    <aside
      aria-label="AI Coach"
      data-collapsed={collapsed ? "true" : "false"}
      className={`${hydrated ? "ai-sidebar-shell " : ""}flex-shrink-0 flex flex-col min-h-0 overflow-hidden bg-gradient-to-b from-sky-300/80 via-sky-200/80 to-sky-100 border-l border-sky-400/60 ${
        collapsed ? "w-full lg:w-14" : "w-full lg:w-[360px]"
      }`}
    >
      {collapsed ? (
        <div className="ai-sidebar-panel flex lg:flex-col items-center gap-3 px-2 py-3 opacity-100">
          <button
            type="button"
            aria-label="Open AI coach"
            title="Open Wingman (AI coach)"
            onClick={() => toggleCollapsed(false)}
            className="ai-chip group flex flex-col items-center gap-1 rounded-xl p-1 hover:bg-sky-100"
          >
            <WingmanAvatar size={34} className="ai-bob" />
            <ChevronLeft className="h-3.5 w-3.5 text-sky-600 transition-transform group-hover:-translate-x-0.5" aria-hidden="true" />
          </button>
          {messages.length > 0 && (
            <span className="rounded-full bg-[#008cd4] px-1.5 text-[10px] font-bold text-white" title="Messages in this chat">
              {messages.length}
            </span>
          )}
        </div>
      ) : (
        <div className="ai-sidebar-panel flex-1 min-h-0 flex flex-col w-full lg:w-[360px] opacity-100">
      <div className="px-3 py-2.5 border-b border-sky-400/60 bg-gradient-to-r from-sky-300/80 to-sky-200/40 flex items-center gap-2">
        <h2 className="flex items-center" title="Wingman (AI coach)">
          <WingmanAvatar size={32} className="ai-bob" />
          <span className="sr-only">AI Coach</span>
        </h2>
        <span aria-hidden className="ai-pulse-dot h-1.5 w-1.5 rounded-full bg-[#00aeef]" />
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={startNewChat}
            aria-label="New chat"
            title="New chat"
            className="rounded-md p-1.5 text-sky-700 transition-colors hover:bg-sky-200/70"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            aria-label="Chat history"
            aria-pressed={showHistory}
            title="Chat history"
            className={`rounded-md p-1.5 transition-colors ${
              showHistory ? "bg-sky-200 text-[#006296]" : "text-sky-700 hover:bg-sky-200/70"
            }`}
          >
            <History className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => toggleCollapsed(true)}
            aria-label="Collapse AI coach"
            title="Collapse"
            className="rounded-md p-1.5 text-sky-700 transition-colors hover:bg-sky-200/70"
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {showHistory ? (
        <div role="region" aria-label="Chat history" className="ai-msg-in flex-1 min-h-0 overflow-y-auto px-3 py-3">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-sky-700">Past chats</p>
          {threads.length === 0 ? (
            <p className="text-xs text-slate-500">No saved chats yet. Ask Wingman something to start one.</p>
          ) : (
            <ul className="space-y-1.5">
              {threads.map((t) => (
                <li key={t.id} className="ai-msg-in group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openThread(t)}
                    className={`min-w-0 flex-1 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                      t.id === threadId
                        ? "border-sky-300 bg-white shadow-sm"
                        : "border-sky-100 bg-white/70 hover:border-sky-300 hover:bg-white"
                    }`}
                  >
                    <span className="block truncate text-sm font-semibold text-slate-800">{t.title}</span>
                    <span className="block text-[11px] text-slate-500">
                      {t.messages.length} messages · {relativeTime(t.updatedAt)}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteThread(t.id)}
                    aria-label={`Delete chat ${t.title}`}
                    className="rounded p-1 text-slate-400 opacity-0 transition-opacity hover:text-rose-600 group-hover:opacity-100 focus:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          <div className="px-4 py-3 border-b border-sky-200">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-700 mb-2">Quick analysis</p>
            <div className="flex flex-wrap gap-1.5">
              {READY_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={isSending}
                  onClick={() => ask(prompt)}
                  className="ai-chip px-2.5 py-1 rounded-full border border-sky-300 bg-sky-100 text-xs text-sky-900 hover:bg-sky-100 hover:border-sky-300 disabled:opacity-50"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>

          <div role="log" aria-label="Chat messages" className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
            {messages.length === 0 && (
              <div className="ai-msg-in flex items-start gap-2">
                <WingmanAvatar size={24} />
                <p className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-slate-700">
                  Pick a quick analysis above, or ask your own question about the selected match.
                </p>
              </div>
            )}
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div
                  key={i}
                  className="ai-msg-in ml-8 rounded-lg bg-gradient-to-br from-[#00aeef] to-[#008cd4] text-white px-3 py-2 text-sm whitespace-pre-wrap shadow-sm shadow-sky-300/60"
                >
                  {m.text}
                </div>
              ) : (
                <div key={i} className="ai-msg-in flex items-start gap-2 mr-2">
                  <WingmanAvatar size={24} />
                  <div className="min-w-0 rounded-lg border border-sky-300 bg-sky-50 text-slate-900 px-3 py-2 text-sm whitespace-pre-wrap shadow-sm shadow-sky-200">
                    {m.text}
                  </div>
                </div>
              )
            )}
            {isSending && !hasStreamedToken && (
              <div className="ai-msg-in mr-4 flex items-center gap-2 text-xs text-slate-500">
                <WingmanAvatar size={24} className="ai-bob" />
                <span aria-hidden className="ai-typing inline-flex gap-1 rounded-lg border border-sky-200 bg-white/80 px-2.5 py-2">
                  <span /> <span /> <span />
                </span>
                <span>Wingman is thinking...</span>
              </div>
            )}
            <div ref={endRef} />
          </div>
        </>
      )}

      {pinnedMoment && (
        <div
          data-testid="aisidebar-pinned-chip"
          className="ai-msg-in mx-3 mt-2 flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-950"
        >
          <span className="truncate font-semibold">
            Pinned: R{pinnedMoment.roundNumber} {clock(pinnedMoment.replayT)} - {pinnedMoment.pin.label || pinnedMoment.summary}
          </span>
          <button
            type="button"
            onClick={() => setPinnedMoment(null)}
            className="flex-shrink-0 text-[11px] font-bold text-amber-800 hover:text-amber-950"
          >
            Clear
          </button>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
        className="p-3 border-t border-sky-400/60 bg-sky-300/50 flex gap-2"
      >
        <input
          aria-label="Ask the coach"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask Wingman about this match..."
          className="flex-1 min-w-0 rounded-lg border border-sky-200 bg-white px-3 py-2 text-sm transition-shadow focus:outline-none focus:border-[#008cd4] focus:ring-2 focus:ring-sky-200"
        />
        <button
          type="submit"
          disabled={isSending || !draft.trim()}
          className="px-3 py-2 rounded-lg bg-[#008cd4] text-white text-sm font-semibold transition-transform hover:bg-[#006296] active:scale-95 disabled:opacity-50"
        >
          Send
        </button>
      </form>
        </div>
      )}
    </aside>
  );
}
