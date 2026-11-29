import React from "react";
import { render, screen, fireEvent, act, within, waitFor } from "@testing-library/react";
import CoachDashboardPage from "../app/coach/page";

jest.mock("next/navigation", () => ({
  usePathname: () => "/coach",
  useRouter: () => ({ push: jest.fn() }),
}));
import { useCoachStore } from "../store/coachStore";
import { CoachingReportResponse, FeaturedSeries } from "../types/api";

// Real vlr.gg catalog rows (GET /api/v1/featured-series), newest first.
const TEST_SERIES: FeaturedSeries[] = [
  {
    series_id: "530911",
    teams: "NRG vs Cloud9",
    team1_name: "NRG",
    team2_name: "Cloud9",
    team1_score: 2,
    team2_score: 1,
    score: "2 - 1",
    winner: "NRG",
    event: "VCT 2025: Americas Stage 2",
    year: 2025,
    region: "Americas",
    stage: "Stage 2",
    date: "2025-08-30",
    is_cloud9: true,
  },
  {
    series_id: "475898",
    teams: "Cloud9 vs Sentinels",
    team1_name: "Cloud9",
    team2_name: "Sentinels",
    team1_score: 2,
    team2_score: 1,
    score: "2 - 1",
    event: "VCT 2025: Americas Stage 1",
    year: 2025,
    region: "Americas",
    stage: "Stage 1",
    date: "2025-04-24",
    is_cloud9: true,
  },
  {
    series_id: "167348",
    teams: "KOI vs NRG",
    team1_name: "KOI",
    team2_name: "NRG",
    team1_score: 0,
    team2_score: 2,
    score: "0 - 2",
    winner: "NRG",
    event: "Champions Tour 2023: LOCK//IN São Paulo",
    year: 2023,
    region: "International",
    stage: "LOCK//IN",
    date: "2023-02-13",
    is_cloud9: false,
  },
];

const TEST_REPORT: CoachingReportResponse = {
  series_id: "475898",
  team1_name: "Cloud9",
  team2_name: "Sentinels",
  total_games: 2,
  selected_game_index: 0,
  games: [
    {
      game_id: "1",
      map_name: "Ascent",
      rounds: Array.from({ length: 24 }, (_, i) => ({
        round_number: i + 1,
        winning_team_id: i % 2 === 0 ? "Cloud9" : "Sentinels",
        round_winner_name: i % 2 === 0 ? "Cloud9" : "Sentinels",
        win_condition: i % 3 === 0 ? "SpikeDefused" : "Elimination",
        kills: [
          {
            event_id: `kill-${i}-1`,
            killer_id: "OXY",
            victim_id: "zekken",
            killer_name: "OXY",
            victim_name: "zekken",
            weapon: "Vandal",
            occurred_at: "00:0:15",
            killer_position: { x: 320, y: 220, z: 0 },
            victim_position: { x: 290, y: 280, z: 0 },
            is_first_blood: true,
          },
        ],
        ability_casts: [],
        spike_planted: i % 2 === 1,
        spike_planter_id: i % 2 === 1 ? "vanity" : null,
        spike_plant_time: null,
      })),
    },
    {
      game_id: "2",
      map_name: "Bind",
      rounds: [],
    },
  ],
  total_mistakes_detected: 1,
  mistakes: [
    {
      mistake_type: "UNTRADED_FIRST_DEATH",
      player_id: "OXY",
      player_name: "OXY",
      character_name: "Jett",
      team_name: "Cloud9",
      round_number: 1,
      occurred_at: "00:0:15",
      win_prob_delta: -0.312,
      description: "Untraded opening death with no return trade within 3.5 seconds.",
      coaching_fix: "Establish buddy-system spacing (< 6 meters) and hold crossfire angles rather than dry-peeking before support utility.",
    },
  ],
  player_reports: [
    {
      player_id: "OXY",
      player_name: "OXY",
      character_name: "Jett",
      team_name: "Cloud9",
      mistake_count: 1,
      cumulative_xrw_tax: -0.312,
      primary_vulnerability: "UNTRADED_FIRST_DEATH",
      actionable_summary: "OXY: Establish buddy-system spacing (< 6 meters) and hold crossfire angles rather than dry-peeking before support utility.",
      mistakes: [],
    },
  ],
  prescribed_drills: [
    {
      drill_name: "Buddy-System Contact & Trade Timing 2v2",
      target_players: ["OXY"],
      target_player_names: ["OXY"],
      drill_objective: "Reinforce sub-6m proximity spacing.",
      setup_steps: ["Pair entry fragger and secondary trader at choke entrance."],
      success_criterion: "Trade kill completed within 2.0 seconds in at least 80% of repetitions.",
    },
  ],
  player_stats: {
    OXY: {
      player: "OXY",
      team: "Cloud9",
      agent: "Jett",
      k: 22,
      d: 14,
      a: 4,
      acs: 284,
      adr: 182,
      fk: 7,
      fd: 2,
    },
    zekken: {
      player: "zekken",
      team: "Sentinels",
      agent: "Raze",
      k: 18,
      d: 17,
      a: 3,
      acs: 231,
      adr: 150,
      fk: 3,
      fd: 4,
    },
  },
  round_insights: Array.from({ length: 24 }, (_, i) => ({
    round_number: i + 1,
    narrative: `Round ${i + 1} concluded with Cloud9 victory.`,
    blunder_culprit: "OXY",
    win_prob_tax: -0.24,
    tactical_directive: "Coordinate flash utility with duelist entry.",
    player_stat_verdict: "OXY has 7 FK and 2 FD (284 ACS).",
    recommended_drill: {
      drill_name: "Buddy-System Contact & Trade Timing 2v2",
      target_players: ["OXY"],
      target_player_names: ["OXY"],
      drill_objective: "Reinforce spacing.",
      setup_steps: [],
      success_criterion: "80%",
    },
  })),
};

global.fetch = jest.fn((url: string | URL | Request) => {
  const urlStr = url.toString();
  if (urlStr.includes("/featured-series")) {
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(TEST_SERIES),
    });
  }
  return Promise.resolve({
    ok: true,
    json: () => Promise.resolve(TEST_REPORT),
  });
}) as jest.Mock;

describe("Coach page layout", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useCoachStore.setState({
      selectedSeriesId: "475898",
      currentGameIndex: 0,
      selectedPlayerId: null,
      currentRound: 1,
      totalRounds: 24,
      chatMessages: [],
      activeReplayContext: null,
      pinnedMoment: null,
    });
  });

  it("shows brand, match button, map tabs and stats nav in the header", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    expect(screen.getByText("CLOUD9")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /change match/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /map 1: ascent/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /map 2: bind/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "General Stats" })).toHaveAttribute("href", "/stats");
    expect(await screen.findByTestId("series-score")).toHaveTextContent(/2\s*–\s*1/);
    expect(screen.getByTestId("map-score")).toBeInTheDocument();
  });

  it("drops the old series dropdown and telemetry badge", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    expect(screen.queryByRole("combobox", { name: /select series/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/live telemetry/i)).not.toBeInTheDocument();
  });

  it("opens the match picker as a floating dialog and switches matches", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    fireEvent.click(screen.getByRole("button", { name: /change match/i }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(within(dialog).getByRole("list")).getByText("KOI"));
    expect(useCoachStore.getState().selectedSeriesId).toBe("167348");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the newest Cloud9 match from the vlr.gg list when nothing is selected", async () => {
    useCoachStore.setState({ selectedSeriesId: "" });
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    await waitFor(() => expect(useCoachStore.getState().selectedSeriesId).toBe("530911"));
  });

  it("defaults to the 2D replay tab", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    expect(screen.getByRole("tab", { name: "Replay", selected: true })).toBeInTheDocument();
  });

  it("shows the full-match scoreboard for both teams on the Player Stats tab", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    fireEvent.click(screen.getByRole("tab", { name: "Stats" }));
    expect(screen.getByRole("region", { name: "Cloud9 scoreboard" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Sentinels scoreboard" })).toBeInTheDocument();
    expect(screen.getByText("OXY")).toBeInTheDocument();
    expect(screen.getByText("zekken")).toBeInTheDocument();
  });

  it("has no AI Analysis tab and no rule-based mistake, report or drill panels", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    expect(screen.queryByRole("tab", { name: "AI Analysis" })).not.toBeInTheDocument();
    expect(screen.queryByText(/all match mistakes/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId("player-error-report-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("training-drills-card")).not.toBeInTheDocument();
  });

  it("renders the AI coach sidebar with ready prompts and a chat box", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    const sidebar = screen.getByRole("complementary", { name: /ai coach/i });
    expect(within(sidebar).getByRole("button", { name: "Summarize this match" })).toBeInTheDocument();
    expect(within(sidebar).getByRole("textbox", { name: /ask the coach/i })).toBeInTheDocument();
  });

  it("switches the active map from the header tabs", async () => {
    await act(async () => {
      render(<CoachDashboardPage />);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /map 2: bind/i }));
    });
    expect(useCoachStore.getState().currentGameIndex).toBe(1);
  });

  it("renders VlrReplayViewer on 2D Replay tab when vlr replay returns matched telemetry", async () => {
    const origFetch = global.fetch;
    global.fetch = jest.fn((url: string | URL | Request) => {
      const urlStr = url.toString();
      if (urlStr.includes("/featured-series")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(TEST_SERIES) });
      }
      if (urlStr.includes("/api/v1/vlr/match/") && urlStr.includes("/replay")) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              matched: true,
              matched_by: "vlr_round_tracker",
              event: "VCT Americas - Stage 1 2025",
              date: "2025-04-25T00:00:00Z",
              teams_label: "Cloud9 vs Sentinels",
              series_id: "2775984",
              game_id: "g1",
              map: "ascent",
              bounds: { min: { x: -5000, y: -11000 }, max: { x: 8000, y: 2000 } },
              teams: { T1: "Cloud9", T2: "Sentinels" },
              rounds: [
                {
                  n: 1,
                  sides: { T1: "attacker", T2: "defender" },
                  winner: "T1",
                  end: { type: "elimination", inferred: true },
                  duration: 40,
                  plant: null,
                  players: [
                    { id: "p1", name: "OXY", tid: "T1", side: "attacker", agent: "jett", loadout: 3900, money: 100, armor: 50, weapons: ["vandal"], op: false },
                  ],
                  kills: [],
                  casts: [],
                  frames: [{ t: 0, p: { p1: [500, -1000] } }],
                  shots: [],
                  aims: [],
                  hp_events: [],
                  spike: [],
                },
              ],
              scoreboard: {
                provider: "vlr",
                url: "https://www.vlr.gg/475898/?game=213490",
                score: { Sentinels: 13, Cloud9: 9 },
                series: { Sentinels: 2, Cloud9: 0 },
                player_stats: {},
              },
            }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(TEST_REPORT) });
    }) as jest.Mock;

    try {
      await act(async () => {
        render(<CoachDashboardPage />);
      });

      // The real vlr.gg result replaces the match list's demo "2 - 1" and the demo map score.
      expect(await screen.findByTestId("series-score")).toHaveTextContent(/Cloud9\s*0\s*–\s*2\s*Sentinels/);
      expect(screen.getByTestId("map-score")).toHaveTextContent(/9\s*:\s*13/);
      expect(screen.getByTestId("vlr-replay-canvas")).toBeInTheDocument();
      expect(screen.getByText(/VCT Americas - Stage 1 2025/i)).toBeInTheDocument();
      expect(screen.getByTestId("vlr-replay-container")).toHaveClass("overflow-hidden");
    } finally {
      global.fetch = origFetch;
    }
  });

  it("never flashes old MinimapReplay or RoundSelection while match-replay is pending or unmatched", async () => {
    const origFetch = global.fetch;
    let resolveReplay!: (value: Response) => void;
    const pendingReplay = new Promise<Response>((res) => {
      resolveReplay = res;
    });

    global.fetch = jest.fn((url: string | URL | Request) => {
      const urlStr = url.toString();
      if (urlStr.includes("/featured-series")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(TEST_SERIES) } as Response);
      }
      if (urlStr.includes("/api/v1/vlr/match/") && urlStr.includes("/replay")) {
        return pendingReplay;
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(TEST_REPORT) } as Response);
    }) as jest.Mock;

    try {
      await act(async () => {
        render(<CoachDashboardPage />);
      });

      // While match-replay is still pending, old minimap/watercolor UI must never flash
      expect(screen.queryByTestId("map-card")).not.toBeInTheDocument();
      expect(screen.queryByTestId("round-selection-card")).not.toBeInTheDocument();
      expect(screen.queryByText(/No exact GRID telemetry match/i)).not.toBeInTheDocument();
      expect(screen.getByTestId("vlr-replay-loading")).toBeInTheDocument();

      await act(async () => {
        resolveReplay({
          ok: true,
          json: () => Promise.resolve({ matched: false, reason: "not_found" }),
        } as Response);
      });

      expect(screen.queryByTestId("map-card")).not.toBeInTheDocument();
      expect(screen.queryByTestId("round-selection-card")).not.toBeInTheDocument();
      expect(screen.getByTestId("vlr-replay-empty")).toBeInTheDocument();
    } finally {
      global.fetch = origFetch;
    }
  });
});
