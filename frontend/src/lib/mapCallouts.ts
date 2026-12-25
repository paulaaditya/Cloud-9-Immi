import calloutsData from "./mapCallouts.json";
import calibrations from "./scoutMaps.json";
import vlrMinimap from "./vlrMinimap.json";
import { normalise, VLR_MINIMAP_SIZE } from "./replayMath";
import type { ReplayCallout, ReplayData } from "../types/replay";

interface MapCalibration {
  swap: boolean;
  flipX: boolean;
  flipY: boolean;
  box: [number, number, number, number];
}

interface MinimapFit {
  orient: number;
  sx: number;
  ox: number;
  sy: number;
  oy: number;
}

const CATALOG = calloutsData as unknown as Record<string, ReplayCallout[]>;
const CAL = calibrations as unknown as Record<string, MapCalibration>;
const VLR_FIT = vlrMinimap as unknown as Record<string, MinimapFit>;

/** Canonical callouts for `map`, preferring backend-provided `customCallouts` when non-empty. */
export function mapCalloutsFor(map: string, customCallouts?: ReplayCallout[] | null): ReplayCallout[] {
  if (customCallouts && customCallouts.length > 0) return customCallouts;
  return CATALOG[(map || "").toLowerCase()] ?? [];
}

/** Nearest canonical callout in 0-degree `[0, 1]^2` radar space. */
export function calloutAtRadar(
  map: string,
  u: number,
  v: number,
  customCallouts?: ReplayCallout[] | null
): ReplayCallout | null {
  const rows = mapCalloutsFor(map, customCallouts);
  if (!rows.length) return null;
  let best = rows[0];
  let bestD2 = (best.u - u) ** 2 + (best.v - v) ** 2;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const d2 = (r.u - u) ** 2 + (r.v - v) ** 2;
    if (d2 < bestD2) {
      best = r;
      bestD2 = d2;
    }
  }
  return best;
}

/** Map `world` (GRID cm) or `minimap` (`vlr.gg` `0..1024`) coordinates to `[0, 1]^2` 0-degree radar space. */
export function radarUvForPoint(
  map: string,
  x: number,
  y: number,
  coordSpace: "world" | "minimap" = "world",
  bounds: ReplayData["bounds"] = null
): [number, number] | null {
  const key = (map || "").toLowerCase();
  if (coordSpace === "minimap") {
    let u = x / VLR_MINIMAP_SIZE;
    let v = y / VLR_MINIMAP_SIZE;
    const fit = VLR_FIT[key];
    if (fit) {
      if (fit.orient & 4) [u, v] = [v, u];
      if (fit.orient & 1) u = 1 - u;
      if (fit.orient & 2) v = 1 - v;
      u = u * fit.sx + fit.ox;
      v = v * fit.sy + fit.oy;
    }
    return [u, v];
  }
  const n = normalise(bounds, x, y);
  if (!n) return null;
  let [u, v] = n;
  const cal = CAL[key];
  if (cal) {
    if (cal.swap) [u, v] = [v, u];
    if (cal.flipX) u = 1 - u;
    if (cal.flipY) v = 1 - v;
    const [x0, y0, x1, y1] = cal.box;
    u = x0 + u * (x1 - x0);
    v = y0 + v * (y1 - y0);
  }
  return [u, v];
}

function radarRect(width: number, height: number, imgAspect: number) {
  const safeAspect = imgAspect > 0 ? imgAspect : 1;
  let rw = width;
  let rh = height;
  if (width / Math.max(1, height) > safeAspect) {
    rh = height;
    rw = height * safeAspect;
  } else {
    rw = width;
    rh = width / safeAspect;
  }
  return { ox: (width - rw) / 2, oy: (height - rh) / 2, rw, rh };
}

/** Convert a canvas pixel click (accounting for zoom, pan, 180-deg rotation, and letterboxing) to 0-deg radar `[0, 1]^2`. */
export function canvasPointToRadarUv(
  canvasX: number,
  canvasY: number,
  width = 760,
  height = 760,
  imgAspect = 1,
  zoom = 1,
  pan: { x: number; y: number } = { x: 0, y: 0 },
  rotationDeg: 0 | 180 = 0
): [number, number] {
  const safeZoom = zoom > 0 ? zoom : 1;
  const ux = (canvasX - pan.x) / safeZoom;
  const uy = (canvasY - pan.y) / safeZoom;
  const mx = rotationDeg === 180 ? width - ux : ux;
  const my = rotationDeg === 180 ? height - uy : uy;
  const { ox, oy, rw, rh } = radarRect(width, height, imgAspect);
  return [(mx - ox) / Math.max(1, rw), (my - oy) / Math.max(1, rh)];
}

/** Inverse of `minimapToPixel` via `vlrMinimap.json` -> `vlr.gg` `0..1024` minimap coordinates. */
export function minimapPixelToWorld(
  map: string,
  canvasX: number,
  canvasY: number,
  width = 760,
  height = 760,
  imgAspect = 1,
  zoom = 1,
  pan: { x: number; y: number } = { x: 0, y: 0 }
): [number, number] {
  let [u, v] = canvasPointToRadarUv(canvasX, canvasY, width, height, imgAspect, zoom, pan, 0);
  const fit = VLR_FIT[(map || "").toLowerCase()];
  if (fit) {
    u = (u - fit.ox) / (fit.sx || 1);
    v = (v - fit.oy) / (fit.sy || 1);
    if (fit.orient & 2) v = 1 - v;
    if (fit.orient & 1) u = 1 - u;
    if (fit.orient & 4) [u, v] = [v, u];
  }
  return [u * VLR_MINIMAP_SIZE, v * VLR_MINIMAP_SIZE];
}
