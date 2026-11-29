"use client";

import React, { useState } from "react";
import { useCoachStore } from "../../store/coachStore";
import { AppShell } from "../../components/AppShell";
import { VlrReplayViewer } from "../../components/VlrReplayViewer";
import { MatchScoreboard } from "../../components/MatchScoreboard";
import { getMapDisplayName } from "../../lib/mapCoords";
import { useCoachMatchData } from "../../hooks/useCoachMatchData";

type MatchTab = "replay" | "players";

const TABS: { id: MatchTab; label: string }[] = [
  { id: "replay", label: "Replay" },
  { id: "players", label: "Stats" },
];

const norm = (s?: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The scoreboard's own spelling of a team name, matched loosely ("Cloud9" ~ "Cloud 9"). */
function boardTeam(names: string[], want?: string): string | undefined {
  return names.find((n) => norm(n) === norm(want)) ?? names.find((n) => norm(n).includes(norm(want)) && !!want);
}

type RoundLike = { winning_team_id?: string | null; round_winner_name?: string | null };

function roundWins(rounds: RoundLike[], name?: string): number {
  if (!name) return 0;
  return rounds.filter((r) => r.winning_team_id === name || r.round_winner_name === name).length;
}

export default function CoachDashboardPage() {
  const {
    selectedSeriesId,
    currentGameIndex,
    selectedPlayerId,
    currentRound,
    setGameIndex,
    setCurrentRound,
    setSelectedPlayerId,
  } = useCoachStore();

  const [tab, setTab] = useState<MatchTab>("replay");
  const { data, isReportLoading, error, gridReplay, replayStatus, reloadReport } =
    useCoachMatchData(selectedSeriesId, currentGameIndex);

  const activeGame = data?.games?.[currentGameIndex] || data?.games?.[0];
  const activeRounds = activeGame?.rounds || [];

  const t1 = data?.team1_name;
  const t2 = data?.team2_name;
  const games = data?.games ?? [];
  const mapScores = games.map((g) => [roundWins(g.rounds ?? [], t1), roundWins(g.rounds ?? [], t2)] as const);
  // Scoreboard attached to the replay (vlr.gg, or GRID when vlr.gg is unreachable); else the report's vlr.gg stats.
  const board = replayStatus === "matched" ? gridReplay?.scoreboard ?? null : null;
  const boardNames = board ? Object.keys(board.score) : [];
  const b1 = boardTeam(boardNames, t1);
  const b2 = boardTeam(boardNames, t2);
  const [m1, m2] =
    board && b1 && b2
      ? [board.score[b1], board.score[b2]]
      : mapScores[currentGameIndex] ?? [roundWins(activeRounds, t1), roundWins(activeRounds, t2)];
  const statsTeams = board && b1 && b2 ? [b1, b2] : [t1 ?? "", t2 ?? ""];
  // Real series result (maps won) from vlr.gg when this map belongs to a real match; otherwise the
  // header falls back to the match list's score.
  const seriesNames = board?.series ? Object.keys(board.series) : [];
  const s1 = boardTeam(seriesNames, t1);
  const s2 = boardTeam(seriesNames, t2);
  const seriesScore =
    board?.series && s1 && s2 && t1 && t2
      ? { team1: t1, team2: t2, team1Maps: board.series[s1], team2Maps: board.series[s2] }
      : undefined;
  const stats = board ? board.player_stats : data?.player_stats;

  const subHeader = data ? (
    <div className="flex flex-col gap-1">
    <div className="flex flex-wrap items-center gap-3">
      <nav aria-label="Maps" className="flex items-center gap-1 overflow-x-auto">
        {games.map((g, idx) => {
          const active = idx === currentGameIndex;
          return (
            <button
              key={`${g.map_name}-${idx}`}
              type="button"
              onClick={() => {
                setGameIndex(idx);
                setCurrentRound(1);
              }}
              aria-current={active ? "true" : undefined}
              className={`px-3 py-1 rounded-md text-sm font-semibold transition-colors ${
                active
                  ? "bg-white text-[#006296] shadow-sm ring-1 ring-sky-300"
                  : "text-slate-600 hover:bg-sky-100/80"
              }`}
            >
              Map {idx + 1}: {getMapDisplayName(g.map_name)}
            </button>
          );
        })}
      </nav>

      <div
        data-testid="map-score"
        aria-label={`Map score ${t1} ${m1}, ${t2} ${m2}`}
        className="flex items-center gap-2 rounded-md bg-white px-2.5 py-1 text-sm font-bold ring-1 ring-sky-200"
      >
        <span className="max-w-[110px] truncate text-[#fa4454]">{t1}</span>
        <span className="tabular-nums font-black text-slate-900">
          {m1} : {m2}
        </span>
        <span className="max-w-[110px] truncate text-[#0d9488]">{t2}</span>
      </div>
    </div>

    <div role="tablist" aria-label="Match views" className="flex items-end gap-5 -mb-1.5">
      {TABS.map((tb) => (
        <button
          key={tb.id}
          role="tab"
          type="button"
          aria-selected={tab === tb.id}
          onClick={() => setTab(tb.id)}
          className={`relative pb-1.5 pt-0.5 text-sm font-bold tracking-wide transition-colors ${
            tab === tb.id ? "text-[#006296]" : "text-slate-500 hover:text-slate-800"
          }`}
        >
          {tb.label}
          <span
            aria-hidden
            className={`absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-[#00aeef] transition-transform duration-200 ${
              tab === tb.id ? "scale-x-100" : "scale-x-0"
            }`}
          />
        </button>
      ))}
    </div>
    </div>
  ) : undefined;


  return (
    <AppShell seriesScore={seriesScore} subHeader={subHeader}>
      {isReportLoading && !data ? (
        <div
          data-testid="dashboard-loading"
          className="flex-1 flex items-center justify-center text-sm text-slate-600"
        >
          Loading match...
        </div>
      ) : error && !data ? (
        <div
          data-testid="dashboard-error"
          className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center"
        >
          <p className="text-red-700 font-semibold text-sm">{error}</p>
          <p className="text-slate-500 text-xs">
            Ensure the C9 Oracle backend is running on port 8000.
          </p>
          <button
            type="button"
            onClick={reloadReport}
            className="px-4 py-2 bg-[#008cd4] text-white rounded-lg text-xs font-bold"
          >
            Retry
          </button>
        </div>
      ) : data ? (
        <div className="flex-1 min-h-0 flex flex-col gap-3 p-3">
          {tab === "replay" && (
            <div
              data-testid="vlr-replay-container"
              className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 overflow-hidden overflow-x-hidden"
            >
              {replayStatus === "matched" && gridReplay ? (
                <VlrReplayViewer
                  rep={gridReplay}
                  externalRound={currentRound}
                  onRoundChange={setCurrentRound}
                  selectedPlayerId={selectedPlayerId}
                  onSelectPlayer={setSelectedPlayerId}
                  metaBanner={
                    [
                      gridReplay.teams_label,
                      gridReplay.event,
                      gridReplay.source?.provider === "grid"
                        ? `2D replay: real ${gridReplay.matched_by ?? "GRID"} telemetry`
                        : gridReplay.source?.provider === "vlr"
                          ? "2D replay: vlr.gg"
                          : undefined,
                    ]
                      .filter(Boolean)
                      .join(" · ") || undefined
                  }
                />
              ) : replayStatus === "loading" ? (
                <div
                  data-testid="vlr-replay-loading"
                  className="flex-1 min-h-0 flex items-center justify-center rounded-xl border border-slate-800 bg-slate-950 text-sm text-slate-300"
                >
                  Loading 2D replay telemetry...
                </div>
              ) : (
                <div
                  data-testid="vlr-replay-empty"
                  className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-950 p-6 text-center text-slate-300"
                >
                  <p className="text-sm font-semibold text-slate-100">
                    No 2D replay telemetry available for this map.
                  </p>
                </div>
              )}
            </div>
          )}

          {tab === "players" && (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <p data-testid="stats-source" className="mb-2 text-xs text-slate-500">
                {board?.provider === "vlr" ? (
                  <>
                    Real stats for this map from{" "}
                    <a href={board.url} target="_blank" rel="noreferrer" className="font-semibold text-[#008cd4] hover:underline">
                      vlr.gg
                    </a>
                    .
                  </>
                ) : board?.provider === "grid" ? (
                  "Computed from GRID telemetry for this map. ADR and ACS count health damage only, so they run a little low."
                ) : (
                  "Stats for this map from vlr.gg."
                )}
              </p>
              <MatchScoreboard
                teams={statsTeams}
                stats={stats}
                selectedPlayerId={selectedPlayerId}
                onSelectPlayer={setSelectedPlayerId}
              />
            </div>
          )}

        </div>
      ) : null}
    </AppShell>
  );
}
