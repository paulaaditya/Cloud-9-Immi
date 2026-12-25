"use client";

import React, { useEffect, useMemo, useState } from "react";
import { useCoachStore } from "../store/coachStore";
import { FeaturedSeries } from "../types/api";
import { EnsureMatchCatalog, useMatchCatalog } from "./MatchCatalogProvider";
import { SiteHeader } from "./SiteHeader";

const PAGE = 120;

const eventName = (m: FeaturedSeries) =>
  typeof m.event === "object" ? m.event.name : m.event_name || m.event || "";

function distinct<T>(values: (T | undefined | null)[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const v of values) {
    if (v === undefined || v === null || (v as unknown) === "" || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function MatchesExplorerInner() {
  const { series, seriesLoading, seriesError, selectMatch } = useMatchCatalog();
  const selectedSeriesId = useCoachStore((s) => s.selectedSeriesId);

  const [query, setQuery] = useState("");
  const [year, setYear] = useState<string>("all");
  const [region, setRegion] = useState<string>("all");
  const [event, setEvent] = useState<string>("all");
  const [team, setTeam] = useState<string>("all");
  const [c9Only, setC9Only] = useState(false);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    setShown(PAGE);
  }, [query, year, region, event, team, c9Only]);

  const years = useMemo(() => distinct(series.map((m) => (m.year ? String(m.year) : undefined))), [series]);
  const regions = useMemo(() => distinct(series.map((m) => m.region)).sort(), [series]);
  const events = useMemo(
    () =>
      distinct(
        series
          .filter((m) => (year === "all" || String(m.year) === year) && (region === "all" || m.region === region))
          .map((m) => eventName(m))
      ),
    [series, year, region]
  );
  const teams = useMemo(
    () => distinct(series.flatMap((m) => [m.team1_name, m.team2_name])).sort((a, b) => a.localeCompare(b)),
    [series]
  );

  const filtered = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return series.filter((m) => {
      if (year !== "all" && String(m.year) !== year) return false;
      if (region !== "all" && m.region !== region) return false;
      if (event !== "all" && eventName(m) !== event) return false;
      if (team !== "all" && m.team1_name !== team && m.team2_name !== team) return false;
      if (c9Only && !(m.is_cloud9 || m.is_c9_match)) return false;
      if (words.length) {
        const hay = `${m.teams} ${eventName(m)} ${m.stage ?? ""} ${m.region ?? ""} ${m.round ?? ""} ${m.date ?? ""}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }, [series, query, year, region, event, team, c9Only]);

  const hasFilters = query !== "" || year !== "all" || region !== "all" || event !== "all" || team !== "all" || c9Only;
  const clearFilters = () => {
    setQuery("");
    setYear("all");
    setRegion("all");
    setEvent("all");
    setTeam("all");
    setC9Only(false);
  };

  const selectCls =
    "px-3 py-2 rounded-xl border border-sky-200 bg-white/90 text-slate-900 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-[#008cd4] cursor-pointer min-w-0";

  return (
    <div className="min-h-[calc(100vh-3.5rem)] flex flex-col c9-bg-ethereal text-slate-900">
      <SiteHeader />

      <main className="page-enter flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
        <header className="glass-panel rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
            Matches
          </h1>
          <div className="flex items-center gap-3 shrink-0">
            <div
              data-testid="match-count"
              className="rounded-xl bg-white/90 border border-sky-200 px-3.5 py-2 text-right"
            >
              <div className="text-lg font-black tabular-nums text-[#006296]">
                {filtered.length}
              </div>
              <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                of {series.length}
              </div>
            </div>
          </div>
        </header>

        <section className="glass-panel rounded-2xl p-4 space-y-3" aria-label="Match filters">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <input
              type="search"
              aria-label="Search matches"
              placeholder="Search teams, events, rounds..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="flex-1 min-w-0 px-3.5 py-2 text-sm rounded-xl border border-sky-200 bg-white/90 text-slate-900 placeholder:text-slate-400 transition-shadow focus:outline-none focus:ring-2 focus:ring-[#008cd4]"
            />
            <button
              type="button"
              aria-pressed={c9Only}
              onClick={() => setC9Only((v) => !v)}
              className={`shrink-0 px-3.5 py-2 rounded-xl border text-xs font-bold transition-all duration-200 ${
                c9Only
                  ? "bg-[#008cd4] border-[#006296] text-white shadow-sm"
                  : "bg-white/90 border-sky-200 text-[#006296] hover:bg-sky-50 hover:border-sky-300"
              }`}
            >
              Cloud9 only
            </button>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="shrink-0 px-3 py-2 text-xs font-bold text-[#006296] bg-white/90 hover:bg-sky-50 border border-sky-200 rounded-xl transition-colors"
              >
                Clear filters
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            <select aria-label="Season" value={year} onChange={(e) => { setYear(e.target.value); setEvent("all"); }} className={selectCls}>
              <option value="all">All seasons</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <select aria-label="Region" value={region} onChange={(e) => { setRegion(e.target.value); setEvent("all"); }} className={selectCls}>
              <option value="all">All regions</option>
              {regions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <select aria-label="Event" value={event} onChange={(e) => setEvent(e.target.value)} className={selectCls}>
              <option value="all">All events</option>
              {events.map((ev) => (
                <option key={ev} value={ev}>
                  {ev}
                </option>
              ))}
            </select>
            <select aria-label="Team" value={team} onChange={(e) => setTeam(e.target.value)} className={selectCls}>
              <option value="all">All teams</option>
              {teams.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        </section>

        <section aria-label="VCT matches" className="space-y-2.5">
          {seriesLoading && series.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-600">
              Loading matches...
            </div>
          ) : seriesError && series.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center text-sm text-rose-700">
              {seriesError}
            </div>
          ) : filtered.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-600">
              No matches match the selected filters.
            </div>
          ) : (
            <>
              <ul className="space-y-2">
                {filtered.slice(0, shown).map((m) => {
                  const selected = m.series_id === selectedSeriesId;
                  const isC9 = Boolean(m.is_cloud9 || m.is_c9_match);
                  const t1 = m.team1_name ?? m.team1 ?? "";
                  const t2 = m.team2_name ?? m.team2 ?? "";
                  const w = m.winner;
                  return (
                    <li key={m.series_id}>
                      <button
                        type="button"
                        onClick={() => selectMatch(m.series_id)}
                        aria-current={selected ? "true" : undefined}
                        className={`glass-card w-full rounded-xl px-4 py-3 text-left grid grid-cols-1 sm:grid-cols-[96px_1fr_auto] items-center gap-2 sm:gap-4 transition-transform duration-200 hover:-translate-y-0.5 ${
                          selected
                            ? "border-[#008cd4] ring-1 ring-sky-300 bg-sky-50/90"
                            : isC9
                              ? "border-sky-400/70"
                              : ""
                        }`}
                      >
                        <span className="text-xs font-semibold tabular-nums text-slate-500">
                          {m.date ?? ""}
                        </span>
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm sm:text-base text-slate-900">
                            <span className={w === t1 ? "font-black" : "font-semibold"}>
                              {t1 || m.teams}
                            </span>
                            <span className="tabular-nums font-black text-[#006296]">
                              {m.team1_score ?? "-"} : {m.team2_score ?? "-"}
                            </span>
                            <span className={w === t2 ? "font-black" : "font-semibold"}>
                              {t2}
                            </span>
                          </span>
                          <span className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                            <span className="truncate">
                              {[eventName(m), m.round].filter(Boolean).join(" \u00b7 ")}
                            </span>
                            {m.maps && m.maps.length > 0 && (
                              <span className="inline-flex flex-wrap gap-1">
                                {m.maps.map((mp, idx) => (
                                  <span
                                    key={`${m.series_id}-map-${idx}`}
                                    className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0 text-[10px] font-semibold capitalize text-slate-600"
                                  >
                                    {mp}
                                  </span>
                                ))}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className="justify-self-start sm:justify-self-end rounded-full bg-sky-100 border border-sky-200 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-800">
                          {m.region === "International" ? m.stage || m.region : m.region || m.stage}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {filtered.length > shown && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    onClick={() => setShown((n) => n + PAGE)}
                    className="rounded-xl border border-sky-300 bg-white/90 px-4 py-2 text-xs font-bold text-[#006296] hover:bg-sky-50 transition-colors"
                  >
                    Show more ({filtered.length - shown} remaining)
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}

export function MatchesExplorer() {
  return (
    <EnsureMatchCatalog>
      <MatchesExplorerInner />
    </EnsureMatchCatalog>
  );
}
