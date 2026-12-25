"use client";

import React from "react";
import { Pause, Play, SkipForward } from "lucide-react";
import { clock } from "../lib/replayMath";
import type { ReplayPlayer, ReplayRound } from "../types/replay";

const SPEEDS = [0.5, 1, 1.5, 2];

export interface VodRoundScrubberProps {
  round: ReplayRound;
  t: number;
  maxDuration: number;
  playing: boolean;
  speed: number;
  sliderRef: React.RefObject<HTMLInputElement | null>;
  killsSorted: ReplayRound["kills"];
  playersById: Record<string, ReplayPlayer>;
  sideColor: (side?: string, tid?: string) => string;
  showAutoSkip: boolean;
  nextRoundN: number | null;
  onTogglePlay: () => void;
  onScrub: (nextT: number) => void;
  onSpeedChange: (speed: number) => void;
  onSkipToNextRound: () => void;
  onDismissAutoSkip: () => void;
}

export function VodRoundScrubber({
  round,
  t,
  maxDuration,
  playing,
  speed,
  sliderRef,
  killsSorted,
  playersById,
  sideColor,
  showAutoSkip,
  nextRoundN,
  onTogglePlay,
  onScrub,
  onSpeedChange,
  onSkipToNextRound,
  onDismissAutoSkip,
}: VodRoundScrubberProps) {
  const safeMax = Math.max(1, maxDuration);
  const plantPct = round.plant ? Math.min(100, Math.max(0, (round.plant.t / safeMax) * 100)) : null;

  return (
    <div className="relative z-20 flex-shrink-0 flex flex-col gap-1.5 border-t border-sky-800/70 bg-transparent pt-2">
      {showAutoSkip && nextRoundN !== null && (
        <div
          data-testid="vod-autoskip-pill"
          className="flex items-center justify-between gap-2 rounded-md border border-sky-500/40 bg-sky-950/90 px-2.5 py-1 text-[11px] text-sky-100"
        >
          <span>Round {round.n} ended. Jump to Round {nextRoundN}?</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onDismissAutoSkip}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-300 hover:text-white"
            >
              Keep watching
            </button>
            <button
              type="button"
              onClick={onSkipToNextRound}
              className="inline-flex items-center gap-1 rounded bg-sky-500 px-2 py-0.5 text-[10px] font-bold text-slate-950 hover:bg-sky-400"
            >
              <SkipForward className="h-3 w-3" aria-hidden="true" />
              Next round (R{nextRoundN})
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="vlr-play-btn"
          onClick={onTogglePlay}
          aria-label={playing ? "Pause replay" : "Play replay"}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#fa4454] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#e13b4a]"
        >
          {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
          {playing ? "Pause" : "Play"}
        </button>

        <div className="relative flex min-w-[140px] flex-1 items-center pt-1">
          <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2">
            {plantPct !== null && (
              <span
                aria-hidden="true"
                className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-r-full bg-amber-500/45"
                style={{ left: `${plantPct}%`, right: "0%" }}
              />
            )}
            {killsSorted.map((k, idx) => (
              <span
                key={`tick-${idx}-${k.t}-${k.vid}`}
                aria-hidden="true"
                className="absolute top-1/2 h-3 w-0.5 -translate-y-1/2"
                style={{
                  left: `${Math.min(100, Math.max(0, (k.t / safeMax) * 100))}%`,
                  backgroundColor: sideColor(playersById[k.kid]?.side, k.ktid),
                }}
              />
            ))}
            {plantPct !== null && (
              <span
                aria-hidden="true"
                className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-amber-400"
                style={{ left: `${plantPct}%` }}
              />
            )}
          </div>
          {killsSorted.map((k, idx) => (
            <button
              key={`tick-btn-${idx}-${k.t}-${k.vid}`}
              type="button"
              data-testid={`scrubber-kill-tick-${idx}`}
              aria-label={`Jump to kill at ${clock(k.t)}`}
              title={`${playersById[k.kid]?.name ?? "?"} -> ${playersById[k.vid]?.name ?? "?"} (${clock(k.t)})`}
              onClick={() => onScrub(Math.max(0, k.t - 1))}
              className="absolute -top-2 z-20 h-2.5 w-2 -translate-x-1/2 rounded-sm opacity-85 hover:opacity-100"
              style={{
                left: `${Math.min(100, Math.max(0, (k.t / safeMax) * 100))}%`,
                backgroundColor: sideColor(playersById[k.kid]?.side, k.ktid),
              }}
            />
          ))}
          <input
            ref={sliderRef}
            type="range"
            min={0}
            max={safeMax}
            step={0.1}
            value={Math.min(safeMax, Math.max(0, t))}
            aria-label="Round timeline"
            aria-valuetext={`${clock(t)} of ${clock(safeMax)}`}
            onChange={(e) => onScrub(Number(e.target.value))}
            className="vlr-scrubber relative z-10"
          />
        </div>

        <span className="w-20 text-right text-xs font-semibold tabular-nums text-slate-300">
          {clock(t)} / {clock(safeMax)}
        </span>

        <div className="flex items-center gap-1">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={speed === s}
              onClick={() => onSpeedChange(s)}
              className={`rounded border px-1.5 py-1 text-xs font-bold tabular-nums ${
                speed === s ? "border-sky-500 bg-sky-500/20 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"
              }`}
            >
              {s}x
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
