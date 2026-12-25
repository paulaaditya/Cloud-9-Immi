"use client";

import React from "react";
import { Bomb, ChevronDown, ChevronUp, ShieldCheck } from "lucide-react";
import { calloutAtRadar, radarUvForPoint } from "../lib/mapCallouts";
import { titleCase } from "../lib/mapConfig";
import { clock, type VlrFeedEvent } from "../lib/replayMath";
import { vlrFeedIcon, weaponKillIcon } from "../lib/valorantAssets";
import type { ReplayCallout, ReplayData, ReplayPlayer, ReplayRound } from "../types/replay";

export interface VlrEventFeedProps {
  round: ReplayRound;
  map?: string;
  coordSpace?: "world" | "minimap";
  bounds?: ReplayData["bounds"];
  callouts?: ReplayCallout[];
  playersById: Record<string, ReplayPlayer>;
  feedEvents: VlrFeedEvent[];
  activeEventIdx: number;
  currentT: number;
  discreteMode: boolean;
  brokenWeaponIcons: Record<string, true>;
  onBrokenIcon: (src: string) => void;
  sideColor: (side?: string, tid?: string) => string;
  onSelectEvent: (ev: VlrFeedEvent, listIdx: number) => void;
  onStepEvent: (delta: -1 | 1) => void;
}

export function VlrEventFeed({
  round,
  map,
  coordSpace,
  bounds,
  callouts,
  playersById,
  feedEvents,
  activeEventIdx,
  currentT,
  discreteMode,
  brokenWeaponIcons,
  onBrokenIcon,
  sideColor,
  onSelectEvent,
  onStepEvent,
}: VlrEventFeedProps) {
  let killCounter = 0;

  const resolveLoc = (explicit?: string | null, x?: number | null, y?: number | null): string | null => {
    if (explicit) return explicit;
    if (!map || typeof x !== "number" || typeof y !== "number") return null;
    const uv = radarUvForPoint(map, x, y, coordSpace ?? "world", bounds);
    return uv ? calloutAtRadar(map, uv[0], uv[1], callouts)?.name ?? null : null;
  };

  return (
    <section aria-label="Kill feed" className="rounded-lg border border-slate-800/90 bg-[#071022]/85 p-2">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
          Kill Feed (Round {round.n})
        </span>
        {discreteMode && feedEvents.length > 0 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="vlr-prev-event-btn"
              aria-label="Previous event"
              disabled={activeEventIdx <= 0}
              onClick={() => onStepEvent(-1)}
              className="rounded border border-slate-700 bg-slate-900 p-0.5 text-slate-300 hover:text-white disabled:opacity-35"
            >
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="vlr-next-event-btn"
              aria-label="Next event"
              disabled={activeEventIdx >= feedEvents.length - 1}
              onClick={() => onStepEvent(1)}
              className="rounded border border-slate-700 bg-slate-900 p-0.5 text-slate-300 hover:text-white disabled:opacity-35"
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <ul className="space-y-1 text-xs">
        {feedEvents.length === 0 && <li className="text-slate-500">No events recorded.</li>}
        {feedEvents.map((ev, listIdx) => {
          const actor = playersById[ev.by];
          const victim = ev.vid ? playersById[ev.vid] : undefined;
          const isActive = discreteMode && listIdx === activeEventIdx;
          const live = discreteMode ? listIdx <= activeEventIdx : currentT >= ev.t;

          if (ev.type === "plant" || ev.type === "defuse") {
            const isPlant = ev.type === "plant";
            const locLabel = resolveLoc(ev.loc, ev.x, ev.y);
            return (
              <li key={`ev-${ev.idx}-${ev.type}`}>
                <button
                  type="button"
                  data-testid={`feed-event-${listIdx}`}
                  data-active={isActive ? "true" : "false"}
                  aria-label={`${isPlant ? "Spike planted" : "Spike defused"}${locLabel ? ` at ${locLabel}` : ""} at ${clock(ev.t)}`}
                  onClick={() => onSelectEvent(ev, listIdx)}
                  className={`killfeed-row flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left ${
                    isActive ? "ring-1 ring-amber-400 bg-amber-500/15" : ""
                  } ${live ? "" : "opacity-45"}`}
                  style={{ ["--kf-side" as string]: isPlant ? "#f59e0b" : "#14b8a6" }}
                >
                  <span className="w-8 flex-shrink-0 tabular-nums text-[10px] text-slate-400">{clock(ev.t)}</span>
                  {isPlant ? (
                    <Bomb className="h-3.5 w-3.5 flex-shrink-0 text-amber-400" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5 flex-shrink-0 text-teal-400" aria-hidden="true" />
                  )}
                  <span className="vlr-truncate font-bold" style={{ color: sideColor(actor?.side, ev.ktid ?? undefined) }}>
                    {actor?.name ?? "?"}
                  </span>
                  <span className="text-[11px] font-semibold text-slate-300">
                    {isPlant ? "planted spike" : "defused spike"}
                  </span>
                  {locLabel && (
                    <span className="ml-auto flex-shrink-0 rounded bg-sky-900/70 px-1 text-[10px] font-semibold text-sky-200">
                      {locLabel}
                    </span>
                  )}
                </button>
              </li>
            );
          }

          const kIdx = killCounter++;
          const src = vlrFeedIcon(ev.weapon_icon) ?? weaponKillIcon(ev.weapon);
          const mirror = ev.weapon_kind ? ev.weapon_kind === "weapon" : true;
          const isFirst = kIdx === 0;
          const fromLoc = resolveLoc(ev.from_loc, ev.kx, ev.ky);
          const toLoc = resolveLoc(ev.loc, ev.vx, ev.vy);
          const killLocLabel =
            fromLoc && toLoc && fromLoc !== toLoc ? `${fromLoc} -> ${toLoc}` : toLoc ?? fromLoc;
          return (
            <li key={`ev-${ev.idx}-kill-${ev.vid ?? kIdx}`}>
              <button
                type="button"
                data-testid={`killfeed-item-${kIdx}`}
                data-active={isActive ? "true" : "false"}
                aria-label={`Seek to kill at ${clock(ev.t)}`}
                onClick={() => onSelectEvent(ev, listIdx)}
                className={`killfeed-row flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left ${
                  isActive ? "ring-1 ring-amber-400 bg-sky-900/60" : ""
                } ${live ? "" : "opacity-45"}`}
                style={{ ["--kf-side" as string]: sideColor(actor?.side, ev.ktid ?? undefined) }}
              >
                <span className="w-8 flex-shrink-0 tabular-nums text-[10px] text-slate-400">{clock(ev.t)}</span>
                <span className="vlr-truncate font-bold" style={{ color: sideColor(actor?.side, ev.ktid ?? undefined) }}>
                  {actor?.name ?? "?"}
                </span>
                {src && !brokenWeaponIcons[src] ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={src}
                    alt={titleCase(ev.weapon ?? "")}
                    title={titleCase(ev.weapon ?? "")}
                    data-testid="killfeed-weapon-icon"
                    onError={() => onBrokenIcon(src)}
                    className={`killfeed-weapon h-3.5 w-auto max-w-[56px] flex-shrink-0 object-contain ${mirror ? "-scale-x-100" : ""}`}
                  />
                ) : (
                  <span className="flex-shrink-0 rounded bg-slate-800/80 px-1 text-[9px] font-semibold uppercase text-slate-300">
                    {ev.weapon ? titleCase(ev.weapon) : "kill"}
                  </span>
                )}
                <span className="vlr-truncate font-bold" style={{ color: sideColor(victim?.side, ev.vtid ?? undefined) }}>
                  {victim?.name ?? "?"}
                </span>
                {killLocLabel && (
                  <span className="ml-auto flex-shrink-0 truncate max-w-[115px] rounded bg-slate-800/90 px-1 text-[9px] font-medium text-sky-200">
                    {killLocLabel}
                  </span>
                )}
                {isFirst && (
                  <span
                    className={`${
                      killLocLabel ? "" : "ml-auto "
                    }flex-shrink-0 rounded bg-amber-500/20 px-1 text-[9px] font-bold text-amber-300`}
                  >
                    FIRST
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
