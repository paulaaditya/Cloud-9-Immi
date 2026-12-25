"use client";

import React, { useCallback, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useCoachStore } from "../store/coachStore";
import { Cloud9Logo } from "./Cloud9Logo";
import { EnsureMatchCatalog, useMatchCatalog } from "./MatchCatalogProvider";
import { GlassTabs, type GlassTabOption } from "./liquid-glass/glass-tabs";

export interface SeriesScore {
  team1: string;
  team2: string;
  /** Maps won by each team so far. */
  team1Maps: number;
  team2Maps: number;
}

export interface SiteHeaderProps {
  showMatchControls?: boolean;
  seriesScore?: SeriesScore;
  isGlobal?: boolean;
}

type NavTab = "home" | "matches" | "events" | "stats";

const NAV_OPTIONS: readonly GlassTabOption<NavTab>[] = [
  { value: "home", label: "Home", "aria-label": "Home" },
  { value: "matches", label: "Matches", "aria-label": "Matches" },
  { value: "events", label: "Events", "aria-label": "Events" },
  { value: "stats", label: "Stats", "aria-label": "Stats" },
];

const LABEL_TO_TAB: Record<string, NavTab> = {
  Home: "home",
  Matches: "matches",
  Events: "events",
  Stats: "stats",
};

function SiteHeaderInner({ showMatchControls = false, seriesScore, isGlobal = false }: SiteHeaderProps) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const selectedSeriesId = useCoachStore((s) => s.selectedSeriesId);
  const { series, hasGlobalHeader, headerSeriesScore } = useMatchCatalog();
  const lastChangedTabRef = useRef<NavTab | null>(null);

  const effectiveShowMatchControls = isGlobal ? pathname.startsWith("/coach") : showMatchControls;
  const effectiveSeriesScore = isGlobal ? headerSeriesScore : seriesScore;

  const activeTab: NavTab = pathname.startsWith("/events")
    ? "events"
    : pathname.startsWith("/stats")
      ? "stats"
      : pathname.startsWith("/matches") || pathname.startsWith("/coach")
        ? "matches"
        : "home";

  const scrollHomeOrRoute = useCallback(() => {
    if (pathname === "/") {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const behavior: ScrollBehavior = reduced ? "auto" : "smooth";
      window.scrollTo({ top: 0, behavior });
      document.documentElement?.scrollTo?.({ top: 0, behavior });
      document.body?.scrollTo?.({ top: 0, behavior });
    } else {
      router.push("/");
    }
  }, [pathname, router]);

  const handleTabAction = useCallback(
    (tab: NavTab) => {
      if (tab === "home") {
        scrollHomeOrRoute();
      } else if (tab === "matches") {
        router.push("/matches");
      } else if (tab === "events") {
        router.push("/events");
      } else if (tab === "stats") {
        router.push("/stats");
      }
    },
    [router, scrollHomeOrRoute]
  );

  const handleValueChange = useCallback(
    (next: NavTab) => {
      lastChangedTabRef.current = next;
      queueMicrotask(() => {
        if (lastChangedTabRef.current === next) {
          lastChangedTabRef.current = null;
        }
      });
      handleTabAction(next);
    },
    [handleTabAction]
  );

  const handleNavClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      const target = event.target as HTMLElement | null;
      const radio = target?.closest('[role="radio"]');
      if (!radio) return;
      const key = (radio.getAttribute("aria-label") ?? radio.textContent ?? "").trim();
      const tab = LABEL_TO_TAB[key];
      if (!tab) return;
      if (lastChangedTabRef.current === tab) return;
      if (tab === activeTab) {
        handleTabAction(tab);
      }
    },
    [activeTab, handleTabAction]
  );

  const current = series.find((s) => s.series_id === selectedSeriesId);
  const catalogMaps = /^\s*(\d+)\s*[-:\u2013]\s*(\d+)\s*$/.exec(current?.score ?? "");
  const t1Name = current?.team1_name ?? current?.team1 ?? effectiveSeriesScore?.team1;
  const t2Name = current?.team2_name ?? current?.team2 ?? effectiveSeriesScore?.team2;
  const shownScore: SeriesScore | undefined =
    effectiveSeriesScore ??
    (catalogMaps && t1Name && t2Name
      ? {
          team1: t1Name,
          team2: t2Name,
          team1Maps: Number(catalogMaps[1]),
          team2Maps: Number(catalogMaps[2]),
        }
      : undefined);

  if (hasGlobalHeader && !isGlobal) {
    return null;
  }

  return (
    <header className="header-composited sticky top-0 z-40 flex-shrink-0 border-b border-sky-300/70 bg-white/75 backdrop-blur-xl px-2 sm:px-4 h-14 flex items-center gap-2 sm:gap-4 shadow-[0_8px_28px_rgba(0,140,212,0.10)]">
      <span
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-[#00aeef] to-transparent opacity-90"
      />

      <button
        type="button"
        onClick={scrollHomeOrRoute}
        aria-label="Cloud9 Oracle home"
        className="flex items-center gap-2 shrink-0 rounded-md transition-opacity duration-200 hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008cd4]"
      >
        <Cloud9Logo size={30} glow={false} showWatermark={false} />
        <span className="hidden sm:inline text-sm font-black tracking-tight text-slate-900">
          CLOUD9 <span className="text-[#008cd4]">ORACLE</span>
        </span>
      </button>

      <nav aria-label="Primary navigation" onClickCapture={handleNavClick} className="min-w-0 overflow-visible">
        <GlassTabs<NavTab>
          aria-label="Site navigation"
          size="sm"
          options={NAV_OPTIONS}
          value={activeTab}
          onValueChange={handleValueChange}
          highlightClassName="bg-[#008cd4] text-white shadow-sm"
          className="[&&]:bg-sky-100/80 border border-sky-200/80 dark:[&&]:bg-sky-100/80 dark:border-sky-200/80 [&_[role=radio]]:px-2.5 sm:[&_[role=radio]]:px-3.5 [&:not([data-glass-traveling])_[role=radio][aria-checked=true]]:text-white [&[data-glass-traveling]_[role=radio][aria-checked=true]]:text-slate-600 dark:[&[data-glass-traveling]_[role=radio][aria-checked=true]]:text-slate-600 [&_[role=radio][aria-checked=false]]:text-slate-700 dark:[&_[role=radio][aria-checked=false]]:text-slate-700 [&_[role=radio][aria-checked=false]:hover]:text-[#006296] dark:[&_[role=radio][aria-checked=false]:hover]:text-[#006296]"
        />
      </nav>

      {effectiveShowMatchControls && shownScore && (
        <div className="header-badge-enter ml-auto hidden md:flex items-center gap-2 min-w-0">
          <div
            data-testid="series-score"
            aria-label={`Series score ${shownScore.team1} ${shownScore.team1Maps}, ${shownScore.team2} ${shownScore.team2Maps}`}
            className="flex items-center gap-2 rounded-md border border-sky-300 bg-white/90 px-2.5 py-1 text-sm font-bold shadow-sm shadow-sky-300/50 shrink-0"
          >
            <span className="max-w-[120px] truncate text-slate-700">
              {shownScore.team1}
            </span>
            <span className="tabular-nums font-black text-[#006296]">
              {shownScore.team1Maps} {"\u2013"} {shownScore.team2Maps}
            </span>
            <span className="max-w-[120px] truncate text-slate-700">
              {shownScore.team2}
            </span>
          </div>
        </div>
      )}
    </header>
  );
}

export function SiteHeader(props: SiteHeaderProps) {
  return (
    <EnsureMatchCatalog>
      <SiteHeaderInner {...props} />
    </EnsureMatchCatalog>
  );
}
