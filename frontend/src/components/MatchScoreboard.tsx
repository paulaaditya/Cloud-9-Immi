"use client";

import React from "react";
import { VLRPlayerStat } from "../types/api";
import { normalizeAgent, useAgentIcons } from "../lib/agentIcons";

interface MatchScoreboardProps {
  teams: string[];
  stats: Record<string, VLRPlayerStat> | undefined;
  selectedPlayerId?: string | null;
  onSelectPlayer?: (player: string | null) => void;
}

function pct(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "-";
  return typeof v === "number" ? `${v}%` : v;
}

function signed(n: number | null | undefined): string {
  const v = n ?? 0;
  return v > 0 ? `+${v}` : `${v}`;
}

const COLUMNS = ["ACS", "K", "D", "A", "+/-", "KAST", "ADR", "HS%", "FK", "FD", "+/-"];

export function MatchScoreboard({
  teams,
  stats,
  selectedPlayerId,
  onSelectPlayer,
}: MatchScoreboardProps) {
  const icons = useAgentIcons();
  const all = Object.values(stats ?? {});

  if (all.length === 0) {
    return <p className="p-4 text-sm text-slate-500">No player stats for this map.</p>;
  }

  return (
    <div className="space-y-5">
      {teams.map((team) => {
        const rows = all
          .filter((p) => p.team === team)
          .sort((a, b) => (b.acs ?? 0) - (a.acs ?? 0));
        if (rows.length === 0) return null;
        return (
          <section
            key={team}
            aria-label={`${team} scoreboard`}
            className="bg-white border border-sky-300 rounded-lg overflow-x-auto shadow-sm shadow-sky-200/70"
          >
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-sky-900/70 border-b border-sky-200 bg-sky-100">
                  <th className="text-left font-semibold px-3 py-2">{team}</th>
                  {COLUMNS.map((c, i) => (
                    <th key={`${c}-${i}`} className="text-right font-semibold px-2 py-2">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const icon = icons[normalizeAgent(p.agent)];
                  const active = selectedPlayerId === p.player;
                  return (
                    <tr
                      key={p.player}
                      onClick={() => onSelectPlayer?.(active ? null : p.player)}
                      className={`border-b border-slate-100 last:border-0 cursor-pointer hover:bg-sky-50 ${
                        active ? "bg-sky-50" : ""
                      }`}
                    >
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          {icon ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={icon} alt={p.agent ?? ""} className="w-6 h-6 rounded" />
                          ) : (
                            <span className="w-6 h-6 rounded bg-slate-200 text-[10px] font-bold flex items-center justify-center">
                              {(p.agent ?? "?").slice(0, 2)}
                            </span>
                          )}
                          <span className="font-semibold">{p.player}</span>
                          <span className="text-xs text-slate-500">{p.agent}</span>
                        </div>
                      </td>
                      <td className="px-2 text-right font-mono font-bold">{p.acs ?? "-"}</td>
                      <td className="px-2 text-right font-mono">{p.k}</td>
                      <td className="px-2 text-right font-mono">{p.d}</td>
                      <td className="px-2 text-right font-mono">{p.a}</td>
                      <td
                        className={`px-2 text-right font-mono ${
                          (p.kd_diff ?? p.k - p.d) >= 0 ? "text-emerald-600" : "text-red-600"
                        }`}
                      >
                        {signed(p.kd_diff ?? p.k - p.d)}
                      </td>
                      <td className="px-2 text-right font-mono">{pct(p.kast)}</td>
                      <td className="px-2 text-right font-mono">{p.adr ?? "-"}</td>
                      <td className="px-2 text-right font-mono">{pct(p.hs_percent)}</td>
                      <td className="px-2 text-right font-mono">{p.fk}</td>
                      <td className="px-2 text-right font-mono">{p.fd}</td>
                      <td
                        className={`px-2 text-right font-mono ${
                          (p.fk_fd_diff ?? p.fk - p.fd) >= 0 ? "text-emerald-600" : "text-red-600"
                        }`}
                      >
                        {signed(p.fk_fd_diff ?? p.fk - p.fd)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
