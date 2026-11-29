import { useCoachStore, ActiveReplayContext, PinnedMoment } from "./coachStore";

const SAMPLE_CONTEXT: ActiveReplayContext = {
  gridSeriesId: "2775984",
  gridGameId: "g1",
  roundNumber: 4,
  replayT: 32.5,
  vodT: 412.5,
};

const SAMPLE_MOMENT: PinnedMoment = {
  gridSeriesId: "2775984",
  gridGameId: "g1",
  roundNumber: 4,
  replayT: 32.5,
  vodT: 412.5,
  pin: {
    surface: "map",
    x: 0.42,
    y: 0.61,
    region: "A Main",
  },
  summary: "Round 4 at A Main",
};

describe("coachStore state and actions", () => {
  beforeEach(() => {
    useCoachStore.setState({
      selectedSeriesId: "",
      currentGameIndex: 0,
      selectedPlayerId: null,
      currentRound: 1,
      totalRounds: 24,
      chatMessages: [],
      activeReplayContext: null,
      pinnedMoment: null,
    });
  });

  it("starts with no match selected (AppShell picks one from the vlr.gg list)", () => {
    const initialStore = useCoachStore.getInitialState();
    expect(initialStore.selectedSeriesId).toBe("");
    expect(initialStore.currentGameIndex).toBe(0);
    expect(initialStore.currentRound).toBe(1);
    expect(initialStore.totalRounds).toBe(24);
  });

  it("updates currentRound, totalRounds, and selectedPlayerId", () => {
    const store = useCoachStore.getState();
    store.setCurrentRound(7);
    store.setTotalRounds(26);
    store.setSelectedPlayerId("OXY");

    const state = useCoachStore.getState();
    expect(state.currentRound).toBe(7);
    expect(state.totalRounds).toBe(26);
    expect(state.selectedPlayerId).toBe("OXY");
  });

  it("updates activeReplayContext and pinnedMoment", () => {
    const store = useCoachStore.getState();
    store.setActiveReplayContext(SAMPLE_CONTEXT);
    store.setPinnedMoment(SAMPLE_MOMENT);

    const state = useCoachStore.getState();
    expect(state.activeReplayContext).toEqual(SAMPLE_CONTEXT);
    expect(state.pinnedMoment).toEqual(SAMPLE_MOMENT);
  });

  it("resets map index, round, player, activeReplayContext, and pinnedMoment on setMatchId", () => {
    const store = useCoachStore.getState();
    store.setGameIndex(2);
    store.setCurrentRound(9);
    store.setSelectedPlayerId("OXY");
    store.setActiveReplayContext(SAMPLE_CONTEXT);
    store.setPinnedMoment(SAMPLE_MOMENT);

    store.setMatchId("vlr-99999");

    const state = useCoachStore.getState();
    expect(state.selectedSeriesId).toBe("vlr-99999");
    expect(state.currentGameIndex).toBe(0);
    expect(state.currentRound).toBe(1);
    expect(state.selectedPlayerId).toBeNull();
    expect(state.activeReplayContext).toBeNull();
    expect(state.pinnedMoment).toBeNull();
  });

  it("resets round, activeReplayContext, and pinnedMoment on setGameIndex", () => {
    const store = useCoachStore.getState();
    store.setCurrentRound(12);
    store.setActiveReplayContext(SAMPLE_CONTEXT);
    store.setPinnedMoment(SAMPLE_MOMENT);

    store.setGameIndex(1);

    const state = useCoachStore.getState();
    expect(state.currentGameIndex).toBe(1);
    expect(state.currentRound).toBe(1);
    expect(state.activeReplayContext).toBeNull();
    expect(state.pinnedMoment).toBeNull();
  });

  it("appends and clears chat messages", () => {
    const store = useCoachStore.getState();
    store.addChatMessage({ role: "user", text: "Why did we lose A?" });
    expect(useCoachStore.getState().chatMessages).toHaveLength(1);

    store.clearChat();
    expect(useCoachStore.getState().chatMessages).toEqual([]);
  });
});
