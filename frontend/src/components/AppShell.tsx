"use client";

import React, { createContext, useContext, useEffect } from "react";
import { usePathname } from "next/navigation";
import { AiSidebar } from "../components/AiSidebar";
import { EnsureMatchCatalog, useMatchCatalog } from "../components/MatchCatalogProvider";
import { SiteHeader, type SeriesScore } from "../components/SiteHeader";

export type { SeriesScore };

const PersistentShellContext = createContext(false);

export function useHasPersistentShell(): boolean {
  return useContext(PersistentShellContext);
}

interface AppShellProps {
  children: React.ReactNode;
  /** Real series score in maps won; when absent the match list's score is shown. */
  seriesScore?: SeriesScore;
  /** Second header row (map selector, map score, view toggle). */
  subHeader?: React.ReactNode;
  /** Mark this AppShell as a persistent Next.js layout wrapper so inner views reuse it. */
  persistent?: boolean;
}

function AppShellInner({ children, seriesScore, subHeader, persistent = false }: AppShellProps) {
  const pathname = usePathname() ?? "";
  const isStats = pathname.startsWith("/stats");
  const { hasGlobalHeader, setHeaderSeriesScore } = useMatchCatalog();

  useEffect(() => {
    if (!hasGlobalHeader) return;
    setHeaderSeriesScore(seriesScore);
    return () => setHeaderSeriesScore(undefined);
  }, [hasGlobalHeader, seriesScore, setHeaderSeriesScore]);

  const shellContent = (
    <div
      className={`${
        hasGlobalHeader ? "h-[calc(100vh-3.5rem)]" : "h-screen"
      } w-full flex flex-col overflow-hidden bg-gradient-to-br from-sky-300/80 via-sky-200 to-blue-300/80 text-slate-900`}
    >
      <SiteHeader showMatchControls={!isStats} seriesScore={seriesScore} />

      {subHeader && (
        <div className="flex-shrink-0 border-b border-sky-400/60 bg-gradient-to-r from-sky-300/70 via-sky-200 to-sky-300/70 px-4 pt-1.5 pb-1.5">
          {subHeader}
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">{children}</main>
        <AiSidebar />
      </div>
    </div>
  );

  if (persistent) {
    return (
      <PersistentShellContext.Provider value={true}>
        {shellContent}
      </PersistentShellContext.Provider>
    );
  }
  return shellContent;
}

export function AppShell(props: AppShellProps) {
  return (
    <EnsureMatchCatalog>
      <AppShellInner {...props} />
    </EnsureMatchCatalog>
  );
}
