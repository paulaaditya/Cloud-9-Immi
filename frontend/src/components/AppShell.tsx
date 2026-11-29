"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCoachStore } from "../store/coachStore";
import { fetchFeaturedSeries } from "../lib/api";
import { Cloud9Logo } from "../components/Cloud9Logo";
import { GameSelectionTool } from "../components/GameSelectionTool";
import { AiSidebar } from "../components/AiSidebar";
import { FeaturedSeries } from "../types/api";

export interface SeriesScore {
  team1: string;
  team2: string;
  /** Maps won by each team so far. */
  team1Maps: number;
  team2Maps: number;
}

interface AppShellProps {
  children: React.ReactNode;
  /** Real series score in maps won; when absent the match list's score is shown. */
  seriesScore?: SeriesScore;
  /** Second header row (map selector, map score, view toggle). */
  subHeader?: React.ReactNode;
}

export function AppShell({ children, seriesScore, subHeader }: AppShellProps) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const selectedSeriesId = useCoachStore((s) => s.selectedSeriesId);
  const setMatchId = useCoachStore((s) => s.setMatchId);
  const setGameIndex = useCoachStore((s) => s.setGameIndex);

  const [series, setSeries] = useState<FeaturedSeries[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(true);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [isPickerOpen, setIsPickerOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    fetchFeaturedSeries()
      .then((list) => {
        if (!mounted) return;
        setSeries(Array.isArray(list) ? list : []);
        setSeriesLoading(false);
        // Nothing chosen yet: open the newest Cloud9 match, else the newest match overall.
        const picked = useCoachStore.getState().selectedSeriesId;
        if (!picked && Array.isArray(list) && list.length > 0) {
          const first = list.find((m) => m.is_cloud9 || m.is_c9_match) ?? list[0];
          setMatchId(first.series_id);
        }
      })
      .catch((err: unknown) => {
        if (!mounted) return;
        setSeriesLoading(false);
        setSeriesError(err instanceof Error ? err.message : "Could not load matches from vlr.gg");
      });
    return () => {
      mounted = false;
    };
  }, [setMatchId]);

  const isStats = pathname.startsWith("/stats");
  const current = series.find((s) => s.series_id === selectedSeriesId);
  const currentTeams = current?.teams || (seriesLoading ? "Loading matches..." : "Select match");
  // Series score in maps comes from the match catalog ("2 - 1"); the coaching report only
  // carries rounds for the selected map, so it can't be summed client-side.
  const catalogMaps = /^\s*(\d+)\s*[-:–]\s*(\d+)\s*$/.exec(current?.score ?? "");
  const t1Name = current?.team1_name ?? current?.team1 ?? seriesScore?.team1;
  const t2Name = current?.team2_name ?? current?.team2 ?? seriesScore?.team2;
  // A real result passed in by the page (vlr.gg) wins over the match list's score.
  const shownScore: SeriesScore | undefined =
    seriesScore ??
    (catalogMaps && t1Name && t2Name
      ? { team1: t1Name, team2: t2Name, team1Maps: Number(catalogMaps[1]), team2Maps: Number(catalogMaps[2]) }
      : undefined);

  return (
    <div className="h-screen w-screen flex flex-col bg-gradient-to-br from-sky-300/80 via-sky-200 to-blue-300/80 text-slate-900">
      <header className="relative flex-shrink-0 bg-gradient-to-r from-sky-200 via-sky-300/80 to-blue-300/90 backdrop-blur border-b border-sky-400/70 px-4 h-14 flex items-center gap-4">
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-[#00aeef] to-transparent opacity-90"
        />
        <Link href="/coach" className="flex items-center gap-2" aria-label="Cloud9 Oracle home">
          <Cloud9Logo size={30} glow={false} showWatermark={false} />
          <span className="text-sm font-black tracking-tight">
            CLOUD9 <span className="text-[#008cd4]">ORACLE</span>
          </span>
        </Link>

        <button
          type="button"
          aria-label="Change Match"
          onClick={() => setIsPickerOpen(true)}
          className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-sky-300 bg-white/80 hover:border-[#008cd4] hover:bg-sky-100 text-sm font-semibold max-w-[260px] transition-colors"
        >
          <span className="truncate">{currentTeams}</span>
          <span aria-hidden className="text-sky-500">&#9662;</span>
        </button>

        {!isStats && shownScore && (
          <div
            data-testid="series-score"
            aria-label={`Series score ${shownScore.team1} ${shownScore.team1Maps}, ${shownScore.team2} ${shownScore.team2Maps}`}
            className="flex items-center gap-2 rounded-md border border-sky-300 bg-white/90 px-2.5 py-1 text-sm font-bold shadow-sm shadow-sky-300/50"
          >
            <span className="hidden md:inline max-w-[120px] truncate text-slate-700">{shownScore.team1}</span>
            <span className="tabular-nums font-black text-[#006296]">
              {shownScore.team1Maps} – {shownScore.team2Maps}
            </span>
            <span className="hidden md:inline max-w-[120px] truncate text-slate-700">{shownScore.team2}</span>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-sky-600">maps</span>
          </div>
        )}

        <Link
          href={isStats ? "/coach" : "/stats"}
          className="ml-auto inline-flex items-center gap-1.5 rounded-md bg-[#008cd4] px-3 py-1.5 text-sm font-semibold text-white shadow-sm shadow-sky-300/50 hover:bg-[#006296] transition-colors"
        >
          {isStats ? "Back to Match" : "General Stats"}
        </Link>
      </header>

      {subHeader && (
        <div className="flex-shrink-0 border-b border-sky-400/60 bg-gradient-to-r from-sky-300/70 via-sky-200 to-sky-300/70 px-4 pt-1.5 pb-1.5">{subHeader}</div>
      )}

      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">{children}</main>
        <AiSidebar />
      </div>

      <GameSelectionTool
        isOpen={isPickerOpen}
        onClose={() => setIsPickerOpen(false)}
        matches={series}
        isLoading={seriesLoading}
        error={seriesError}
        selectedSeriesId={selectedSeriesId}
        onSelectMatch={(id) => {
          setMatchId(id);
          setGameIndex(0);
          setIsPickerOpen(false);
          if (isStats) router.push("/coach");
        }}
      />
    </div>
  );
}
