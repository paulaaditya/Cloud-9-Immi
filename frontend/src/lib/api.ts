import {
  CoachingReportResponse,
  FeaturedSeries,
  SeasonStats,
  VctEvent,
} from "../types/api";
import type { MatchReplayResponse, RoundTimestamp } from "../types/replay";

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export async function fetchFeaturedSeries(): Promise<FeaturedSeries[]> {
  const res = await fetch(`${API_BASE_URL}/api/v1/featured-series`);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch featured series: ${res.status} ${res.statusText}`
    );
  }
  return res.json();
}

export async function fetchCoachingReport(
  matchId: string,
  gameId: number = 1,
  signal?: AbortSignal
): Promise<CoachingReportResponse> {
  const url = `${API_BASE_URL}/api/v1/vlr/match/${matchId}/coaching-report?game_id=${gameId}`;
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch coaching report: ${res.status} ${res.statusText}`
    );
  }
  return res.json();
}

export async function fetchVlrReplay(
  matchId: string,
  gameId: string | number = "1",
  signal?: AbortSignal
): Promise<MatchReplayResponse> {
  const url = `${API_BASE_URL}/api/v1/vlr/match/${encodeURIComponent(matchId)}/replay?game_id=${encodeURIComponent(String(gameId))}`;
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch VLR replay: ${res.status} ${res.statusText}`
    );
  }
  return res.json();
}

export async function fetchSeasonStats(eventId?: string): Promise<SeasonStats> {
  const qs = eventId ? `?event_id=${encodeURIComponent(eventId)}` : "";
  const res = await fetch(`${API_BASE_URL}/api/v1/stats/overview${qs}`);
  if (!res.ok) {
    throw new Error(`Failed to fetch season stats: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

export async function fetchEvents(): Promise<VctEvent[]> {
  const res = await fetch(`${API_BASE_URL}/api/v1/events`);
  if (!res.ok) {
    throw new Error(`Failed to fetch events: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

export interface MomentPinPayload {
  surface: "map" | "video";
  x: number;
  y: number;
  world_x?: number;
  world_y?: number;
  region?: string;
  label?: string;
  note?: string;
}

export interface MomentContextPayload {
  round_number: number;
  replay_t: number;
  vod_t?: number | null;
  pin?: MomentPinPayload | null;
}

export async function sendChatMessage(
  message: string,
  seriesId: string | null,
  gameIndex: number,
  moment?: MomentContextPayload | null
): Promise<string> {
  const payload: Record<string, unknown> = {
    message,
    series_id: seriesId,
    game_index: gameIndex,
  };
  if (moment) {
    payload.round_number = moment.round_number;
    payload.replay_t = moment.replay_t;
    if (moment.vod_t != null) payload.vod_t = moment.vod_t;
    if (moment.pin) payload.pin = moment.pin;
  }
  const res = await fetch(`${API_BASE_URL}/api/v1/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Chat request failed: ${res.status} ${res.statusText}`);
  }
  const body = (await res.json()) as { reply: string };
  return body.reply;
}

export interface RoundAnalysis {
  available: boolean;
  model?: string | null;
  text?: string | null;
  reason?: string | null;
}

export async function fetchRoundAnalysis(
  seriesId: string,
  gameIndex: number,
  roundNumber: number
): Promise<RoundAnalysis> {
  const res = await fetch(`${API_BASE_URL}/api/v1/analysis/round`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      series_id: seriesId,
      game_index: gameIndex,
      round_number: roundNumber,
    }),
  });
  if (!res.ok) {
    throw new Error(`Round analysis failed: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

export interface AnalyzeVodUrlRequest {
  series_id: string;
  map_name: string;
  youtube_url: string;
  expected_rounds?: number;
}

export interface VodAnalysisResponse {
  r1_start_s: number;
  round_nudges: Record<string, number>;
  minimap_windows: [number, number][];
  round_timestamps?: RoundTimestamp[];
}

export async function analyzeVodUrl(
  payload: AnalyzeVodUrlRequest
): Promise<VodAnalysisResponse> {
  const res = await fetch(`${API_BASE_URL}/api/v1/vod-analysis/analyze-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`VOD round analysis failed: ${res.status} ${res.statusText}`);
  }
  return res.json();
}
