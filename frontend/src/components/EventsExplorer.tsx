"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { fetchEvents } from "../lib/api";
import { FeaturedSeries, VctEvent } from "../types/api";
import { EnsureMatchCatalog, useMatchCatalog } from "./MatchCatalogProvider";
import { SiteHeader } from "./SiteHeader";

const REGIONS = ["All", "Americas", "EMEA", "Pacific", "China", "International"] as const;

function eventName(m: FeaturedSeries): string {
  return typeof m.event === "object" ? m.event.name : m.event_name || m.event || "";
}

function getMonogram(name: string): string {
  const cleaned = name
    .replace(/\bVCT\b/gi, "")
    .replace(/\b20\d{2}\b/g, "")
    .replace(/[:\-_]+/g, " ")
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  if (parts.length === 1 && parts[0].length >= 2) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase() || "VC";
}

function formatStatusLabel(status: string): string {
  if (!status) return "";
  return status.charAt(0).toUpperCase() + status.slice(1).toLowerCase();
}

function statusPillClasses(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === "ongoing" || normalized === "live") {
    return "bg-emerald-100 text-emerald-800 border-emerald-200";
  }
  if (normalized === "upcoming") {
    return "bg-amber-100 text-amber-800 border-amber-200";
  }
  return "bg-slate-100 text-slate-600 border-slate-200";
}

interface TournamentLogoProps {
  name: string;
  logoUrl?: string | null;
  sizeClass?: string;
}

function TournamentLogo({ name, logoUrl, sizeClass = "h-12 w-12" }: TournamentLogoProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [logoUrl]);

  return (
    <div
      className={`${sizeClass} shrink-0 rounded-xl bg-slate-900 border border-sky-400/40 shadow-sm flex items-center justify-center p-1.5 overflow-hidden`}
    >
      {logoUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logoUrl}
          alt={`${name} logo`}
          onError={() => setFailed(true)}
          className="h-full w-full object-contain"
        />
      ) : (
        <span
          role="img"
          aria-label={`${name} monogram`}
          className="text-sm font-black tracking-wider text-sky-300 select-none"
        >
          {getMonogram(name)}
        </span>
      )}
    </div>
  );
}

function EventsExplorerInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlEventId = searchParams?.get("event_id") ?? null;

  const { series, seriesLoading, seriesError, selectMatch } = useMatchCatalog();

  const [events, setEvents] = useState<VctEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [selectedEventId, setSelectedEventId] = useState<string | null>(urlEventId);

  const [seasonFilter, setSeasonFilter] = useState<string>("All");
  const [regionFilter, setRegionFilter] = useState<string>("All");
  const [tournamentQuery, setTournamentQuery] = useState("");

  const [c9Only, setC9Only] = useState(false);
  const [matchQuery, setMatchQuery] = useState("");

  useEffect(() => {
    setSelectedEventId(urlEventId);
    setC9Only(false);
    setMatchQuery("");
  }, [urlEventId]);

  useEffect(() => {
    let mounted = true;
    fetchEvents()
      .then((data) => {
        if (!mounted) return;
        setEvents(Array.isArray(data) ? data : []);
        setEventsLoading(false);
      })
      .catch((err: unknown) => {
        if (!mounted) return;
        setEventsLoading(false);
        setEventsError(err instanceof Error ? err.message : "Could not load tournaments from GRID");
      });
    return () => {
      mounted = false;
    };
  }, []);

  const handleOpenEvent = useCallback(
    (eventId: string) => {
      setSelectedEventId(eventId);
      setC9Only(false);
      setMatchQuery("");
      router.push(`/events?event_id=${encodeURIComponent(eventId)}`);
    },
    [router]
  );

  const handleBackToTournaments = useCallback(() => {
    setSelectedEventId(null);
    setC9Only(false);
    setMatchQuery("");
    router.push("/events");
  }, [router]);

  const seasons = useMemo(() => {
    const unique = new Set<number>();
    for (const ev of events) {
      if (typeof ev.year === "number" && !Number.isNaN(ev.year)) {
        unique.add(ev.year);
      }
    }
    return ["All", ...Array.from(unique).sort((a, b) => b - a).map(String)];
  }, [events]);

  const matchCountMap = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ev of events) {
      let count = 0;
      for (const m of series) {
        if (
          (Boolean(ev.event_id) && m.event_id === ev.event_id) ||
          (Boolean(ev.name) && eventName(m) === ev.name)
        ) {
          count += 1;
        }
      }
      counts.set(ev.event_id, count || ev.match_count || 0);
    }
    return counts;
  }, [events, series]);

  const filteredEvents = useMemo(() => {
    const words = tournamentQuery.toLowerCase().split(/\s+/).filter(Boolean);
    return events.filter((ev) => {
      if (seasonFilter !== "All" && String(ev.year) !== seasonFilter) return false;
      if (regionFilter !== "All" && ev.region !== regionFilter) return false;
      if (words.length > 0) {
        const hay = `${ev.name} ${ev.region} ${ev.stage} ${ev.dates ?? ""} ${ev.year}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }, [events, seasonFilter, regionFilter, tournamentQuery]);

  const selectedEvent = useMemo(
    () => (selectedEventId ? events.find((ev) => ev.event_id === selectedEventId) ?? null : null),
    [events, selectedEventId]
  );

  const eventMatches = useMemo(() => {
    if (!selectedEvent) return [];
    const words = matchQuery.toLowerCase().split(/\s+/).filter(Boolean);
    return series.filter((m) => {
      const belongs =
        (Boolean(selectedEvent.event_id) && m.event_id === selectedEvent.event_id) ||
        (Boolean(selectedEvent.name) && eventName(m) === selectedEvent.name);
      if (!belongs) return false;
      if (c9Only && !(m.is_cloud9 || m.is_c9_match)) return false;
      if (words.length > 0) {
        const hay = `${m.teams} ${m.team1_name ?? ""} ${m.team2_name ?? ""} ${m.round ?? ""} ${m.date ?? ""} ${m.region ?? ""} ${m.stage ?? ""}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }, [selectedEvent, series, c9Only, matchQuery]);

  const hasTournamentFilters =
    seasonFilter !== "All" || regionFilter !== "All" || tournamentQuery.trim() !== "";

  const clearTournamentFilters = () => {
    setSeasonFilter("All");
    setRegionFilter("All");
    setTournamentQuery("");
  };

  return (
    <div className="min-h-[calc(100vh-3.5rem)] flex flex-col c9-bg-ethereal text-slate-900">
      <SiteHeader />

      <main className="page-enter flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-5">
        {selectedEventId ? (
          eventsLoading && !selectedEvent ? (
            <div className="glass-panel rounded-2xl p-8 text-center text-sm text-slate-600">
              Loading tournament details...
            </div>
          ) : !selectedEvent ? (
            <div className="glass-panel rounded-2xl p-8 text-center space-y-4">
              <p className="text-sm font-semibold text-slate-700">
                {eventsError ?? "Tournament not found in the VCT catalog."}
              </p>
              <button
                type="button"
                onClick={handleBackToTournaments}
                className="inline-flex items-center gap-2 rounded-lg bg-[#008cd4] px-4 py-2 text-xs font-bold text-white hover:bg-[#006296] transition-colors"
              >
                Back to Tournaments
              </button>
            </div>
          ) : (
            <>
              <div className="glass-panel rounded-2xl p-5 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handleBackToTournaments}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-white/85 px-3 py-1.5 text-xs font-bold text-[#006296] hover:bg-sky-100 hover:border-[#008cd4] transition-colors"
                  >
                    <svg
                      aria-hidden="true"
                      className="h-3.5 w-3.5"
                      viewBox="0 0 16 16"
                      fill="currentColor"
                    >
                      <path
                        fillRule="evenodd"
                        d="M9.78 4.22a.75.75 0 0 1 0 1.06L7.06 8l2.72 2.72a.75.75 0 1 1-1.06 1.06L5.47 8.53a.75.75 0 0 1 0-1.06l3.25-3.25a.75.75 0 0 1 1.06 0Z"
                        clipRule="evenodd"
                      />
                    </svg>
                    Back to Tournaments
                  </button>

                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${statusPillClasses(selectedEvent.status)}`}
                  >
                    {formatStatusLabel(selectedEvent.status)}
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <TournamentLogo
                    name={selectedEvent.name}
                    logoUrl={selectedEvent.logo_url}
                    sizeClass="h-16 w-16"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900">
                      {selectedEvent.name}
                    </h1>
                    <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600">
                      <span className="rounded-full bg-sky-100 border border-sky-200 px-2.5 py-0.5 text-[#006296]">
                        {selectedEvent.region}
                      </span>
                      {selectedEvent.stage && (
                        <span className="rounded-full bg-white/90 border border-sky-200 px-2.5 py-0.5 text-slate-700">
                          {selectedEvent.stage}
                        </span>
                      )}
                      {selectedEvent.dates && <span>{selectedEvent.dates}</span>}
                      <span className="text-sky-700">
                        {matchCountMap.get(selectedEvent.event_id) ?? 0}{" "}
                        {(matchCountMap.get(selectedEvent.event_id) ?? 0) === 1 ? "match" : "matches"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="glass-panel rounded-2xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="relative flex-1 min-w-0">
                  <input
                    type="search"
                    aria-label="Search event matches"
                    value={matchQuery}
                    onChange={(e) => setMatchQuery(e.target.value)}
                    placeholder="Search teams, round, or date..."
                    className="w-full rounded-xl border border-sky-200 bg-white/90 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008cd4]"
                  />
                </div>
                <button
                  type="button"
                  aria-pressed={c9Only}
                  onClick={() => setC9Only((prev) => !prev)}
                  className={`shrink-0 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                    c9Only
                      ? "bg-[#008cd4] border-[#006296] text-white shadow-sm"
                      : "bg-white/90 border-sky-200 text-[#006296] hover:bg-sky-50 hover:border-sky-300"
                  }`}
                >
                  Cloud9 only
                </button>
              </div>

              <section aria-label="Tournament matches" className="space-y-2.5">
                {seriesLoading && series.length === 0 ? (
                  <div className="glass-panel rounded-2xl p-8 text-center text-sm text-slate-600">
                    Loading matches from GRID...
                  </div>
                ) : seriesError && series.length === 0 ? (
                  <div className="glass-panel rounded-2xl p-8 text-center text-sm text-rose-700">
                    {seriesError}
                  </div>
                ) : eventMatches.length === 0 ? (
                  <div className="glass-panel rounded-2xl p-8 text-center text-sm text-slate-600">
                    No matches fit the current filter for this tournament.
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {eventMatches.map((m) => {
                      const isC9 = Boolean(m.is_cloud9 || m.is_c9_match);
                      const t1 = m.team1_name ?? m.team1 ?? "";
                      const t2 = m.team2_name ?? m.team2 ?? "";
                      const w = m.winner;
                      return (
                        <li key={m.series_id}>
                          <button
                            type="button"
                            onClick={() => selectMatch(m.series_id)}
                            className={`glass-card w-full rounded-xl px-4 py-3 text-left grid grid-cols-1 sm:grid-cols-[96px_1fr_auto] items-center gap-2 sm:gap-4 ${
                              isC9 ? "border-sky-400/70" : ""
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
                                {isC9 && (
                                  <span className="rounded-full bg-[#008cd4]/15 border border-[#008cd4]/30 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#006296]">
                                    Cloud9
                                  </span>
                                )}
                              </span>
                              {(m.round || (m.maps && m.maps.length > 0)) && (
                                <span className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                                  {m.round && <span className="truncate">{m.round}</span>}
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
                              )}
                            </span>
                            <span className="justify-self-start sm:justify-self-end rounded-full bg-sky-100 border border-sky-200 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-800">
                              {m.region === "International" ? m.stage || m.region : m.region || m.stage}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          )
        ) : (
          <>
            <header className="glass-panel rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900">
                Events Explorer
              </h1>
              <div className="flex items-center gap-3 shrink-0">
                <div className="rounded-xl bg-white/90 border border-sky-200 px-3.5 py-2 text-right">
                  <div className="text-lg font-black tabular-nums text-[#006296]">
                    {events.length}
                  </div>
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                    Tournaments
                  </div>
                </div>
                <div className="rounded-xl bg-white/90 border border-sky-200 px-3.5 py-2 text-right">
                  <div className="text-lg font-black tabular-nums text-[#006296]">
                    {series.length}
                  </div>
                  <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                    Matches
                  </div>
                </div>
              </div>
            </header>

            <section className="glass-panel rounded-2xl p-4 space-y-3" aria-label="Tournament filters">
              <div className="flex flex-col md:flex-row gap-3 md:items-center">
                <div className="flex-1 min-w-0">
                  <input
                    type="search"
                    aria-label="Search tournaments"
                    value={tournamentQuery}
                    onChange={(e) => setTournamentQuery(e.target.value)}
                    placeholder="Search tournament name, region, or stage..."
                    className="w-full rounded-xl border border-sky-200 bg-white/90 px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#008cd4]"
                  />
                </div>
                {hasTournamentFilters && (
                  <button
                    type="button"
                    onClick={clearTournamentFilters}
                    className="shrink-0 rounded-xl border border-sky-200 bg-white/90 px-3 py-2 text-xs font-bold text-[#006296] hover:bg-sky-50 transition-colors"
                  >
                    Clear filters
                  </button>
                )}
              </div>

              <div className="flex flex-col gap-2.5">
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by season">
                  <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mr-1">
                    Season
                  </span>
                  {seasons.map((season) => {
                    const active = seasonFilter === season;
                    return (
                      <button
                        key={season}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setSeasonFilter(season)}
                        className={`rounded-full border px-3 py-1 text-xs font-bold transition-colors ${
                          active
                            ? "bg-[#008cd4] border-[#006296] text-white shadow-sm"
                            : "bg-white/85 border-sky-200 text-slate-700 hover:border-[#00aeef] hover:text-[#006296]"
                        }`}
                      >
                        {season}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by region">
                  <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mr-1">
                    Region
                  </span>
                  {REGIONS.map((region) => {
                    const active = regionFilter === region;
                    return (
                      <button
                        key={region}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setRegionFilter(region)}
                        className={`rounded-full border px-3 py-1 text-xs font-bold transition-colors ${
                          active
                            ? "bg-[#008cd4] border-[#006296] text-white shadow-sm"
                            : "bg-white/85 border-sky-200 text-slate-700 hover:border-[#00aeef] hover:text-[#006296]"
                        }`}
                      >
                        {region}
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>

            {eventsLoading && events.length === 0 ? (
              <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-600">
                Loading tournaments from GRID...
              </div>
            ) : eventsError && events.length === 0 ? (
              <div className="glass-panel rounded-2xl p-10 text-center text-sm text-rose-700">
                {eventsError}
              </div>
            ) : filteredEvents.length === 0 ? (
              <div className="glass-panel rounded-2xl p-10 text-center text-sm text-slate-600">
                No tournaments match the selected filters.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredEvents.map((ev) => {
                  const matchCount = matchCountMap.get(ev.event_id) ?? 0;
                  return (
                    <button
                      key={ev.event_id}
                      type="button"
                      onClick={() => handleOpenEvent(ev.event_id)}
                      className="glass-card rounded-2xl p-4 text-left flex flex-col gap-3.5 h-full"
                    >
                      <div className="flex items-start gap-3">
                        <TournamentLogo name={ev.name} logoUrl={ev.logo_url} />
                        <div className="min-w-0 flex-1 space-y-1">
                          <h2 className="text-sm font-black text-slate-900 leading-snug line-clamp-2">
                            {ev.name}
                          </h2>
                          {ev.dates && (
                            <p className="text-xs font-medium text-slate-500">{ev.dates}</p>
                          )}
                        </div>
                      </div>

                      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-sky-200/70">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-sky-100 border border-sky-200 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#006296]">
                            {ev.region}
                          </span>
                          {ev.stage && (
                            <span className="rounded-full bg-white/90 border border-sky-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                              {ev.stage}
                            </span>
                          )}
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusPillClasses(ev.status)}`}
                          >
                            {formatStatusLabel(ev.status)}
                          </span>
                        </div>
                        <span className="text-[11px] font-bold tabular-nums text-[#008cd4]">
                          {matchCount} {matchCount === 1 ? "match" : "matches"}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export function EventsExplorer() {
  return (
    <EnsureMatchCatalog>
      <EventsExplorerInner />
    </EnsureMatchCatalog>
  );
}
