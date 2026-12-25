import type { RoundTimestamp, VodMetadata } from "../types/replay";

export interface VodCalibration {
  r1VodStartS: number;
  roundNudges: Record<number, number>;
  customUrl?: string;
  calibrated?: boolean;
  roundTimestamps?: RoundTimestamp[];
}

export type VodPhase = "prematch" | "buy" | "timeout" | "pause" | "live" | "post";

export interface VodMomentResolution {
  roundN: number;
  t: number;
  phase: VodPhase;
  delayKind?: string;
  inRoundOrInterRound: boolean;
}

export interface ReplayRoundTimingLike {
  n: number;
  duration: number;
  offset_s?: number;
  buy_start_offset_s?: number;
  end_offset_s?: number;
  buy_duration_s?: number;
  expected_buy_s?: number;
  timeout_s?: number;
  pause_s?: number;
  vod_start_s?: number | null;
  vod_end_s?: number | null;
  delay_kind?: string;
}

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export function parseYouTubeId(input: string): string | null {
  const raw = (input || "").trim();
  if (!raw) return null;
  if (YOUTUBE_ID_RE.test(raw)) return raw;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (host === "youtu.be") {
    const seg = url.pathname.split("/").filter(Boolean)[0] ?? "";
    return YOUTUBE_ID_RE.test(seg) ? seg : null;
  }
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtube-nocookie.com") {
    const v = url.searchParams.get("v") ?? "";
    if (YOUTUBE_ID_RE.test(v)) return v;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length >= 2 && ["embed", "live", "shorts", "v"].includes(parts[0])) {
      return YOUTUBE_ID_RE.test(parts[1]) ? parts[1] : null;
    }
  }
  return null;
}

export function parseYouTubeTimeParam(input: string): number {
  const raw = (input || "").trim();
  if (!raw) return 0;
  let param = "";
  try {
    const url = new URL(raw);
    param = url.searchParams.get("t") || url.searchParams.get("start") || "";
    if (!param && url.hash) {
      const m = url.hash.match(/t=([^&]+)/i);
      if (m) param = m[1];
    }
  } catch {
    return 0;
  }
  if (!param) return 0;
  if (/^\d+$/.test(param)) return Number(param);

  const hms = param.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i);
  if (!hms) return 0;
  const h = Number(hms[1] || 0);
  const m = Number(hms[2] || 0);
  const s = Number(hms[3] || 0);
  return h * 3600 + m * 60 + s;
}

export function effectiveNudge(roundN: number, roundNudges: Record<number, number>): number {
  let bestKey = -Infinity;
  let bestVal = 0;
  for (const [kStr, v] of Object.entries(roundNudges)) {
    const k = Number(kStr);
    if (Number.isInteger(k) && k <= roundN && k > bestKey && Number.isFinite(v)) {
      bestKey = k;
      bestVal = v;
    }
  }
  return bestKey === -Infinity ? 0 : bestVal;
}

export function replayTimeToVodTime(
  roundN: number,
  roundOffsetS: number,
  tInRoundS: number,
  cal: VodCalibration,
  roundVodStartS?: number | null
): number {
  const nudge = effectiveNudge(roundN, cal.roundNudges);
  const tsStart = cal.roundTimestamps?.find((rt) => rt.round_n === roundN)?.vod_start_s;
  const directStart =
    typeof roundVodStartS === "number" && Number.isFinite(roundVodStartS)
      ? roundVodStartS
      : typeof tsStart === "number" && Number.isFinite(tsStart)
        ? tsStart
        : null;
  if (directStart !== null) {
    return Math.max(0, Number((directStart + nudge + tInRoundS).toFixed(2)));
  }
  return Math.max(0, Number((cal.r1VodStartS + roundOffsetS + nudge + tInRoundS).toFixed(2)));
}

export function computeRound1Anchor(
  curVodS: number,
  roundOffsetS: number,
  tInRoundS: number,
  currentRoundNudgeS: number
): number {
  return Math.max(0, Number((curVodS - roundOffsetS - tInRoundS - currentRoundNudgeS).toFixed(2)));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isNormalInterRound(r: ReplayRoundTimingLike): boolean {
  return (
    (!r.pause_s || r.pause_s <= 0) &&
    (!r.timeout_s || r.timeout_s <= 0) &&
    r.delay_kind !== "tech_pause" &&
    r.delay_kind !== "tactical_timeout" &&
    r.delay_kind !== "halftime"
  );
}

export function estimateDynamicInterRoundGapS(rounds: ReadonlyArray<ReplayRoundTimingLike>): number {
  if (rounds.length === 0) return 0;
  const sorted = [...rounds].sort((a, b) => a.n - b.n);

  const normalGaps: number[] = [];
  const allGaps: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (
      curr.n === prev.n + 1 &&
      typeof prev.offset_s === "number" &&
      Number.isFinite(prev.offset_s) &&
      typeof curr.offset_s === "number" &&
      Number.isFinite(curr.offset_s) &&
      Number.isFinite(prev.duration)
    ) {
      const gap = curr.offset_s - (prev.offset_s + prev.duration);
      if (Number.isFinite(gap) && gap >= 0) {
        allGaps.push(gap);
        if (isNormalInterRound(curr)) {
          normalGaps.push(gap);
        }
      }
    }
  }
  if (normalGaps.length > 0) return median(normalGaps);
  if (allGaps.length > 0) return median(allGaps);

  const normalBuys: number[] = [];
  const allBuys: number[] = [];
  const expectedBuys: number[] = [];
  for (const r of sorted) {
    if (typeof r.buy_duration_s === "number" && Number.isFinite(r.buy_duration_s) && r.buy_duration_s > 0) {
      allBuys.push(r.buy_duration_s);
      if (isNormalInterRound(r)) {
        normalBuys.push(r.buy_duration_s);
      }
    }
    if (typeof r.expected_buy_s === "number" && Number.isFinite(r.expected_buy_s) && r.expected_buy_s > 0) {
      expectedBuys.push(r.expected_buy_s);
    }
  }
  if (normalBuys.length > 0) return median(normalBuys);
  if (expectedBuys.length > 0) return median(expectedBuys);
  if (allBuys.length > 0) return median(allBuys);
  return 0;
}

function phaseForBuyWindow(r: ReplayRoundTimingLike): VodPhase {
  if (
    r.delay_kind === "tactical_timeout" ||
    (typeof r.timeout_s === "number" && r.timeout_s > 0 && r.delay_kind !== "tech_pause")
  ) {
    return "timeout";
  }
  if (
    r.delay_kind === "tech_pause" ||
    r.delay_kind === "halftime" ||
    (typeof r.pause_s === "number" && r.pause_s > 0)
  ) {
    return "pause";
  }
  return "buy";
}

interface RoundSegment {
  round: ReplayRoundTimingLike;
  offset: number;
  endOffset: number;
  buyStartVodS: number;
  liveStartVodS: number;
  liveEndVodS: number;
}

/**
 * Start-to-start padding between rounds when the replay has no offsets: VALORANT's 30s buy phase
 * plus ~7s round-end phase and broadcast slack. (Assuming 0 here put every round after R1 far too
 * early in the VOD.)
 */
export const DEFAULT_INTER_ROUND_GAP_S = 40;

function finiteOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Per-round stamped VOD start (vods.space-style "round timestamps"), user stamps taking priority. */
function stampedStartFor(r: ReplayRoundTimingLike, cal: VodCalibration): number | null {
  const tsEntry = cal.roundTimestamps?.find((rt) => rt.round_n === r.n);
  return finiteOrNull(tsEntry?.vod_start_s) ?? finiteOrNull(r.vod_start_s);
}

/**
 * Average inter-round padding implied by stamped rounds: for each pair of stamped rounds,
 * (start_j - start_i - sum(duration_i..j-1)) / (j - i). Falls back to replay offsets, then default.
 */
function estimateGapFromStamps(sorted: ReadonlyArray<ReplayRoundTimingLike>, cal: VodCalibration): number | null {
  const stamped = sorted
    .map((r, idx) => ({ idx, start: stampedStartFor(r, cal) }))
    .filter((s): s is { idx: number; start: number } => s.start !== null);
  const gaps: number[] = [];
  for (let k = 1; k < stamped.length; k += 1) {
    const a = stamped[k - 1];
    const b = stamped[k];
    let durSum = 0;
    for (let i = a.idx; i < b.idx; i += 1) durSum += sorted[i].duration;
    const per = (b.start - a.start - durSum) / (b.idx - a.idx);
    if (Number.isFinite(per) && per >= 0 && per < 600) gaps.push(per);
  }
  return gaps.length > 0 ? median(gaps) : null;
}

export interface RoundVodBounds {
  roundN: number;
  buyStartVodS: number;
  liveStartVodS: number;
  liveEndVodS: number;
  scrubberEndVodS: number;
  nextLiveStartVodS: number | null;
}

const DEFAULT_STAMPED_BUY_WINDOW_S = 25;

function buildRoundSegments(
  rounds: ReadonlyArray<ReplayRoundTimingLike>,
  cal: VodCalibration
): RoundSegment[] {
  const sorted = [...rounds].sort((a, b) => a.n - b.n);
  const hasAnyOffsets = sorted.some((r) => finiteOrNull(r.offset_s) !== null && r.n !== sorted[0]?.n);
  const offsetGapS = estimateDynamicInterRoundGapS(sorted);
  const gapS =
    estimateGapFromStamps(sorted, cal) ?? (hasAnyOffsets || offsetGapS > 0 ? offsetGapS : DEFAULT_INTER_ROUND_GAP_S);
  let fallbackOffset = 0;
  // Un-nudged VOD start of the previous round, so unstamped rounds chain off the nearest stamp
  // (stamping one round re-anchors every round after it, like vods.space's round timestamps).
  let prevBase: { start: number; offset: number; duration: number } | null = null;
  let prevLiveEndVodS: number | null = null;

  return sorted.map((r) => {
    const ownOffset = finiteOrNull(r.offset_s);
    const offset = ownOffset ?? fallbackOffset;
    fallbackOffset = offset + r.duration + gapS;
    const nudge = effectiveNudge(r.n, cal.roundNudges);
    const stamped = stampedStartFor(r, cal);
    let baseStart: number;
    if (stamped !== null) {
      baseStart = stamped;
    } else if (prevBase) {
      baseStart =
        ownOffset !== null ? prevBase.start + (offset - prevBase.offset) : prevBase.start + prevBase.duration + gapS;
    } else {
      baseStart = cal.r1VodStartS + offset;
    }
    prevBase = { start: baseStart, offset, duration: r.duration };
    const tsEntry = cal.roundTimestamps?.find((rt) => rt.round_n === r.n);
    const rawBuyEnd = stamped !== null ? finiteOrNull(tsEntry?.vod_buy_end_s) : null;
    const hasExplicitBuyPhase = rawBuyEnd !== null && rawBuyEnd > baseStart + 1.0;
    const rawVodEnd = stamped !== null ? finiteOrNull(tsEntry?.vod_end_s) ?? finiteOrNull(r.vod_end_s) : null;
    const liveStartVodS = (hasExplicitBuyPhase ? rawBuyEnd! : baseStart) + nudge;
    const endOffset =
      typeof r.end_offset_s === "number" && Number.isFinite(r.end_offset_s)
        ? Math.max(offset, r.end_offset_s)
        : offset + r.duration;
    const liveEndVodS =
      rawVodEnd !== null && rawVodEnd > (hasExplicitBuyPhase ? rawBuyEnd! : baseStart)
        ? rawVodEnd + nudge
        : stamped !== null
          ? liveStartVodS + r.duration
          : liveStartVodS + (endOffset - offset);
    const buyStartOffset = finiteOrNull(r.buy_start_offset_s);
    const buyStartVodS = hasExplicitBuyPhase
      ? baseStart + nudge
      : stamped === null && buyStartOffset !== null && buyStartOffset <= offset
        ? liveStartVodS - (offset - buyStartOffset)
        : typeof r.buy_duration_s === "number" && Number.isFinite(r.buy_duration_s) && r.buy_duration_s > 0
          ? liveStartVodS - r.buy_duration_s
          : stamped !== null
            ? Math.max(prevLiveEndVodS ?? 0, liveStartVodS - DEFAULT_STAMPED_BUY_WINDOW_S)
            : liveStartVodS;

    prevLiveEndVodS = liveEndVodS;
    return {
      round: r,
      offset,
      endOffset,
      buyStartVodS,
      liveStartVodS,
      liveEndVodS,
    };
  });
}

export function roundVodBounds(
  roundN: number,
  rounds: ReadonlyArray<ReplayRoundTimingLike>,
  cal: VodCalibration
): RoundVodBounds | null {
  if (rounds.length === 0) return null;
  const segments = buildRoundSegments(rounds, cal);
  const idx = segments.findIndex((s) => s.round.n === roundN);
  if (idx < 0) return null;
  const seg = segments[idx];
  const next = idx + 1 < segments.length ? segments[idx + 1] : null;
  const nextLiveStartVodS = next ? next.liveStartVodS : null;
  const scrubberEndVodS =
    nextLiveStartVodS !== null && nextLiveStartVodS > seg.liveStartVodS
      ? Math.min(seg.liveEndVodS, nextLiveStartVodS)
      : seg.liveEndVodS;
  return {
    roundN: seg.round.n,
    buyStartVodS: seg.buyStartVodS,
    liveStartVodS: seg.liveStartVodS,
    liveEndVodS: seg.liveEndVodS,
    scrubberEndVodS,
    nextLiveStartVodS,
  };
}

/**
 * Replay (round, t) -> VOD seconds using the exact same round segmentation as resolveVodMoment,
 * so both sync directions agree even when rounds lack offset_s / vod_start_s (otherwise seeking
 * used offset 0 for every round while reverse sync used cumulative offsets, and the two looped).
 */
export function vodTimeForReplay(
  roundN: number,
  tInRoundS: number,
  rounds: ReadonlyArray<ReplayRoundTimingLike>,
  cal: VodCalibration
): number | null {
  if (rounds.length === 0) return null;
  const seg = buildRoundSegments(rounds, cal).find((s) => s.round.n === roundN);
  if (!seg) return null;
  return Math.max(0, Number((seg.liveStartVodS + tInRoundS).toFixed(2)));
}

/** Round start offset from R1 (seconds) as used by the segment model, honouring the same fallbacks. */
export function effectiveRoundOffsetS(
  roundN: number,
  rounds: ReadonlyArray<ReplayRoundTimingLike>,
  fallbackOffsetS = 0
): number {
  const seg = buildRoundSegments(rounds, { r1VodStartS: 0, roundNudges: {} }).find((s) => s.round.n === roundN);
  return seg ? seg.offset : fallbackOffsetS;
}

export function resolveVodMoment(
  vodTimeS: number,
  rounds: ReadonlyArray<ReplayRoundTimingLike>,
  cal: VodCalibration
): VodMomentResolution | null {
  if (rounds.length === 0) return null;
  const segments = buildRoundSegments(rounds, cal);
  const minBuyStartVodS = Math.min(...segments.map((s) => s.buyStartVodS));
  const maxLiveEndVodS = Math.max(...segments.map((s) => s.liveEndVodS));

  // Scan all rounds without early break so non-monotonic manual nudges are handled accurately.
  let liveMatch: RoundSegment | null = null;
  for (const seg of segments) {
    if (vodTimeS >= seg.liveStartVodS && vodTimeS <= seg.liveEndVodS) {
      liveMatch = seg;
    }
  }
  if (liveMatch) {
    const rawT = vodTimeS - liveMatch.liveStartVodS;
    const clampedT = Math.min(liveMatch.round.duration, Math.max(0, rawT));
    return {
      roundN: liveMatch.round.n,
      t: Number(clampedT.toFixed(2)),
      phase: "live",
      ...(liveMatch.round.delay_kind !== undefined ? { delayKind: liveMatch.round.delay_kind } : {}),
      inRoundOrInterRound: true,
    };
  }

  let buyMatch: RoundSegment | null = null;
  for (const seg of segments) {
    if (seg.buyStartVodS < seg.liveStartVodS && vodTimeS >= seg.buyStartVodS && vodTimeS < seg.liveStartVodS) {
      buyMatch = seg;
    }
  }
  if (buyMatch) {
    return {
      roundN: buyMatch.round.n,
      t: 0,
      phase: phaseForBuyWindow(buyMatch.round),
      ...(buyMatch.round.delay_kind !== undefined ? { delayKind: buyMatch.round.delay_kind } : {}),
      inRoundOrInterRound: true,
    };
  }

  if (vodTimeS < minBuyStartVodS) {
    const first = segments[0].round;
    return {
      roundN: first.n,
      t: 0,
      phase: "prematch",
      ...(first.delay_kind !== undefined ? { delayKind: first.delay_kind } : {}),
      inRoundOrInterRound: false,
    };
  }

  let latestEnded: RoundSegment | null = null;
  for (const seg of segments) {
    if (seg.liveEndVodS <= vodTimeS && (!latestEnded || seg.liveEndVodS >= latestEnded.liveEndVodS)) {
      latestEnded = seg;
    }
  }
  if (latestEnded) {
    return {
      roundN: latestEnded.round.n,
      t: Number(Math.max(0, latestEnded.round.duration).toFixed(2)),
      phase: "post",
      ...(latestEnded.round.delay_kind !== undefined ? { delayKind: latestEnded.round.delay_kind } : {}),
      inRoundOrInterRound: vodTimeS <= maxLiveEndVodS,
    };
  }

  const first = segments[0].round;
  return {
    roundN: first.n,
    t: 0,
    phase: "prematch",
    ...(first.delay_kind !== undefined ? { delayKind: first.delay_kind } : {}),
    inRoundOrInterRound: false,
  };
}

export function reconcilePausesFromVodDuration(
  rounds: ReadonlyArray<ReplayRoundTimingLike>,
  r1VodStartS: number,
  vodDurationS: number
): Record<number, number> | null {
  if (
    rounds.length === 0 ||
    !Number.isFinite(r1VodStartS) ||
    !Number.isFinite(vodDurationS) ||
    vodDurationS <= 0 ||
    r1VodStartS < 0 ||
    r1VodStartS >= vodDurationS
  ) {
    return null;
  }

  const segments = buildRoundSegments(rounds, { r1VodStartS, roundNudges: {} });
  const lastEndOffsetS = Math.max(...segments.map((s) => s.endOffset));
  const missingS = r1VodStartS + lastEndOffsetS - vodDurationS;
  if (missingS < 30) return null;

  const pauseRounds = segments
    .map((s) => s.round)
    .filter((r) => typeof r.pause_s === "number" && Number.isFinite(r.pause_s) && r.pause_s >= 60);
  if (pauseRounds.length === 0) return null;

  let chosen: ReplayRoundTimingLike[] = [];
  if (pauseRounds.length <= 14) {
    let bestDiff = Infinity;
    let bestSum = 0;
    const totalMasks = 1 << pauseRounds.length;
    for (let mask = 1; mask < totalMasks; mask += 1) {
      let sum = 0;
      const subset: ReplayRoundTimingLike[] = [];
      for (let i = 0; i < pauseRounds.length; i += 1) {
        if ((mask & (1 << i)) !== 0) {
          sum += pauseRounds[i].pause_s!;
          subset.push(pauseRounds[i]);
        }
      }
      const diff = Math.abs(sum - missingS);
      if (
        diff < bestDiff ||
        (diff === bestDiff && sum >= missingS && bestSum < missingS) ||
        (diff === bestDiff && subset.length < chosen.length)
      ) {
        bestDiff = diff;
        bestSum = sum;
        chosen = subset;
      }
    }
  } else {
    let remaining = missingS;
    const bySize = [...pauseRounds].sort((a, b) => b.pause_s! - a.pause_s!);
    for (const r of bySize) {
      if (remaining <= 15) break;
      chosen.push(r);
      remaining -= r.pause_s!;
    }
    chosen.sort((a, b) => a.n - b.n);
  }

  if (chosen.length === 0) return null;

  const chosenSum = chosen.reduce((acc, r) => acc + r.pause_s!, 0);
  const nudges: Record<number, number> = {};
  let cumulative = 0;

  if (chosen.length === 1 && chosenSum - missingS > Math.max(60, chosenSum * 0.25)) {
    const cutS = Math.min(chosenSum, Math.round(missingS));
    if (cutS < 30) return null;
    nudges[chosen[0].n] = -cutS;
    return nudges;
  }

  for (const r of chosen) {
    cumulative -= r.pause_s!;
    nudges[r.n] = Number(cumulative.toFixed(2));
  }
  return Object.keys(nudges).length > 0 ? nudges : null;
}

export function describeVideoRegion(nx: number, ny: number): string {
  const cx = Math.min(1, Math.max(0, nx));
  const cy = Math.min(1, Math.max(0, ny));
  if (cx <= 0.25 && cy <= 0.35) return "Top-left minimap";
  if (cx >= 0.72 && cy <= 0.35) return "Top-right kill feed";
  if (cx <= 0.18 && cy > 0.35 && cy <= 0.85) return "Left Attacker HUD";
  if (cx >= 0.82 && cy > 0.35 && cy <= 0.85) return "Right Defender HUD";
  if (cy >= 0.82) return "Bottom player bar";
  return "Center gameplay/crosshair";
}

export function vodCalibrationStorageKey(seriesId: string, gameId: string): string {
  return `c9-vod-cal-v1:${seriesId}:${gameId}`;
}

function normalizeRoundNudges(raw: unknown): Record<number, number> {
  const out: Record<number, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const rn = Number(k);
    if (Number.isInteger(rn) && typeof v === "number" && Number.isFinite(v)) {
      out[rn] = v;
    }
  }
  return out;
}

function applyMapRelativeOffset(
  timestamps: RoundTimestamp[] | undefined,
  urlTimeS: number
): RoundTimestamp[] | undefined {
  if (!timestamps || timestamps.length === 0 || urlTimeS <= 0) return timestamps;
  const firstStart = timestamps[0]?.vod_start_s;
  if (typeof firstStart === "number" && Number.isFinite(firstStart) && firstStart < urlTimeS && urlTimeS - firstStart > 120) {
    return timestamps.map((rt) => ({
      ...rt,
      vod_start_s: Number((rt.vod_start_s + urlTimeS).toFixed(2)),
      ...(rt.vod_buy_end_s != null ? { vod_buy_end_s: Number((rt.vod_buy_end_s + urlTimeS).toFixed(2)) } : {}),
      vod_end_s: Number((rt.vod_end_s + urlTimeS).toFixed(2)),
    }));
  }
  return timestamps;
}

function shiftMapRelativeTime(value: number, urlTimeS: number): number {
  if (urlTimeS > 0 && Number.isFinite(value) && value < urlTimeS && urlTimeS - value > 120) {
    return Number((value + urlTimeS).toFixed(2));
  }
  return value;
}

export function defaultVodCalibration(vodMeta?: VodMetadata | null): VodCalibration {
  const urlTimeS = vodMeta?.url ? parseYouTubeTimeParam(vodMeta.url) : 0;
  const rawTimestamps =
    Array.isArray(vodMeta?.round_timestamps) && vodMeta.round_timestamps.length > 0
      ? vodMeta.round_timestamps
      : undefined;
  const roundTimestamps = applyMapRelativeOffset(rawTimestamps, urlTimeS);
  const r1FromTs = roundTimestamps?.[0]?.vod_start_s;
  const rawMetaR1 =
    typeof vodMeta?.r1_start_s === "number" && Number.isFinite(vodMeta.r1_start_s) && vodMeta.r1_start_s > 0
      ? shiftMapRelativeTime(vodMeta.r1_start_s, urlTimeS)
      : 0;
  const rawR1 =
    typeof r1FromTs === "number" && Number.isFinite(r1FromTs) && r1FromTs > 0
      ? r1FromTs
      : rawMetaR1 > 0
        ? rawMetaR1
        : urlTimeS > 0
          ? urlTimeS
          : 0;
  const r1VodStartS = rawR1 > 0 ? Number(rawR1.toFixed(2)) : 0;
  const roundNudges = normalizeRoundNudges(vodMeta?.round_nudges);
  const hasCal = r1VodStartS > 0 || Object.keys(roundNudges).length > 0 || Boolean(roundTimestamps);
  return {
    r1VodStartS,
    roundNudges,
    ...(roundTimestamps ? { roundTimestamps } : {}),
    ...(hasCal ? { calibrated: true } : {}),
  };
}

export function loadSavedVodCalibration(
  seriesId: string,
  gameId: string,
  vodMeta?: VodMetadata | null
): VodCalibration {
  const fallback = defaultVodCalibration(vodMeta);
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(vodCalibrationStorageKey(seriesId, gameId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<VodCalibration>;
    const customUrl = typeof parsed.customUrl === "string" && parsed.customUrl ? parsed.customUrl : undefined;
    const activeUrl = customUrl ?? vodMeta?.url ?? "";
    const urlTimeS = activeUrl ? parseYouTubeTimeParam(activeUrl) : 0;
    const parsedR1 =
      typeof parsed.r1VodStartS === "number" && Number.isFinite(parsed.r1VodStartS) ? parsed.r1VodStartS : 0;
    const r1VodStartS = parsedR1 > 0 ? shiftMapRelativeTime(parsedR1, urlTimeS) : 0;
    const roundNudges = normalizeRoundNudges(parsed.roundNudges);
    const shiftedParsedTimestamps =
      Array.isArray(parsed.roundTimestamps) && parsed.roundTimestamps.length > 0
        ? applyMapRelativeOffset(parsed.roundTimestamps, urlTimeS)
        : undefined;
    const roundTimestamps = shiftedParsedTimestamps ?? fallback.roundTimestamps;
    const isEmptyLegacyOverride =
      r1VodStartS === 0 &&
      Object.keys(roundNudges).length === 0 &&
      !(Array.isArray(parsed.roundTimestamps) && parsed.roundTimestamps.length > 0) &&
      (!customUrl || customUrl === vodMeta?.url);
    if (isEmptyLegacyOverride && fallback.calibrated) {
      return {
        ...fallback,
        ...(customUrl ? { customUrl } : {}),
      };
    }
    return {
      r1VodStartS,
      roundNudges,
      ...(customUrl ? { customUrl } : {}),
      ...(roundTimestamps ? { roundTimestamps } : {}),
      ...(typeof parsed.calibrated === "boolean" ? { calibrated: parsed.calibrated } : {}),
    };
  } catch {
    return fallback;
  }
}

export function saveVodCalibration(seriesId: string, gameId: string, cal: VodCalibration): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(vodCalibrationStorageKey(seriesId, gameId), JSON.stringify(cal));
  } catch {
    // Ignore storage quota or private-browsing write errors
  }
}
