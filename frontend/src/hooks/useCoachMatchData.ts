"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchCoachingReport, fetchVlrReplay } from "../lib/api";
import { useCoachStore } from "../store/coachStore";
import { CoachingReportResponse } from "../types/api";
import type { MatchReplayResponse } from "../types/replay";

export type ReplayStatus = "loading" | "matched" | "unmatched";

export interface CoachMatchDataState {
  data: CoachingReportResponse | null;
  isReportLoading: boolean;
  error: string | null;
  gridReplay: MatchReplayResponse | null;
  replayStatus: ReplayStatus;
  reloadReport: () => void;
}

interface ReplayState {
  key: string;
  replay: MatchReplayResponse | null;
  status: ReplayStatus;
}

/**
 * Coordinates coaching report and GRID 2D replay fetching for the active series
 * and map, guaranteeing replayStatus transitions cleanly without stale UI flashes.
 */
export function useCoachMatchData(
  seriesId: string,
  gameIndex: number
): CoachMatchDataState {
  const setTotalRounds = useCoachStore((s) => s.setTotalRounds);
  const requestKey = `${seriesId}:${gameIndex}`;

  const [data, setData] = useState<CoachingReportResponse | null>(null);
  const [isReportLoading, setIsReportLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [replayState, setReplayState] = useState<ReplayState>({
    key: requestKey,
    replay: null,
    status: "loading",
  });

  const loadReport = useCallback(
    async (signal?: AbortSignal) => {
      setIsReportLoading(true);
      setError(null);
      if (!seriesId) return; // no match chosen yet (the match list is still loading)

      try {
        const report = await fetchCoachingReport(seriesId, gameIndex + 1, signal);
        if (signal?.aborted) return;

        setData(report);
        const activeMap = report.games?.[gameIndex] || report.games?.[0];
        if (activeMap?.rounds?.length) {
          setTotalRounds(activeMap.rounds.length);
        }
        setIsReportLoading(false);
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") return;
        setError(err instanceof Error ? err.message : "Failed to load match data");
        setIsReportLoading(false);
      }
    },
    [seriesId, gameIndex, setTotalRounds]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadReport(controller.signal);
    return () => controller.abort();
  }, [loadReport, reloadNonce]);

  useEffect(() => {
    const controller = new AbortController();
    if (!seriesId) {
      setReplayState({ key: requestKey, replay: null, status: "loading" });
      return () => controller.abort();
    }

    setReplayState((prev) =>
      prev.key === requestKey && prev.status === "matched" && reloadNonce === 0
        ? prev
        : { key: requestKey, replay: null, status: "loading" }
    );

    fetchVlrReplay(seriesId, gameIndex + 1, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res?.matched && Array.isArray(res.rounds) && res.rounds.length > 0) {
          setReplayState({ key: requestKey, replay: res, status: "matched" });
        } else {
          setReplayState({ key: requestKey, replay: null, status: "unmatched" });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setReplayState({ key: requestKey, replay: null, status: "unmatched" });
        }
      });

    return () => controller.abort();
  }, [seriesId, gameIndex, requestKey, reloadNonce]);

  const reloadReport = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const isCurrentKey = replayState.key === requestKey;

  return {
    data,
    isReportLoading,
    error,
    gridReplay: isCurrentKey ? replayState.replay : null,
    replayStatus: isCurrentKey ? replayState.status : "loading",
    reloadReport,
  };
}
