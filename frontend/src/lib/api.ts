import {
  ChatMessage,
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
  const gameIndex = Math.max(0, gameId - 1);
  const url = `${API_BASE_URL}/api/v1/series/${encodeURIComponent(matchId)}/coaching-report?game_index=${gameIndex}`;
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch coaching report: ${res.status} ${res.statusText}`
    );
  }
  return res.json();
}

export async function fetchGridReplay(
  seriesId: string,
  gameId: string | number = "1",
  signal?: AbortSignal
): Promise<MatchReplayResponse> {
  const url = `${API_BASE_URL}/api/v1/series/${encodeURIComponent(seriesId)}/replay?game_id=${encodeURIComponent(String(gameId))}`;
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch GRID replay: ${res.status} ${res.statusText}`
    );
  }
  return res.json();
}

export const fetchVlrReplay = fetchGridReplay;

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

export interface StreamChatOptions {
  history?: ChatMessage[];
  onToken?: (chunk: string) => void;
  signal?: AbortSignal;
}

interface ChatStreamEvent {
  type: "token" | "done" | "error";
  text?: string;
  available?: boolean;
  reason?: string;
}

function buildChatPayload(
  message: string,
  seriesId: string | null,
  gameIndex: number,
  moment?: MomentContextPayload | null,
  history?: ChatMessage[]
): Record<string, unknown> {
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
  if (history && history.length > 0) {
    payload.history = history.slice(-8).map((m) => ({ role: m.role, text: m.text }));
  }
  return payload;
}

function decodeUtf8(bytes: Uint8Array, decoder?: TextDecoder): string {
  if (decoder) return decoder.decode(bytes, { stream: true });
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  try {
    return decodeURIComponent(escape(out));
  } catch {
    return out;
  }
}

export async function sendChatMessage(
  message: string,
  seriesId: string | null,
  gameIndex: number,
  moment?: MomentContextPayload | null,
  history?: ChatMessage[]
): Promise<string> {
  const payload = buildChatPayload(message, seriesId, gameIndex, moment, history);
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

interface SseResult {
  ok: boolean;
  available: boolean;
  text: string;
  reason?: string;
}

function parseSseFrames(
  rawBuffer: string,
  onToken?: (chunk: string) => void
): { rest: string; tokens: string[]; done?: ChatStreamEvent; error?: ChatStreamEvent } {
  const parts = rawBuffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? "";
  const tokens: string[] = [];
  let done: ChatStreamEvent | undefined;
  let error: ChatStreamEvent | undefined;

  for (const part of parts) {
    for (const line of part.split(/\r?\n/)) {
      if (!line.startsWith("data: ")) continue;
      const raw = line.slice(6).trim();
      if (!raw) continue;
      const evt = JSON.parse(raw) as ChatStreamEvent;
      if (evt.type === "token" && evt.text) {
        tokens.push(evt.text);
        onToken?.(evt.text);
      } else if (evt.type === "done") {
        done = evt;
      } else if (evt.type === "error") {
        error = evt;
      }
    }
  }
  return { rest, tokens, done, error };
}

async function consumeSseStream(
  res: Response,
  onToken?: (chunk: string) => void
): Promise<SseResult> {
  const reader = res.body!.getReader();
  const decoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8") : undefined;
  let buffer = "";
  let accumulated = "";
  let finalDone: ChatStreamEvent | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) buffer += decodeUtf8(value, decoder);
    const parsed = parseSseFrames(buffer, onToken);
    buffer = parsed.rest;
    accumulated += parsed.tokens.join("");
    if (parsed.error) {
      return { ok: false, available: false, text: "", reason: parsed.error.reason ?? "unknown error" };
    }
    if (parsed.done) finalDone = parsed.done;
  }

  // Flush any final trailing SSE frame lacking a terminating blank line.
  if (buffer.trim()) {
    const tail = parseSseFrames(buffer + "\n\n", onToken);
    accumulated += tail.tokens.join("");
    if (tail.error) {
      return { ok: false, available: false, text: "", reason: tail.error.reason ?? "unknown error" };
    }
    if (tail.done) finalDone = tail.done;
  }

  if (finalDone) {
    return {
      ok: true,
      available: Boolean(finalDone.available),
      text: finalDone.text ?? accumulated,
    };
  }
  return { ok: true, available: accumulated.length > 0, text: accumulated };
}

export async function streamChatMessage(
  message: string,
  seriesId: string | null,
  gameIndex: number,
  moment?: MomentContextPayload | null,
  options?: StreamChatOptions
): Promise<string> {
  const payload = buildChatPayload(message, seriesId, gameIndex, moment, options?.history);
  const res = await fetch(`${API_BASE_URL}/api/v1/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: options?.signal,
  });

  if (res.status === 404 || res.status === 405) {
    const reply = await sendChatMessage(message, seriesId, gameIndex, moment, options?.history);
    options?.onToken?.(reply);
    return reply;
  }
  if (!res.ok) {
    throw new Error(`Chat stream request failed: ${res.status} ${res.statusText}`);
  }

  const contentType = res.headers?.get?.("content-type") ?? "";
  if (!contentType.includes("text/event-stream") || !res.body?.getReader) {
    const body = (await res.json()) as { reply: string };
    options?.onToken?.(body.reply);
    return body.reply;
  }

  const result = await consumeSseStream(res, options?.onToken);
  if (!result.ok) {
    return `The local model is unavailable: ${result.reason ?? "unknown error"}`;
  }
  return result.text;
}

export interface RoundAnalysis {
  available: boolean;
  model?: string | null;
  text?: string | null;
  reason?: string | null;
}

export interface StreamRoundAnalysisOptions {
  onToken?: (chunk: string) => void;
  signal?: AbortSignal;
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

export async function streamRoundAnalysis(
  seriesId: string,
  gameIndex: number,
  roundNumber: number,
  options?: StreamRoundAnalysisOptions
): Promise<RoundAnalysis> {
  const res = await fetch(`${API_BASE_URL}/api/v1/analysis/round/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      series_id: seriesId,
      game_index: gameIndex,
      round_number: roundNumber,
    }),
    signal: options?.signal,
  });

  if (res.status === 404 || res.status === 405) {
    const result = await fetchRoundAnalysis(seriesId, gameIndex, roundNumber);
    if (result.available && result.text) options?.onToken?.(result.text);
    return result;
  }
  if (!res.ok) {
    throw new Error(`Round analysis failed: ${res.status} ${res.statusText}`);
  }

  const contentType = res.headers?.get?.("content-type") ?? "";
  if (!contentType.includes("text/event-stream") || !res.body?.getReader) {
    const result = (await res.json()) as RoundAnalysis;
    if (result.available && result.text) options?.onToken?.(result.text);
    return result;
  }

  const result = await consumeSseStream(res, options?.onToken);
  if (!result.ok) {
    return { available: false, reason: result.reason ?? "unknown error" };
  }
  return { available: result.available, text: result.text };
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
