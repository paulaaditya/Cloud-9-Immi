"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { fetchFeaturedSeries } from "../lib/api";
import { useCoachStore } from "../store/coachStore";
import { FeaturedSeries } from "../types/api";

export interface HeaderSeriesScore {
  team1: string;
  team2: string;
  team1Maps: number;
  team2Maps: number;
}

export interface MatchCatalogContextValue {
  series: FeaturedSeries[];
  seriesLoading: boolean;
  seriesError: string | null;
  selectMatch: (seriesId: string) => void;
  hasGlobalHeader: boolean;
  headerSeriesScore: HeaderSeriesScore | undefined;
  setHeaderSeriesScore: (score: HeaderSeriesScore | undefined) => void;
}

const MatchCatalogContext = createContext<MatchCatalogContextValue | null>(null);

export function MatchCatalogProvider({
  children,
  hasGlobalHeader = false,
}: {
  children: React.ReactNode;
  hasGlobalHeader?: boolean;
}) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const setMatchId = useCoachStore((s) => s.setMatchId);
  const setGameIndex = useCoachStore((s) => s.setGameIndex);

  const [series, setSeries] = useState<FeaturedSeries[]>([]);
  const [seriesLoading, setSeriesLoading] = useState(true);
  const [seriesError, setSeriesError] = useState<string | null>(null);
  const [headerSeriesScore, setHeaderSeriesScore] = useState<HeaderSeriesScore | undefined>(undefined);

  useEffect(() => {
    let mounted = true;
    fetchFeaturedSeries()
      .then((list) => {
        if (!mounted) return;
        const normalized = Array.isArray(list) ? list : [];
        setSeries(normalized);
        setSeriesLoading(false);
        const picked = useCoachStore.getState().selectedSeriesId;
        if (!picked && normalized.length > 0) {
          const first = normalized.find((m) => m.is_cloud9 || m.is_c9_match) ?? normalized[0];
          setMatchId(first.series_id);
        }
      })
      .catch((err: unknown) => {
        if (!mounted) return;
        setSeriesLoading(false);
        setSeriesError(err instanceof Error ? err.message : "Could not load matches from GRID");
      });
    return () => {
      mounted = false;
    };
  }, [setMatchId]);

  const selectMatch = useCallback(
    (id: string) => {
      setMatchId(id);
      setGameIndex(0);
      if (pathname !== "/coach") {
        router.push("/coach");
      }
    },
    [pathname, router, setGameIndex, setMatchId]
  );

  const value = useMemo<MatchCatalogContextValue>(
    () => ({
      series,
      seriesLoading,
      seriesError,
      selectMatch,
      hasGlobalHeader,
      headerSeriesScore,
      setHeaderSeriesScore,
    }),
    [series, seriesLoading, seriesError, selectMatch, hasGlobalHeader, headerSeriesScore]
  );

  return (
    <MatchCatalogContext.Provider value={value}>
      {children}
    </MatchCatalogContext.Provider>
  );
}

export function EnsureMatchCatalog({ children }: { children: React.ReactNode }) {
  const existing = useContext(MatchCatalogContext);
  if (existing !== null) {
    return <>{children}</>;
  }
  return <MatchCatalogProvider>{children}</MatchCatalogProvider>;
}

export function useMatchCatalog(): MatchCatalogContextValue {
  const ctx = useContext(MatchCatalogContext);
  if (ctx === null) {
    throw new Error("useMatchCatalog must be used within a MatchCatalogProvider");
  }
  return ctx;
}
