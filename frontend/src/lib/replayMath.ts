import calibrations from "./scoutMaps.json";
import vlrMinimap from "./vlrMinimap.json";
import type { ReplayData, ReplayRound } from "../types/replay";

export type XY = [number, number];

interface MapCalibration {
  swap: boolean;
  flipX: boolean;
  flipY: boolean;
  box: [number, number, number, number];
  score: number;
}

const CAL = calibrations as unknown as Record<string, MapCalibration>;
const SPIKE_DETONATION_SECONDS = 45;
// Glide time into each vlr.gg event snapshot (players otherwise teleport between events).
export const SNAPSHOT_TWEEN_SECONDS = 0.6;

/** World position (cm) -> normalised 0..1 over the game's bounds, matching the backend. */
export function normalise(bounds: ReplayData["bounds"], x: number, y: number): XY | null {
  if (!bounds) return null;
  const w = bounds.max.x - bounds.min.x;
  const h = bounds.max.y - bounds.min.y;
  if (!w || !h) return null;
  return [(x - bounds.min.x) / w, (y - bounds.min.y) / h];
}

/** Aspect-safe normalised 0..1 -> canvas pixel coordinates preserving map image aspect ratio. */
export function aspectSafeToPixel(
  map: string,
  nx: number,
  ny: number,
  width = 760,
  height = 760,
  imgAspect = 1
): XY {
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
  const ox = (width - rw) / 2;
  const oy = (height - rh) / 2;

  const cal = CAL[map];
  let u = nx;
  let v = ny;
  if (cal) {
    if (cal.swap) [u, v] = [ny, nx];
    if (cal.flipX) u = 1 - u;
    if (cal.flipY) v = 1 - v;
    const [x0, y0, x1, y1] = cal.box;
    return [ox + (x0 + u * (x1 - x0)) * rw, oy + (y0 + v * (y1 - y0)) * rh];
  }
  return [ox + u * rw, oy + v * rh];
}

/** Inverse of aspectSafeToPixel + normalise (accounting for zoom and pan) -> world coordinates (cm). */
export function pixelToWorld(
  map: string,
  bounds: ReplayData["bounds"],
  canvasX: number,
  canvasY: number,
  width = 760,
  height = 760,
  imgAspect = 1,
  zoom = 1,
  pan: { x: number; y: number } = { x: 0, y: 0 }
): XY | null {
  if (!bounds) return null;
  const w = bounds.max.x - bounds.min.x;
  const h = bounds.max.y - bounds.min.y;
  if (!w || !h) return null;

  const safeZoom = zoom > 0 ? zoom : 1;
  const lx = (canvasX - pan.x) / safeZoom;
  const ly = (canvasY - pan.y) / safeZoom;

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
  const ox = (width - rw) / 2;
  const oy = (height - rh) / 2;

  const rx = (lx - ox) / Math.max(1, rw);
  const ry = (ly - oy) / Math.max(1, rh);

  const cal = CAL[map];
  let u = rx;
  let v = ry;
  if (cal) {
    const [x0, y0, x1, y1] = cal.box;
    u = (rx - x0) / Math.max(1e-6, x1 - x0);
    v = (ry - y0) / Math.max(1e-6, y1 - y0);
    if (cal.flipX) u = 1 - u;
    if (cal.flipY) v = 1 - v;
  }
  const [nx, ny] = cal?.swap ? [v, u] : [u, v];
  return [bounds.min.x + nx * w, bounds.min.y + ny * h];
}

interface MinimapFit {
  orient: number;
  sx: number;
  ox: number;
  sy: number;
  oy: number;
  score: number;
}

const VLR_FIT = vlrMinimap as unknown as Record<string, MinimapFit>;
export const VLR_MINIMAP_SIZE = 1024;

/**
 * vlr.gg 2D Replay minimap pixel (0..1024) -> canvas pixel on our radar image. Each map's transform
 * (orientation, scale, offset) was fitted so real vlr.gg player positions land on walkable radar
 * pixels (98-100% on every fitted map); unfitted maps fall back to a straight 1024 -> image scale.
 */
export function minimapToPixel(
  map: string,
  x: number,
  y: number,
  width = 760,
  height = 760,
  imgAspect = 1
): XY {
  let u = x / VLR_MINIMAP_SIZE;
  let v = y / VLR_MINIMAP_SIZE;
  const fit = VLR_FIT[(map || "").toLowerCase()];
  if (fit) {
    if (fit.orient & 4) [u, v] = [v, u];
    if (fit.orient & 1) u = 1 - u;
    if (fit.orient & 2) v = 1 - v;
    u = u * fit.sx + fit.ox;
    v = v * fit.sy + fit.oy;
  }
  // Reuse the aspect-safe letterboxing without the GRID calibration (empty map key = identity).
  return aspectSafeToPixel("", u, v, width, height, imgAspect);
}

/** When each player dies in this round (seconds), from the kill list. */
export function deathTimes(round: ReplayRound): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of round.kills) out[k.vid] = Math.min(k.t, out[k.vid] ?? Infinity);
  return out;
}

/** A player's position at time t: linear between the frames either side, held before the first and after the last. */
export function positionAt(round: ReplayRound, pid: string, t: number): XY | null {
  if (round.frames_hold) {
    // Event snapshots: the latest snapshot at or before t (the first one before any event), with
    // a short glide into the next snapshot so you can see who moved where. It is a transition,
    // not a path: vlr.gg only records positions at the events themselves.
    let held: XY | null = null;
    for (const f of round.frames) {
      const xy = f.p[pid];
      if (f.t > t) {
        if (held === null) {
          if (xy) return xy;
          continue;
        }
        if (xy && t > f.t - SNAPSHOT_TWEEN_SECONDS) {
          const k = (t - (f.t - SNAPSHOT_TWEEN_SECONDS)) / SNAPSHOT_TWEEN_SECONDS;
          return [held[0] + (xy[0] - held[0]) * k, held[1] + (xy[1] - held[1]) * k];
        }
        if (xy) break;
        continue;
      }
      if (xy) held = xy;
    }
    return held;
  }
  let prev: { t: number; xy: XY } | null = null;
  for (const f of round.frames) {
    const xy = f.p[pid];
    if (!xy) continue;
    if (f.t >= t) {
      if (!prev) return xy;
      const span = f.t - prev.t;
      const k = span > 0 ? (t - prev.t) / span : 1;
      return [prev.xy[0] + (xy[0] - prev.xy[0]) * k, prev.xy[1] + (xy[1] - prev.xy[1]) * k];
    }
    prev = { t: f.t, xy };
  }
  return prev ? prev.xy : null;
}

export interface DotState {
  id: string;
  xy: XY;
  alive: boolean;
}

/** Everyone's drawn position at time t. The dead stay where they fell. */
export function dotsAt(round: ReplayRound, t: number): DotState[] {
  const died = deathTimes(round);
  const dots: DotState[] = [];
  for (const p of round.players) {
    const dt = died[p.id];
    const alive = dt === undefined || t < dt;
    let xy: XY | null;
    if (alive) {
      xy = positionAt(round, p.id, t);
    } else {
      const k = round.kills.find((x) => x.vid === p.id && x.t === dt);
      xy = k && k.vx != null && k.vy != null ? [k.vx, k.vy] : positionAt(round, p.id, dt);
    }
    if (xy) dots.push({ id: p.id, xy, alive });
  }
  return dots;
}

export interface PlayerLiveStatus {
  alive: boolean;
  hp: number;
  armor: number | null;
  deadAt?: number;
}

/** Live player alive, HP, and armor status at time t. */
export function playerStatusAt(round: ReplayRound, pid: string, t: number): PlayerLiveStatus {
  const p = round.players.find((x) => x.id === pid);
  const dt = deathTimes(round)[pid];
  // Check if a revive-style hp_event occurred strictly after dt and <= t.
  const hpEvents = round.hp_events ?? [];
  const revivedAfterDeath =
    dt !== undefined && hpEvents.some((ev) => ev.pid === pid && ev.t > dt && ev.t <= t && ev.hp > 0);
  const alive = dt === undefined || t < dt || revivedAfterDeath;
  if (!alive) {
    return { alive: false, hp: 0, armor: 0, deadAt: dt };
  }

  let hp = 100;
  let armor: number | null = p?.armor ?? 0;
  for (const ev of hpEvents) {
    if (ev.pid !== pid || ev.t > t) continue;
    hp = Math.max(0, Math.min(150, ev.hp));
    if (ev.armor != null) armor = ev.armor;
  }
  return { alive: true, hp, armor, deadAt: undefined };
}

export interface SpikeLiveState {
  state: "carried" | "dropped" | "planted" | "defused" | "exploded" | "unknown";
  pid?: string;
  xy?: XY;
  plantRemaining?: number;
  defuserPid?: string;
  defusing?: boolean;
}

/** Live spike carrier, drop, plant countdown, defuse, and detonation state at time t. */
export function spikeStateAt(round: ReplayRound, t: number): SpikeLiveState {
  const events = [...(round.spike ?? [])].sort((a, b) => a.t - b.t);
  if (!events.length && round.plant && t >= round.plant.t) {
    return {
      state: "planted",
      pid: round.plant.pid,
      xy: [round.plant.x, round.plant.y],
      plantRemaining: Math.max(0, SPIKE_DETONATION_SECONDS - (t - round.plant.t)),
    };
  }
  let cur: SpikeLiveState = { state: "unknown" };
  let plantedAt: number | null = null;
  let plantedXY: XY | undefined;
  let defusing = false;
  let defuserPid: string | undefined;

  for (const ev of events) {
    if (ev.t > t) break;
    const evType = ev.type ?? ev.kind;
    const xy: XY | undefined = ev.x != null && ev.y != null ? [ev.x, ev.y] : undefined;
    if (evType === "pickup") {
      const livePos = ev.pid ? positionAt(round, ev.pid, t) : null;
      cur = { state: "carried", pid: ev.pid ?? undefined, xy: livePos ?? xy };
    } else if (evType === "drop") {
      cur = { state: "dropped", pid: ev.pid ?? undefined, xy };
    } else if (evType === "plant") {
      plantedAt = ev.t;
      plantedXY = xy ?? (round.plant ? [round.plant.x, round.plant.y] : undefined);
      cur = {
        state: "planted",
        pid: ev.pid ?? undefined,
        xy: plantedXY,
        plantRemaining: Math.max(0, SPIKE_DETONATION_SECONDS - (t - ev.t)),
      };
    } else if (evType === "defuse_start") {
      defusing = true;
      defuserPid = ev.pid ?? undefined;
    } else if (evType === "defuse_stop") {
      defusing = false;
      defuserPid = undefined;
    } else if (evType === "defuse") {
      defusing = false;
      cur = { state: "defused", pid: ev.pid ?? undefined, xy: xy ?? plantedXY };
    } else if (evType === "explode") {
      defusing = false;
      cur = { state: "exploded", pid: ev.pid ?? undefined, xy: xy ?? plantedXY };
    }
  }
  if (cur.state === "planted" && plantedAt !== null) {
    cur.plantRemaining = Math.max(0, SPIKE_DETONATION_SECONDS - (t - plantedAt));
    cur.defusing = defusing;
    cur.defuserPid = defuserPid;
  }
  return cur;
}

/** Recent movement trail for player pid ending at min(t, deathTime) over windowSec seconds. */
export function trailAt(round: ReplayRound, pid: string, t: number, windowSec = 4): XY[] {
  const dt = deathTimes(round)[pid];
  const endT = dt !== undefined ? Math.min(t, dt) : t;
  const startT = Math.max(0, endT - Math.max(0, windowSec));
  const pts: XY[] = [];
  const startPos = positionAt(round, pid, startT);
  if (startPos) pts.push(startPos);
  for (const f of round.frames) {
    if (f.t <= startT || f.t >= endT) continue;
    const xy = f.p[pid];
    if (xy) pts.push(xy);
  }
  let endPos: XY | null = null;
  if (dt !== undefined && t >= dt) {
    const k = round.kills.find((x) => x.vid === pid && x.t === dt);
    endPos = k && k.vx != null && k.vy != null ? [k.vx, k.vy] : positionAt(round, pid, dt);
  } else {
    endPos = positionAt(round, pid, endT);
  }
  if (endPos) pts.push(endPos);
  return pts;
}

export interface ActiveCast {
  t: number;
  pid: string;
  ability: string;
  cat: string;
  x: number;
  y: number;
  progress: number;
}

/** Ability casts active at time t within durationSec, with normalized progress in [0, 1]. */
export function activeCastsAt(round: ReplayRound, t: number, durationSec = 2.0): ActiveCast[] {
  const out: ActiveCast[] = [];
  for (const c of round.casts) {
    if (t >= c.t && t <= c.t + durationSec) {
      out.push({
        ...c,
        progress: Math.min(1, Math.max(0, (t - c.t) / Math.max(0.01, durationSec))),
      });
    }
  }
  return out;
}

export const clock = (t: number) =>
  `${Math.floor(Math.max(0, t) / 60)}:${String(Math.floor(Math.max(0, t) % 60)).padStart(2, "0")}`;

export interface VlrFeedEvent {
  idx: number;
  t: number;
  type: "kill" | "plant" | "defuse";
  by: string;
  vid?: string;
  ktid?: string | null;
  vtid?: string | null;
  weapon?: string | null;
  weapon_icon?: string | null;
  weapon_kind?: "weapon" | "ability" | "cause" | null;
  kx?: number | null;
  ky?: number | null;
  vx?: number | null;
  vy?: number | null;
  x?: number | null;
  y?: number | null;
  loc?: string | null;
  from_loc?: string | null;
}

export interface VlrSnapshotState {
  eventIdx: number;
  activeEvent: VlrFeedEvent | null;
  living: Array<{ id: string; xy: XY; isActor: boolean; aim?: { dx: number; dy: number } }>;
  priorDeaths: Array<{ id: string; xy: XY; tid?: string | null }>;
  currentVictim?: { id: string; xy: XY; tid?: string | null };
  killLine?: { from: XY; to: XY; tid?: string | null };
  spike: {
    state: "none" | "planted" | "defused" | "exploded";
    xy?: XY;
    ghosted: boolean;
    plantRemaining?: number;
  };
}

/** Chronological round events (kills, plants, defuses) preserving discrete array order. */
export function buildRoundFeedEvents(round: ReplayRound): VlrFeedEvent[] {
  if (Array.isArray(round.events) && round.events.length > 0) {
    return [...round.events].sort((a, b) => a.idx - b.idx);
  }
  const items: Array<VlrFeedEvent & { order: number }> = [];
  for (let i = 0; i < round.kills.length; i++) {
    const k = round.kills[i];
    items.push({
      idx: k.ev ?? -1,
      order: i,
      t: k.t,
      type: "kill",
      by: k.kid,
      vid: k.vid,
      ktid: k.ktid,
      vtid: k.vtid,
      weapon: k.weapon,
      weapon_icon: k.weapon_icon,
      weapon_kind: k.weapon_kind,
      kx: k.kx,
      ky: k.ky,
      vx: k.vx,
      vy: k.vy,
      ...(k.victim_loc ? { loc: k.victim_loc } : {}),
      ...(k.killer_loc ? { from_loc: k.killer_loc } : {}),
    });
  }
  if (round.plant) {
    items.push({
      idx: -1,
      order: 1000,
      t: round.plant.t,
      type: "plant",
      by: round.plant.pid,
      ktid: round.plant.tid,
      x: round.plant.x,
      y: round.plant.y,
      ...(round.plant.loc ?? round.plant.site ? { loc: round.plant.loc ?? round.plant.site } : {}),
    });
  }
  if (round.defuse) {
    items.push({
      idx: -1,
      order: 1001,
      t: round.defuse.t,
      type: "defuse",
      by: round.defuse.pid,
      ktid: round.defuse.tid ?? null,
      x: round.defuse.x,
      y: round.defuse.y,
      ...(round.defuse.loc ? { loc: round.defuse.loc } : {}),
    });
  }
  items.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.order - b.order));
  return items.map((item, idx) => ({ ...item, idx: item.idx >= 0 ? item.idx : idx }));
}

/** Active 0-based event index into buildRoundFeedEvents(round) at round time t. */
export function eventIndexAtTime(round: ReplayRound, t: number): number {
  const feed = buildRoundFeedEvents(round);
  if (feed.length === 0) return 0;
  let best = 0;
  for (let i = 0; i < feed.length; i++) {
    if (feed[i].t <= t + 1e-3) best = i;
    else break;
  }
  return best;
}

/** Discrete vlr.gg 2D minimap state at eventIdx (keyed by event index rather than timestamp). */
export function snapshotStateAtEvent(round: ReplayRound, eventIdx: number): VlrSnapshotState {
  const feed = buildRoundFeedEvents(round);
  if (feed.length === 0) {
    return { eventIdx: 0, activeEvent: null, living: [], priorDeaths: [], spike: { state: "none", ghosted: false } };
  }
  const idx = Math.max(0, Math.min(feed.length - 1, eventIdx));
  const activeEvent = feed[idx];

  const frame =
    round.frames.find((f) => f.ev === activeEvent.idx) ??
    round.frames[idx] ??
    round.frames.filter((f) => f.t <= activeEvent.t).pop() ??
    round.frames[0];

  const aimByPid = new Map<string, { dx: number; dy: number }>();
  for (const a of round.aims) {
    if (a.ev !== undefined) {
      if (a.ev === activeEvent.idx) aimByPid.set(a.pid, { dx: a.dx, dy: a.dy });
    } else if (a.t === activeEvent.t) {
      aimByPid.set(a.pid, { dx: a.dx, dy: a.dy });
    }
  }

  const living: VlrSnapshotState["living"] = [];
  if (frame) {
    for (const [pid, xy] of Object.entries(frame.p)) {
      const isActor = activeEvent.by === pid && activeEvent.by !== activeEvent.vid;
      living.push({
        id: pid,
        xy,
        isActor,
        aim: aimByPid.get(pid),
      });
    }
  }

  const priorDeaths: VlrSnapshotState["priorDeaths"] = [];
  for (let i = 0; i < idx; i++) {
    const ev = feed[i];
    if (ev.type === "kill" && ev.vid && ev.vx != null && ev.vy != null) {
      priorDeaths.push({ id: ev.vid, xy: [ev.vx, ev.vy], tid: ev.vtid });
    }
  }

  let currentVictim: VlrSnapshotState["currentVictim"];
  let killLine: VlrSnapshotState["killLine"];
  if (activeEvent.type === "kill" && activeEvent.vid && activeEvent.vx != null && activeEvent.vy != null) {
    currentVictim = { id: activeEvent.vid, xy: [activeEvent.vx, activeEvent.vy], tid: activeEvent.vtid };
    if (activeEvent.kx != null && activeEvent.ky != null) {
      killLine = {
        from: [activeEvent.kx, activeEvent.ky],
        to: [activeEvent.vx, activeEvent.vy],
        tid: activeEvent.ktid,
      };
    }
  }

  const defuseIdx = feed.findIndex((e) => e.type === "defuse");
  const plantIdx = feed.findIndex((e) => e.type === "plant");
  const boomMatchIdx = typeof round.boom === "number" ? feed.findIndex((e) => e.idx >= round.boom!) : -1;
  const rawBoom = boomMatchIdx >= 0 ? boomMatchIdx : feed.length;
  const boomCutoff = defuseIdx >= 0 ? Math.min(rawBoom, defuseIdx) : rawBoom;

  let spike: VlrSnapshotState["spike"] = { state: "none", ghosted: false };
  if (plantIdx >= 0 && idx >= plantIdx) {
    const pev = feed[plantIdx];
    const pxy: XY | undefined =
      pev.x != null && pev.y != null
        ? [pev.x, pev.y]
        : round.plant
          ? [round.plant.x, round.plant.y]
          : undefined;
    const isDefused = defuseIdx >= 0 && idx >= defuseIdx;
    const isExploded = !isDefused && idx >= boomCutoff;
    spike = {
      state: isDefused ? "defused" : isExploded ? "exploded" : "planted",
      xy: pxy,
      ghosted: idx >= boomCutoff,
      plantRemaining: !isDefused && !isExploded ? Math.max(0, SPIKE_DETONATION_SECONDS - (activeEvent.t - pev.t)) : undefined,
    };
  }

  return {
    eventIdx: idx,
    activeEvent,
    living,
    priorDeaths,
    currentVictim,
    killLine,
    spike,
  };
}
