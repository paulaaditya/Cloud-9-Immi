import calibrations from "./scoutMaps.json";
import { aspectSafeToPixel } from "./replayMath";

interface Calibration {
  swap: boolean;
  flipX: boolean;
  flipY: boolean;
  box: [number, number, number, number];
  score: number;
  image: string;
}

const CAL = calibrations as unknown as Record<string, Calibration>;
const MIN_TRUSTED_SCORE = 0.7;

export const MAP_SIZE = 760;

/** True when the radar image for this map was validated against telemetry. */
export function isTrustedMap(map: string): boolean {
  const cal = CAL[map];
  return !!cal && cal.score >= MIN_TRUSTED_SCORE;
}

/** True when a radar image exists in public/maps for this map key. */
export function isKnownMap(map: string): boolean {
  return Boolean(CAL[(map || "").toLowerCase()]);
}

/**
 * Maps whose bundled radar in public/maps is a hand-drawn placeholder (not the real layout).
 * For these we load the official minimap from the community API (same source as agent icons).
 */
const REMOTE_RADAR: Record<string, string> = {
  corrode: "https://media.valorant-api.com/maps/1c18ab1f-420d-0d8b-71d0-77ad3c439115/displayicon.png",
  summit: "https://media.valorant-api.com/maps/756da597-416b-c0f2-f47b-afbdf28670bc/displayicon.png",
};

/** Ordered radar image candidates for a map: preferred source first, bundled file as fallback. */
export function radarImageSources(map: string): string[] {
  const key = (map || "").toLowerCase();
  const local = `/maps/${key}.png`;
  return REMOTE_RADAR[key] ? [REMOTE_RADAR[key], local] : [local];
}

/** Normalized bounds coordinates -> pixel position on the radar image for this map. */
export function toPixel(map: string, nx: number, ny: number): [number, number] {
  return aspectSafeToPixel(map, nx, ny, MAP_SIZE, MAP_SIZE, 1);
}

export function titleCase(s: string): string {
  // Word starts only, so "hunter's fury" -> "Hunter's Fury" (not "Hunter'S Fury").
  return s.replace(/[-_]/g, " ").replace(/(^|\s)(\w)/g, (_m, sp: string, c: string) => sp + c.toUpperCase());
}
