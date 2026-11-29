import {
  activeCastsAt,
  aspectSafeToPixel,
  clock,
  dotsAt,
  minimapToPixel,
  normalise,
  playerStatusAt,
  positionAt,
  spikeStateAt,
  trailAt,
} from "./replayMath";
import { toPixel } from "./mapConfig";
import type { ReplayRound } from "../types/replay";

const round = {
  n: 1,
  sides: { T1: "attacker", T2: "defender" },
  winner: "T2",
  end: { type: "defuse", inferred: true },
  duration: 45,
  plant: { t: 25, pid: "a", tid: "T1", x: 500, y: 500 },
  players: [
    { id: "a", name: "OXY", tid: "T1", side: "attacker", agent: "jett", loadout: 3900, money: 100, armor: 50, weapons: ["vandal"], op: false },
    { id: "b", name: "zekken", tid: "T2", side: "defender", agent: "raze", loadout: 3900, money: 100, armor: 25, weapons: ["phantom"], op: false },
  ],
  kills: [{ t: 20, kid: "a", vid: "b", ktid: "T1", vtid: "T2", weapon: "vandal", kx: 0, ky: 0, vx: 500, vy: 600, first: true }],
  casts: [
    { t: 8, pid: "a", ability: "tailwind", cat: "other", x: 100, y: 150 },
    { t: 14, pid: "b", ability: "paint-shells", cat: "molly", x: 900, y: 900 },
  ],
  frames: [
    { t: 0, p: { a: [0, 0], b: [1000, 1000] } },
    { t: 10, p: { a: [100, 200], b: [1000, 1000] } },
    { t: 30, p: { a: [300, 200] } },
  ],
  shots: [],
  aims: [],
  hp_events: [
    { t: 5, pid: "a", hp: 62, armor: null },
    { t: 12, pid: "a", hp: 34, armor: 10 },
    { t: 18, pid: "b", hp: 20, armor: null },
  ],
  spike: [
    { t: 0, type: "pickup", pid: "a", x: 0, y: 0 },
    { t: 6, type: "drop", pid: "a", x: 60, y: 120 },
    { t: 9, type: "pickup", pid: "a", x: 90, y: 180 },
    { t: 25, type: "plant", pid: "a", x: 500, y: 500 },
    { t: 35, type: "defuse_start", pid: "b", x: 505, y: 505 },
    { t: 37, type: "defuse_stop", pid: "b", x: 520, y: 510 },
    { t: 42, type: "defuse", pid: "b", x: 502, y: 502 },
  ],
} as unknown as ReplayRound;

describe("replay math", () => {
  it("interpolates between frames and holds at the ends", () => {
    expect(positionAt(round, "a", 5)).toEqual([50, 100]);
    expect(positionAt(round, "a", 20)).toEqual([200, 200]);
    expect(positionAt(round, "a", -3)).toEqual([0, 0]);
    expect(positionAt(round, "a", 99)).toEqual([300, 200]);
    expect(positionAt(round, "zzz", 5)).toBeNull();
  });

  it("keeps the dead where they fell", () => {
    const before = dotsAt(round, 10).find((d) => d.id === "b");
    const after = dotsAt(round, 25).find((d) => d.id === "b");
    expect(before).toMatchObject({ alive: true, xy: [1000, 1000] });
    expect(after).toMatchObject({ alive: false, xy: [500, 600] });
  });

  it("normalises over the bounds and formats the clock", () => {
    const b = { min: { x: 0, y: -100 }, max: { x: 200, y: 100 } };
    expect(normalise(b, 100, 0)).toEqual([0.5, 0.5]);
    expect(normalise(null, 1, 1)).toBeNull();
    expect(clock(75)).toBe("1:15");
    expect(clock(-4)).toBe("0:00");
  });

  it("tracks live player HP, armor, and death state over time", () => {
    expect(playerStatusAt(round, "a", 0)).toEqual({ alive: true, hp: 100, armor: 50, deadAt: undefined });
    expect(playerStatusAt(round, "a", 6)).toEqual({ alive: true, hp: 62, armor: 50, deadAt: undefined });
    expect(playerStatusAt(round, "a", 12)).toEqual({ alive: true, hp: 34, armor: 10, deadAt: undefined });
    expect(playerStatusAt(round, "b", 18)).toEqual({ alive: true, hp: 20, armor: 25, deadAt: undefined });
    expect(playerStatusAt(round, "b", 20)).toEqual({ alive: false, hp: 0, armor: 0, deadAt: 20 });
  });

  it("tracks spike carrier, drop, plant countdown, defuse, and explode states", () => {
    expect(spikeStateAt(round, 2)).toMatchObject({ state: "carried", pid: "a" });
    expect(spikeStateAt(round, 7)).toEqual({ state: "dropped", pid: "a", xy: [60, 120] });
    expect(spikeStateAt(round, 10)).toMatchObject({ state: "carried", pid: "a" });
    const planted = spikeStateAt(round, 30);
    expect(planted).toMatchObject({ state: "planted", pid: "a", xy: [500, 500] });
    expect(planted.plantRemaining).toBeCloseTo(40, 2);
    expect(spikeStateAt(round, 42)).toMatchObject({ state: "defused", pid: "b", xy: [502, 502] });
  });

  it("builds recent movement trails bounded by windowSec and death time", () => {
    const aTrail = trailAt(round, "a", 15, 10);
    expect(aTrail).toEqual([
      [50, 100],
      [100, 200],
      [150, 200],
    ]);
    const bTrail = trailAt(round, "b", 25, 10);
    expect(bTrail[bTrail.length - 1]).toEqual([500, 600]);
  });

  it("returns active ability casts within their display window", () => {
    const active = activeCastsAt(round, 9.5, 2.0);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ pid: "a", ability: "tailwind" });
    expect(active[0].progress).toBeCloseTo(0.75, 2);
  });

  it("matches ScoutMap toPixel at default square size and preserves aspect ratio on non-square canvases", () => {
    expect(aspectSafeToPixel("ascent", 0.5, 0.5)).toEqual(toPixel("ascent", 0.5, 0.5));
    const wide = aspectSafeToPixel("ascent", 0.5, 0.5, 1000, 500, 1);
    const narrow = aspectSafeToPixel("ascent", 0.5, 0.5, 500, 1000, 1);
    // Centered square inside 1000x500 starts at x=250, width=500
    expect(wide[0]).toBeGreaterThan(250);
    expect(wide[0]).toBeLessThan(750);
    // Centered square inside 500x1000 starts at y=250, height=500
    expect(narrow[1]).toBeGreaterThan(250);
    expect(narrow[1]).toBeLessThan(750);
  });
});

describe("vlr.gg 2D Replay (minimap space, event snapshots)", () => {
  it("maps vlr.gg minimap pixels onto the radar with the fitted per-map transform", () => {
    // haven fit: sx=1.06, ox=-0.022, sy=1.06, oy=-0.03 (no reorientation)
    const [x, y] = minimapToPixel("haven", 512, 512, 760, 760, 1);
    expect(x).toBeCloseTo((0.5 * 1.06 - 0.022) * 760, 3);
    expect(y).toBeCloseTo((0.5 * 1.06 - 0.03) * 760, 3);
  });

  it("applies the transposed/flipped orientation fitted for abyss", () => {
    // orient 6 = swap axes, then flip v
    const [x, y] = minimapToPixel("abyss", 1024, 0, 1000, 1000, 1);
    // u,v = (1,0) -> swap (0,1) -> flipY (0,0) -> scale/offset ~ (0.004, 0.002)
    expect(x).toBeLessThan(10);
    expect(y).toBeLessThan(10);
  });

  it("falls back to a straight 1024 -> image scale for unfitted maps", () => {
    expect(minimapToPixel("icebox", 256, 768, 760, 760, 1)).toEqual([190, 570]);
  });

  it("holds each event snapshot until the next event instead of interpolating", () => {
    const round = {
      frames_hold: true,
      frames: [
        { t: 40, p: { a: [100, 100] as [number, number] } },
        { t: 60, p: { a: [300, 300] as [number, number], b: [50, 50] as [number, number] } },
      ],
    } as unknown as Parameters<typeof positionAt>[0];
    expect(positionAt(round, "a", 10)).toEqual([100, 100]); // before first event: first snapshot
    expect(positionAt(round, "a", 59)).toEqual([100, 100]); // no gliding between events
    expect(positionAt(round, "a", 60)).toEqual([300, 300]);
    expect(positionAt(round, "b", 45)).toEqual([50, 50]); // first snapshot that has the player
    // short glide into the next snapshot: halfway through the 0.6s window before t=60
    const mid = positionAt(round, "a", 59.7)!;
    expect(mid[0]).toBeCloseTo(200, 5);
    expect(mid[1]).toBeCloseTo(200, 5);
  });
});
