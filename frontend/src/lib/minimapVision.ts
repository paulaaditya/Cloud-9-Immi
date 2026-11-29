import { aspectSafeToPixel, dotsAt, normalise } from "./replayMath";
import type { ReplayData, ReplayRound } from "../types/replay";

export interface CropImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface MapEdgeTemplates {
  size: number;
  deg0: Float32Array;
  deg180: Float32Array;
}

export interface MinimapDetectionResult {
  present: boolean;
  confidence: number;
  orientationDeg: 0 | 180;
  reason: "matched" | "hud_signal" | "off_screen";
}

export interface MinimapSyncEstimate {
  currentScore: number;
  bestScore: number;
  bestT: number;
  driftS: number;
  synced: boolean;
}

export interface ProjectedPlayerDot {
  nx: number;
  ny: number;
  side: "attacker" | "defender";
}

const DEFAULT_SIG_SIZE = 48;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function rgbLuma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function isRedAttackerPixel(r: number, g: number, b: number): boolean {
  return r - Math.max(g, b) >= 35;
}

function isTealDefenderPixel(r: number, g: number, b: number): boolean {
  return Math.min(g, b) - r >= 15;
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

/**
 * Box-downsamples an RGBA buffer to a `size x size` grayscale grid, computes
 * symmetric central-difference gradient magnitudes, and returns a zero-mean,
 * unit-L2-normalized edge signature vector.
 */
export function computeEdgeSignature(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  size = DEFAULT_SIG_SIZE
): Float32Array {
  const safeSize = Math.max(1, Math.floor(size));
  const total = safeSize * safeSize;
  const out = new Float32Array(total);
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    return out;
  }

  const gray = new Float32Array(total);
  for (let gy = 0; gy < safeSize; gy++) {
    const y0 = Math.floor((gy * height) / safeSize);
    const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((gy + 1) * height) / safeSize)));
    for (let gx = 0; gx < safeSize; gx++) {
      const x0 = Math.floor((gx * width) / safeSize);
      const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((gx + 1) * width) / safeSize)));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const rowOffset = y * width;
        for (let x = x0; x < x1; x++) {
          const idx = (rowOffset + x) * 4;
          sum += rgbLuma(data[idx], data[idx + 1], data[idx + 2]);
          count++;
        }
      }
      gray[gy * safeSize + gx] = count > 0 ? sum / count : 0;
    }
  }

  let mean = 0;
  for (let gy = 0; gy < safeSize; gy++) {
    const yUp = Math.max(0, gy - 1);
    const yDown = Math.min(safeSize - 1, gy + 1);
    for (let gx = 0; gx < safeSize; gx++) {
      const xLeft = Math.max(0, gx - 1);
      const xRight = Math.min(safeSize - 1, gx + 1);
      const dx = gray[gy * safeSize + xRight] - gray[gy * safeSize + xLeft];
      const dy = gray[yDown * safeSize + gx] - gray[yUp * safeSize + gx];
      const mag = Math.hypot(dx, dy);
      const idx = gy * safeSize + gx;
      out[idx] = mag;
      mean += mag;
    }
  }
  mean /= total;

  let normSq = 0;
  for (let i = 0; i < total; i++) {
    const centered = out[i] - mean;
    out[i] = centered;
    normSq += centered * centered;
  }

  const norm = Math.sqrt(normSq);
  if (norm <= 1e-8) {
    out.fill(0);
    return out;
  }

  for (let i = 0; i < total; i++) {
    out[i] /= norm;
  }
  return out;
}

/** Rotates a `size x size` row-major edge signature by 180 degrees. */
export function rotateSignature180(sig: Float32Array, size = DEFAULT_SIG_SIZE): Float32Array {
  const safeSize = Math.max(1, Math.floor(size));
  const total = safeSize * safeSize;
  const out = new Float32Array(total);
  if (sig.length < total) return out;
  for (let i = 0; i < total; i++) {
    out[i] = sig[total - 1 - i];
  }
  return out;
}

/**
 * Builds 0-deg and 180-deg edge templates from an HTMLImageElement.
 * Returns null safely in non-DOM environments or when canvas extraction fails.
 */
export function buildMapEdgeTemplates(
  img: HTMLImageElement | null,
  size = DEFAULT_SIG_SIZE
): MapEdgeTemplates | null {
  if (!img || typeof document === "undefined") return null;
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return null;

  const safeSize = Math.max(1, Math.floor(size));
  const sampleDim = safeSize * 2;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = sampleDim;
    canvas.height = sampleDim;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, sampleDim, sampleDim);
    const imageData = ctx.getImageData(0, 0, sampleDim, sampleDim);
    const deg0 = computeEdgeSignature(imageData.data, sampleDim, sampleDim, safeSize);
    const deg180 = rotateSignature180(deg0, safeSize);
    return { size: safeSize, deg0, deg180 };
  } catch {
    return null;
  }
}

/**
 * Detects whether the VALORANT HUD minimap is present in a top-left video crop,
 * and estimates its orientation (0 or 180 deg) when `templates` are provided.
 */
export function detectMinimapInCrop(
  crop: CropImageData,
  templates?: MapEdgeTemplates | null
): MinimapDetectionResult {
  const { data, width, height } = crop;
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || data.length < pixelCount * 4) {
    return { present: false, confidence: 0, orientationDeg: 0, reason: "off_screen" };
  }

  const lumas = new Float32Array(pixelCount);
  let darkHudCount = 0;
  let teamColorCount = 0;

  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const luma = rgbLuma(r, g, b);
    lumas[i] = luma;
    if (luma >= 10 && luma <= 110) darkHudCount++;
    if (isRedAttackerPixel(r, g, b) || isTealDefenderPixel(r, g, b)) teamColorCount++;
  }

  let edgeCount = 0;
  for (let y = 0; y < height; y++) {
    const yUp = Math.max(0, y - 1);
    const yDown = Math.min(height - 1, y + 1);
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const xLeft = Math.max(0, x - 1);
      const xRight = Math.min(width - 1, x + 1);
      const dx = lumas[row + xRight] - lumas[row + xLeft];
      const dy = lumas[yDown * width + x] - lumas[yUp * width + x];
      if (Math.hypot(dx, dy) > 22) edgeCount++;
    }
  }

  const darkHudRatio = darkHudCount / pixelCount;
  const edgeDensity = edgeCount / pixelCount;
  const teamColorRatio = teamColorCount / pixelCount;

  if (templates && templates.deg0.length === templates.size * templates.size) {
    const sig = computeEdgeSignature(data, width, height, templates.size);
    const corr0 = dotProduct(sig, templates.deg0);
    const corr180 = dotProduct(sig, templates.deg180);
    const orientationDeg: 0 | 180 = corr180 > corr0 ? 180 : 0;
    const corr = Math.max(corr0, corr180);
    const present = corr >= 0.2 && edgeDensity >= 0.04 && darkHudRatio >= 0.28;
    const confidence = clamp01(present ? corr : Math.min(0.45, Math.max(0, corr) * 0.5));
    return {
      present,
      confidence,
      orientationDeg,
      reason: present ? "matched" : "off_screen",
    };
  }

  const present = darkHudRatio >= 0.35 && edgeDensity >= 0.06 && teamColorRatio >= 0.002;
  const confidence = present
    ? clamp01(0.4 + Math.min(0.35, edgeDensity * 2.5) + Math.min(0.25, teamColorRatio * 15))
    : clamp01(Math.min(0.4, darkHudRatio * 0.25 + edgeDensity));
  return {
    present,
    confidence,
    orientationDeg: 0,
    reason: present ? "hud_signal" : "off_screen",
  };
}

/**
 * Scores how closely normalized player coordinates `(nx, ny)` align with red
 * (attacker) and teal (defender) dots inside `crop`, respecting 0/180 orientation.
 */
export function scoreReplayPlayersOnMinimap(
  crop: CropImageData,
  players: ReadonlyArray<ProjectedPlayerDot>,
  orientationDeg: 0 | 180
): number {
  const { data, width, height } = crop;
  if (width <= 0 || height <= 0 || data.length < width * height * 4 || players.length === 0) {
    return 0;
  }

  const radius = Math.max(2, Math.round(width * 0.07));
  const r2 = radius * radius;
  let totalScore = 0;

  for (const player of players) {
    const ux = orientationDeg === 180 ? 1 - player.nx : player.nx;
    const uy = orientationDeg === 180 ? 1 - player.ny : player.ny;
    if (ux < 0 || ux > 1 || uy < 0 || uy > 1) continue;

    const cx = Math.round(ux * (width - 1));
    const cy = Math.round(uy * (height - 1));
    const xStart = Math.max(0, cx - radius);
    const xEnd = Math.min(width - 1, cx + radius);
    const yStart = Math.max(0, cy - radius);
    const yEnd = Math.min(height - 1, cy + radius);

    let bestPlayerScore = 0;
    for (let y = yStart; y <= yEnd; y++) {
      const dy = y - cy;
      const rowOffset = y * width;
      for (let x = xStart; x <= xEnd; x++) {
        const dx = x - cx;
        const dist2 = dx * dx + dy * dy;
        if (dist2 > r2) continue;

        const idx = (rowOffset + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];

        let colorStrength = 0;
        if (player.side === "attacker" && isRedAttackerPixel(r, g, b)) {
          colorStrength = clamp01((r - Math.max(g, b)) / 90);
        } else if (player.side === "defender" && isTealDefenderPixel(r, g, b)) {
          colorStrength = clamp01((Math.min(g, b) - r) / 70);
        }

        if (colorStrength > 0) {
          const distFactor = Math.max(0.25, 1 - Math.sqrt(dist2) / (radius + 1));
          const candidateScore = colorStrength * distFactor;
          if (candidateScore > bestPlayerScore) bestPlayerScore = candidateScore;
        }
      }
    }
    totalScore += bestPlayerScore;
  }

  return clamp01(totalScore / players.length);
}

function projectRoundPlayersAt(
  round: ReplayRound,
  bounds: ReplayData["bounds"],
  mapName: string,
  t: number
): ProjectedPlayerDot[] {
  if (!bounds) return [];
  const sideByPid = new Map<string, "attacker" | "defender">();
  for (const p of round.players) {
    sideByPid.set(p.id, p.side);
  }

  const out: ProjectedPlayerDot[] = [];
  for (const dot of dotsAt(round, t)) {
    if (!dot.alive) continue;
    const side = sideByPid.get(dot.id);
    if (!side) continue;
    const norm = normalise(bounds, dot.xy[0], dot.xy[1]);
    if (!norm) continue;
    const [nx, ny] = aspectSafeToPixel(mapName, norm[0], norm[1], 1, 1);
    out.push({ nx, ny, side });
  }
  return out;
}

/**
 * Searches candidate replay times around `currentT` within `searchWindowS` at 1s steps
 * to measure sync score and estimate drift against the live minimap crop.
 */
export function findBestSyncOffsetAgainstMinimap(
  crop: CropImageData,
  round: ReplayRound,
  bounds: ReplayData["bounds"],
  mapName: string,
  currentT: number,
  orientationDeg: 0 | 180,
  searchWindowS = 12
): MinimapSyncEstimate {
  const maxDuration = Math.max(0, round.duration);
  const clampedCurrentT = Math.max(0, Math.min(maxDuration, currentT));
  const halfWindow = Math.max(0, Math.round(searchWindowS));

  const candidates = new Set<number>([clampedCurrentT]);
  for (let offset = -halfWindow; offset <= halfWindow; offset += 1) {
    const candT = clampedCurrentT + offset;
    if (candT >= 0 && candT <= maxDuration) {
      candidates.add(candT);
    }
  }

  const currentScore = scoreReplayPlayersOnMinimap(
    crop,
    projectRoundPlayersAt(round, bounds, mapName, clampedCurrentT),
    orientationDeg
  );

  let bestScore = currentScore;
  let bestT = clampedCurrentT;

  for (const candT of candidates) {
    if (candT === clampedCurrentT) continue;
    const score = scoreReplayPlayersOnMinimap(
      crop,
      projectRoundPlayersAt(round, bounds, mapName, candT),
      orientationDeg
    );
    const betterScore = score > bestScore + 1e-6;
    const tiedCloser =
      Math.abs(score - bestScore) <= 1e-6 &&
      Math.abs(candT - clampedCurrentT) < Math.abs(bestT - clampedCurrentT);
    if (betterScore || tiedCloser) {
      bestScore = score;
      bestT = candT;
    }
  }

  const driftS = bestT - clampedCurrentT;
  const synced =
    currentScore >= 0.25 && (Math.abs(driftS) <= 1.5 || bestScore - currentScore < 0.08);

  return {
    currentScore,
    bestScore,
    bestT,
    driftS,
    synced,
  };
}
