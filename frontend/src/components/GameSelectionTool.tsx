"use client";

import React, { useEffect, useMemo, useState } from "react";
import { FeaturedSeries } from "../types/api";

export interface GameSelectionToolProps {
  isOpen: boolean;
  onClose: () => void;
  /** Every VCT match the backend found on vlr.gg (newest first). */
  matches: FeaturedSeries[];
  selectedSeriesId: string;
  onSelectMatch: (seriesId: string) => void;
  /** True while the match list is still loading. */
  isLoading?: boolean;
  /** Set when the list could not be loaded. */
  error?: string | null;
}

const PAGE = 120;

const eventName = (m: FeaturedSeries) =>
  typeof m.event === "object" ? m.event.name : m.event_name || m.event || "";

/** Distinct values in first-seen order (the list is newest first, so this is newest first too). */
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

export function GameSelectionTool({
  isOpen,
  onClose,
  matches,
  selectedSeriesId,
  onSelectMatch,
  isLoading = false,
  error = null,
}: GameSelectionToolProps) {
  const [query, setQuery] = useState("");
  const [year, setYear] = useState<string>("all");
  const [region, setRegion] = useState<string>("all");
  const [event, setEvent] = useState<string>("all");
  const [team, setTeam] = useState<string>("all");
  const [c9Only, setC9Only] = useState(false);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && isOpen) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  useEffect(() => setShown(PAGE), [query, year, region, event, team, c9Only]);

  const years = useMemo(() => distinct(matches.map((m) => (m.year ? String(m.year) : undefined))), [matches]);
  const regions = useMemo(() => distinct(matches.map((m) => m.region)).sort(), [matches]);
  const events = useMemo(
    () =>
      distinct(
        matches
          .filter((m) => (year === "all" || String(m.year) === year) && (region === "all" || m.region === region))
          .map((m) => eventName(m))
      ),
    [matches, year, region]
  );
  const teams = useMemo(
    () => distinct(matches.flatMap((m) => [m.team1_name, m.team2_name])).sort((a, b) => a.localeCompare(b)),
    [matches]
  );

  const filtered = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return matches.filter((m) => {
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
  }, [matches, query, year, region, event, team, c9Only]);

  const active = query !== "" || year !== "all" || region !== "all" || event !== "all" || team !== "all" || c9Only;
  const clear = () => {
    setQuery("");
    setYear("all");
    setRegion("all");
    setEvent("all");
    setTeam("all");
    setC9Only(false);
  };

  if (!isOpen) return null;

  const selectCls =
    "px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50/60 text-slate-900 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-[#008cd4] cursor-pointer min-w-0";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="game-selection-tool-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[85vh] flex flex-col bg-white/95 rounded-2xl border border-sky-300/60 shadow-[0_20px_50px_rgba(0,140,212,0.25)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-sky-200 bg-gradient-to-r from-sky-100/80 to-sky-50/40">
          <div>
            <h2 id="game-selection-tool-title" className="text-lg font-black tracking-tight text-slate-900">
              VCT Matches
            </h2>
            <p className="text-xs text-slate-500 font-medium">
              Every league and international match since LOCK//IN 2023, from vlr.gg
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span
              data-testid="match-count"
              className="text-xs font-semibold text-sky-800 bg-sky-100/80 px-2.5 py-1 rounded-full border border-sky-200"
            >
              {filtered.length} of {matches.length} matches
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close match selection tool"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-sky-100 transition-colors"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        <div className="p-4 border-b border-sky-200/80 bg-white space-y-3">
          <div className="flex items-center gap-3">
            <input
              type="search"
              aria-label="Search matches"
              placeholder="Search teams, events, rounds..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="flex-1 min-w-0 px-3.5 py-2 text-xs rounded-xl border border-sky-200 bg-sky-50/40 text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008cd4]"
            />
            <button
              type="button"
              aria-pressed={c9Only}
              onClick={() => setC9Only((v) => !v)}
              className={`px-3 py-2 rounded-xl text-xs font-bold transition-colors ${
                c9Only ? "bg-[#008cd4] text-white ring-2 ring-sky-300" : "bg-sky-100 text-[#0077b6] hover:bg-sky-200"
              }`}
            >
              Cloud9 only
            </button>
            {active && (
              <button
                type="button"
                onClick={clear}
                className="px-3 py-2 text-xs font-semibold text-[#008cd4] hover:text-white hover:bg-[#008cd4] border border-[#008cd4]/30 rounded-xl transition-colors"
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
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto bg-sky-50/30 p-3">
          {isLoading && matches.length === 0 ? (
            <p className="p-6 text-center text-sm text-slate-500">Loading matches from vlr.gg... the first load can take a minute.</p>
          ) : error && matches.length === 0 ? (
            <p className="p-6 text-center text-sm text-rose-700">{error}</p>
          ) : filtered.length === 0 ? (
            <p className="p-6 text-center text-sm text-slate-500">No matches fit these filters.</p>
          ) : (
            <ul className="space-y-1.5">
              {filtered.slice(0, shown).map((m) => {
                const selected = m.series_id === selectedSeriesId;
                const w = m.winner;
                return (
                  <li key={m.series_id}>
                    <button
                      type="button"
                      onClick={() => onSelectMatch(m.series_id)}
                      aria-current={selected ? "true" : undefined}
                      className={`w-full grid grid-cols-[84px_1fr_auto] items-center gap-3 rounded-xl border px-3 py-2 text-left transition-colors ${
                        selected
                          ? "border-[#008cd4] bg-sky-100/80 ring-1 ring-sky-300"
                          : "border-sky-100 bg-white hover:border-sky-300 hover:bg-sky-50"
                      }`}
                    >
                      <span className="text-[11px] font-semibold tabular-nums text-slate-500">{m.date ?? ""}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm text-slate-900">
                          <span className={w === m.team1_name ? "font-black" : "font-semibold"}>{m.team1_name}</span>
                          <span className="mx-1.5 tabular-nums font-black text-[#006296]">
                            {m.team1_score ?? "-"} : {m.team2_score ?? "-"}
                          </span>
                          <span className={w === m.team2_name ? "font-black" : "font-semibold"}>{m.team2_name}</span>
                        </span>
                        <span className="block truncate text-[11px] text-slate-500">
                          {eventName(m)}
                          {m.round ? ` · ${m.round}` : ""}
                        </span>
                      </span>
                      <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-800">
                        {m.region === "International" ? m.stage : m.region}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {filtered.length > shown && (
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE)}
              className="mt-3 w-full rounded-xl border border-sky-200 bg-white py-2 text-xs font-bold text-[#006296] hover:bg-sky-50"
            >
              Show more ({filtered.length - shown} left)
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
