import { create } from "zustand";
import { ChatMessage } from "@/types/api";
import type { MomentPinPayload } from "../lib/api";

export interface ActiveReplayContext {
  gridSeriesId: string;
  gridGameId: string;
  roundNumber: number;
  replayT: number;
  vodT: number | null;
}

export interface PinnedMoment {
  gridSeriesId: string;
  gridGameId: string;
  roundNumber: number;
  replayT: number;
  vodT: number | null;
  pin: MomentPinPayload;
  summary: string;
}

interface CoachStoreState {
  selectedSeriesId: string;
  currentGameIndex: number;
  selectedPlayerId: string | null;
  currentRound: number;
  totalRounds: number;
  chatMessages: ChatMessage[];
  activeReplayContext: ActiveReplayContext | null;
  pinnedMoment: PinnedMoment | null;

  addChatMessage: (message: ChatMessage) => void;
  updateLastAssistantMessage: (text: string) => void;
  clearChat: () => void;
  setChatMessages: (messages: ChatMessage[]) => void;
  setActiveReplayContext: (ctx: ActiveReplayContext | null) => void;
  setPinnedMoment: (moment: PinnedMoment | null) => void;
  setMatchId: (matchId: string) => void;
  setGameIndex: (index: number) => void;
  setSelectedPlayerId: (playerId: string | null) => void;
  setCurrentRound: (round: number) => void;
  setTotalRounds: (total: number) => void;
}

export const useCoachStore = create<CoachStoreState>((set) => ({
  // vlr.gg match id; empty until the match list loads and AppShell picks the newest Cloud9 match.
  selectedSeriesId: "",
  currentGameIndex: 0,
  selectedPlayerId: null,
  currentRound: 1,
  totalRounds: 24,
  chatMessages: [],
  activeReplayContext: null,
  pinnedMoment: null,

  addChatMessage: (message: ChatMessage) =>
    set((state) => ({ chatMessages: [...state.chatMessages, message] })),
  updateLastAssistantMessage: (text: string) =>
    set((state) => {
      if (state.chatMessages.length === 0) {
        return { chatMessages: [{ role: "assistant", text }] };
      }
      const next = [...state.chatMessages];
      const lastIdx = next.length - 1;
      if (next[lastIdx].role === "assistant") {
        next[lastIdx] = { ...next[lastIdx], text };
      } else {
        next.push({ role: "assistant", text });
      }
      return { chatMessages: next };
    }),
  clearChat: () => set({ chatMessages: [] }),
  setChatMessages: (messages: ChatMessage[]) => set({ chatMessages: messages }),
  setActiveReplayContext: (ctx: ActiveReplayContext | null) => set({ activeReplayContext: ctx }),
  setPinnedMoment: (moment: PinnedMoment | null) => set({ pinnedMoment: moment }),
  setMatchId: (matchId: string) =>
    set({
      selectedSeriesId: matchId,
      currentGameIndex: 0,
      currentRound: 1,
      selectedPlayerId: null,
      activeReplayContext: null,
      pinnedMoment: null,
    }),
  setGameIndex: (index: number) =>
    set({
      currentGameIndex: index,
      currentRound: 1,
      activeReplayContext: null,
      pinnedMoment: null,
    }),
  setSelectedPlayerId: (playerId: string | null) =>
    set({ selectedPlayerId: playerId }),
  setCurrentRound: (round: number) => set({ currentRound: round }),
  setTotalRounds: (total: number) => set({ totalRounds: total }),
}));
