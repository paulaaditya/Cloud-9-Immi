"use client";

import React, { useState } from "react";
import { streamRoundAnalysis, RoundAnalysis } from "../lib/api";

interface AiAnalysisPanelProps {
  seriesId: string;
  gameIndex: number;
  roundNumber: number;
}

type CacheEntry = RoundAnalysis | { error: string };

/** Round debrief written by the local model on request. Results are cached per match, map and round. */
export function AiAnalysisPanel({ seriesId, gameIndex, roundNumber }: AiAnalysisPanelProps) {
  const key = `${seriesId}:${gameIndex}:${roundNumber}`;
  const [cache, setCache] = useState<Record<string, CacheEntry>>({});
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState<Record<string, string>>({});

  const entry = cache[key];
  const isPending = pendingKey === key;
  const activeStream = streamingText[key];

  async function run() {
    setPendingKey(key);
    setStreamingText((s) => ({ ...s, [key]: "" }));
    let acc = "";
    try {
      const result = await streamRoundAnalysis(seriesId, gameIndex, roundNumber, {
        onToken: (chunk) => {
          acc += chunk;
          setStreamingText((s) => ({ ...s, [key]: acc }));
        },
      });
      setCache((c) => ({ ...c, [key]: result }));
    } catch (e) {
      setCache((c) => ({
        ...c,
        [key]: { error: e instanceof Error ? e.message : "Request failed" },
      }));
    } finally {
      setPendingKey((p) => (p === key ? null : p));
    }
  }

  return (
    <section
      aria-label="AI round analysis"
      className="bg-white border border-slate-200 rounded-lg p-4 space-y-3"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Round {roundNumber} analysis</h2>
          <p className="text-xs text-slate-500">Written by the local model from the round&apos;s raw events.</p>
        </div>
        <button
          type="button"
          onClick={run}
          disabled={isPending}
          className="px-3 py-1.5 rounded-md bg-[#008cd4] text-white text-sm font-semibold disabled:opacity-50"
        >
          {isPending ? "Analyzing..." : entry ? "Re-run" : `Analyze round ${roundNumber}`}
        </button>
      </div>

      {isPending ? (
        activeStream ? (
          <p className="text-sm text-slate-800 whitespace-pre-wrap">{activeStream}</p>
        ) : (
          <p className="text-sm text-slate-500">
            Wingman is analyzing Round {roundNumber}...
          </p>
        )
      ) : null}
      {!isPending && entry && "error" in entry && (
        <p className="text-sm text-red-700">{entry.error}</p>
      )}
      {!isPending && entry && "available" in entry && entry.available && (
        <p className="text-sm text-slate-800 whitespace-pre-wrap">{entry.text}</p>
      )}
      {!isPending && entry && "available" in entry && !entry.available && (
        <p className="text-sm text-amber-800">
          The local model is unavailable: {entry.reason}
        </p>
      )}
    </section>
  );
}
