"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AppShell, useHasPersistentShell } from "../components/AppShell";
import { fetchSeasonStats } from "../lib/api";
import { normalizeAgent, useAgentIcons } from "../lib/agentIcons";
import { getMapDisplayName } from "../lib/mapCoords";
import { SeasonAgentStat, SeasonMapStat, SeasonPlayerStat, SeasonStats } from "../types/api";

export type StatsKind = "overview" | "maps" | "players" | "agents";

const SUBNAV: { kind: StatsKind; href: string; label: string }[] = [
  { kind: "overview", href: "/stats", label: "Overview" },
  { kind: "maps", href: "/stats/maps", label: "Maps" },
  { kind: "players", href: "/stats/players", label: "Players" },
  { kind: "agents", href: "/stats/agents", label: "Agents" },
];

interface Column<T> {
  key: string;
  label: string;
  align?: "left" | "right";
  value: (row: T) => number | string | null;
  render?: (row: T) => React.ReactNode;
}

function SortableTable<T>({
  rows,
  columns,
  initialSort,
  rowKey,
  label,
}: {
  rows: T[];
  columns: Column<T>[];
  initialSort: string;
  rowKey: (row: T) => string;
  label: string;
}) {
  const [sortKey, setSortKey] = useState(initialSort);
  const [desc, setDesc] = useState(true);

  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sortKey);
    if (!col) return rows;
    return [...rows].sort((a, b) => {
      const av = col.value(a);
      const bv = col.value(b);
      if (av === bv) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      const cmp = av < bv ? -1 : 1;
      return desc ? -cmp : cmp;
    });
  }, [rows, columns, sortKey, desc]);

  return (
    <div className="bg-white border border-sky-200 rounded-lg overflow-x-auto">
      <table aria-label={label} className="w-full text-sm">
        <thead>
          <tr className="border-b border-sky-200 bg-sky-50/70 text-[11px] uppercase tracking-wide text-slate-500">
            {columns.map((c) => (
              <th
                key={c.key}
                aria-sort={sortKey === c.key ? (desc ? "descending" : "ascending") : "none"}
                className={`px-3 py-2 font-semibold ${c.align === "left" ? "text-left" : "text-right"}`}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (sortKey === c.key) setDesc(!desc);
                    else {
                      setSortKey(c.key);
                      setDesc(true);
                    }
                  }}
                  className="uppercase font-semibold hover:text-slate-900"
                >
                  {c.label}
                  {sortKey === c.key ? (desc ? " v" : " ^") : ""}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={rowKey(row)} className="border-b border-slate-100 last:border-0 hover:bg-sky-50">
              {columns.map((c) => (
                <td key={c.key} className={`px-3 py-2 ${c.align === "left" ? "text-left" : "text-right font-mono"}`}>
                  {c.render ? c.render(row) : (c.value(row) ?? "-")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AgentChip({ agent }: { agent: string }) {
  const icons = useAgentIcons();
  const icon = icons[normalizeAgent(agent)];
  return (
    <span className="inline-flex items-center gap-1.5">
      {icon ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={icon} alt="" className="w-6 h-6 rounded" />
      ) : (
        <span className="w-6 h-6 rounded bg-slate-200 text-[10px] font-bold flex items-center justify-center">
          {agent.slice(0, 2)}
        </span>
      )}
      <span className="font-sans font-semibold">{agent}</span>
    </span>
  );
}

function pctText(v: number | null): string {
  return v === null ? "-" : `${v}%`;
}

function StatCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-white border border-sky-200 rounded-lg px-4 py-3">
      <p className="text-[11px] uppercase tracking-wide text-slate-500">{label}</p>
      <p className="text-xl font-bold font-mono">{value}</p>
    </div>
  );
}

const PLAYER_COLUMNS: Column<SeasonPlayerStat>[] = [
  { key: "player", label: "Player", align: "left", value: (p) => p.player, render: (p) => <span className="font-sans font-semibold">{p.player}</span> },
  { key: "team", label: "Team", align: "left", value: (p) => p.team, render: (p) => <span className="font-sans">{p.team}</span> },
  {
    key: "agents",
    label: "Agents",
    align: "left",
    value: (p) => p.agents.length,
    render: (p) => (
      <span className="flex gap-1">
        {p.agents.slice(0, 3).map((a) => (
          <AgentChip key={a} agent={a} />
        ))}
      </span>
    ),
  },
  { key: "maps", label: "Maps", value: (p) => p.maps },
  { key: "rating", label: "Rating", value: (p) => p.rating },
  { key: "acs", label: "ACS", value: (p) => p.acs },
  { key: "kd", label: "K:D", value: (p) => p.kd },
  { key: "kast", label: "KAST", value: (p) => p.kast, render: (p) => pctText(p.kast) },
  { key: "adr", label: "ADR", value: (p) => p.adr },
  { key: "hs", label: "HS%", value: (p) => p.hs, render: (p) => pctText(p.hs) },
  { key: "fk", label: "FK", value: (p) => p.fk },
  { key: "fd", label: "FD", value: (p) => p.fd },
];

const MAP_COLUMNS: Column<SeasonMapStat>[] = [
  {
    key: "map",
    label: "Map",
    align: "left",
    value: (m) => m.map_name,
    render: (m) => <span className="font-sans font-semibold">{getMapDisplayName(m.map_name)}</span>,
  },
  { key: "played", label: "Played", value: (m) => m.played },
  { key: "pick_rate", label: "Share", value: (m) => m.pick_rate, render: (m) => `${m.pick_rate}%` },
  { key: "atk_win", label: "ATK win", value: (m) => m.atk_win, render: (m) => pctText(m.atk_win) },
  { key: "def_win", label: "DEF win", value: (m) => m.def_win, render: (m) => pctText(m.def_win) },
];

const AGENT_COLUMNS: Column<SeasonAgentStat>[] = [
  { key: "agent", label: "Agent", align: "left", value: (a) => a.agent, render: (a) => <AgentChip agent={a.agent} /> },
  { key: "pick_rate", label: "Pick %", value: (a) => a.pick_rate, render: (a) => `${a.pick_rate}%` },
];

export function SeasonStatsView({ kind }: { kind: StatsKind }) {
  const inPersistentShell = useHasPersistentShell();
  const [stats, setStats] = useState<SeasonStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [eventId, setEventId] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setError(null);
    fetchSeasonStats(eventId)
      .then((s) => {
        if (!mounted) return;
        setStats(s);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!mounted) return;
        setError(e instanceof Error ? e.message : "Failed to load stats");
        setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [eventId]);

  const players = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (stats?.players ?? []).filter(
      (p) => !q || p.player.toLowerCase().includes(q) || (p.team ?? "").toLowerCase().includes(q)
    );
  }, [stats, query]);

  const ready = stats && !loading;

  const body = (
      <div className="page-enter flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-sky-200">
          <nav aria-label="Stats sections" className="flex gap-1">
            {SUBNAV.map((s) => (
              <Link
                key={s.kind}
                href={s.href}
                aria-current={s.kind === kind ? "page" : undefined}
                className={`px-4 py-2 text-sm font-semibold -mb-px border-b-2 ${
                  s.kind === kind ? "border-[#008cd4] text-[#006296]" : "border-transparent text-slate-500 hover:text-slate-900"
                }`}
              >
                {s.label}
              </Link>
            ))}
          </nav>
          {stats && (
            <div className="flex items-center gap-2 pb-1.5">
              <select
                aria-label="Event"
                value={stats.event.event_id}
                onChange={(e) => setEventId(e.target.value)}
                className="max-w-[320px] rounded-lg border border-sky-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#008cd4]"
              >
                {stats.events.map((ev) => (
                  <option key={ev.event_id} value={ev.event_id}>
                    {ev.name}
                    {ev.status !== "completed" ? ` (${ev.status})` : ""}
                  </option>
                ))}
              </select>
              {stats.source.startsWith("http") ? (
                <a href={stats.source} target="_blank" rel="noreferrer" className="text-xs font-semibold text-[#008cd4] hover:underline">
                  Source
                </a>
              ) : (
                <span className="rounded-full bg-sky-100 border border-sky-200 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#006296]">
                  {stats.source || "GRID"}
                </span>
              )}
            </div>
          )}
        </div>

        {error && <p className="text-sm text-red-700">{error}</p>}
        {loading && <p className="text-sm text-slate-500">Loading stats from GRID telemetry...</p>}

        {ready && kind === "overview" && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard label="Matches" value={stats.matches} />
              <StatCard label="Maps played" value={stats.maps_played} />
              <StatCard label="Players" value={stats.players.length} />
              <StatCard label="Agents used" value={stats.agents.filter((a) => a.pick_rate > 0).length} />
            </div>
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <section>
                <h2 className="text-sm font-bold mb-2">Top players by rating</h2>
                <SortableTable
                  label="Top players"
                  rows={[...stats.players].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0)).slice(0, 5)}
                  rowKey={(p) => `${p.player}-${p.team}`}
                  initialSort="rating"
                  columns={PLAYER_COLUMNS.filter((c) => ["player", "team", "rating", "acs", "kd"].includes(c.key))}
                />
              </section>
              <section>
                <h2 className="text-sm font-bold mb-2">Most picked agents</h2>
                <SortableTable label="Top agents" rows={stats.agents.slice(0, 5)} rowKey={(a) => a.agent} initialSort="pick_rate" columns={AGENT_COLUMNS} />
              </section>
              <section>
                <h2 className="text-sm font-bold mb-2">Most played maps</h2>
                <SortableTable label="Top maps" rows={stats.maps.slice(0, 5)} rowKey={(m) => m.map_name} initialSort="played" columns={MAP_COLUMNS} />
              </section>
            </div>
          </div>
        )}

        {ready && kind === "maps" && (
          <SortableTable label="Map stats" rows={stats.maps} rowKey={(m) => m.map_name} initialSort="played" columns={MAP_COLUMNS} />
        )}

        {ready && kind === "players" && (
          <div className="space-y-3">
            <input
              aria-label="Filter players"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by player or team"
              className="w-full max-w-xs rounded-lg border border-sky-200 px-3 py-2 text-sm focus:outline-none focus:border-[#008cd4]"
            />
            <SortableTable label="Player stats" rows={players} rowKey={(p) => `${p.player}-${p.team}`} initialSort="rating" columns={PLAYER_COLUMNS} />
          </div>
        )}

        {ready && kind === "agents" && (
          <SortableTable label="Agent stats" rows={stats.agents} rowKey={(a) => a.agent} initialSort="pick_rate" columns={AGENT_COLUMNS} />
        )}
      </div>
  );

  if (inPersistentShell) {
    return body;
  }
  return <AppShell>{body}</AppShell>;
}
