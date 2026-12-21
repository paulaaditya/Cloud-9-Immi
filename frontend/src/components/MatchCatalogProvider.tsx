"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { fetchFeaturedSeries } from "../lib/api";
import { useCoachStore } from "../store/coachStore";
import { FeaturedSeries } from "../types/api";
import { GameSelectionTool } from "./GameSelectionTool";

export interface MatchCatalogContextValue {
  series: FeaturedSeries[];
  seriesLoading: boolean;
  seriesError: string | null;
  isPickerOpen: boolean;
  openPicker: () => void;
  closePicker: () => void;
  selectMatch: (seriesId: string) => void;
}

const MatchCatalogContext = createContext<MatchCatalogContextValue | null>(null);

export function MatchCatalogProvider({ children }: { children: React.ReactNode }) {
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
        setSeriesError(err instanceof Error ? err.message : "Could not load matches from vlr.gg");
      });
    return () => {
      mounted = false;
    };
  }, [setMatchId]);

  const openPicker = useCallback(() => setIsPickerOpen(true), []);
  const closePicker = useCallback(() => setIsPickerOpen(false), []);

  const selectMatch = useCallback(
    (id: string) => {
      setMatchId(id);
      setGameIndex(0);
      setIsPickerOpen(false);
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
      isPickerOpen,
      openPicker,
      closePicker,
      selectMatch,
    }),
    [series, seriesLoading, seriesError, isPickerOpen, openPicker, closePicker, selectMatch]
  );

  return (
    <MatchCatalogContext.Provider value={value}>
      {children}
      <GameSelectionTool
        isOpen={isPickerOpen}
        onClose={closePicker}
        matches={series}
        isLoading={seriesLoading}
        error={seriesError}
        selectedSeriesId={selectedSeriesId}
        onSelectMatch={selectMatch}
      />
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
