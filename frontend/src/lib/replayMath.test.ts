import {
  activeCastsAt,
  aspectSafeToPixel,
  buildRoundFeedEvents,
  clock,
  dotsAt,
  eventIndexAtTime,
  minimapToPixel,
  normalise,
  playerStatusAt,
  positionAt,
  snapshotStateAtEvent,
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
    expect(minimapToPixel("unknown_map", 256, 768, 760, 760, 1)).toEqual([190, 570]);
  });

  it("applies fitted transforms for corrode, fracture, icebox, and summit", () => {
    // corrode has orient 6 (swap axes + flip v)
    const [cx, cy] = minimapToPixel("corrode", 1024, 0, 1000, 1000, 1);
    expect(cx).toBeLessThan(10);
    expect(cy).toBeLessThan(10);

    // fracture has sx=1.074, ox=-0.004
    const [fx] = minimapToPixel("fracture", 512, 512, 1000, 1000, 1);
    expect(fx).toBeCloseTo((0.5 * 1.074 - 0.004) * 1000, 1);
  });

  it("handles spike events emitted with kind instead of type (vlr.gg logs_scraper format)", () => {
    const vlrRound = {
      n: 6,
      sides: { T1: "attacker", T2: "defender" },
      winner: "T2",
      end: { type: "elimination", inferred: false },
      duration: 76,
      plant: { t: 28, pid: "p1", tid: "T1", x: 973.8, y: 438.8 },
      players: [],
      kills: [],
      casts: [],
      frames: [],
      shots: [],
      aims: [],
      spike: [{ t: 28, kind: "plant", pid: "p1", x: 973.8, y: 438.8 }],
    } as unknown as ReplayRound;

    const st = spikeStateAt(vlrRound, 35);
    expect(st.state).toBe("planted");
    expect(st.xy).toEqual([973.8, 438.8]);
    expect(st.plantRemaining).toBeCloseTo(38, 2);
  });

  it("builds chronological kill/plant/defuse feed and renders discrete snapshots without duplicate-t collisions", () => {
    const vlrRound = {
      n: 14,
      sides: { T1: "attacker", T2: "defender" },
      winner: "T1",
      end: { type: "detonation", inferred: false },
      duration: 86,
      boom: 1,
      plant: { t: 40, pid: "p1", tid: "T1", x: 500, y: 500 },
      players: [
        { id: "p1", name: "A1", tid: "T1", side: "attacker", agent: "jett", loadout: null, money: null, weapons: [], op: false },
        { id: "p2", name: "B1", tid: "T2", side: "defender", agent: "omen", loadout: null, money: null, weapons: [], op: false },
        { id: "p3", name: "B2", tid: "T2", side: "defender", agent: "sova", loadout: null, money: null, weapons: [], op: false },
      ],
      kills: [
        { t: 86, ev: 1, kid: "p2", vid: "p1", ktid: "T2", vtid: "T1", weapon: "vandal", kx: 600, ky: 600, vx: 505, vy: 505, first: true },
        { t: 86, ev: 2, kid: "p1", vid: "p3", ktid: "T1", vtid: "T2", weapon: "vandal", kx: 500, ky: 500, vx: 620, vy: 620, first: false },
      ],
      events: [
        { idx: 0, t: 40, type: "plant", by: "p1", ktid: "T1", x: 500, y: 500 },
        { idx: 1, t: 86, type: "kill", by: "p2", vid: "p1", ktid: "T2", vtid: "T1", weapon: "vandal", kx: 600, ky: 600, vx: 505, vy: 505 },
        { idx: 2, t: 86, type: "kill", by: "p1", vid: "p3", ktid: "T1", vtid: "T2", weapon: "vandal", kx: 500, ky: 500, vx: 620, vy: 620 },
      ],
      casts: [],
      frames: [
        { t: 40, ev: 0, p: { p1: [500, 500], p2: [600, 600], p3: [620, 620] } },
        { t: 86, ev: 1, p: { p2: [600, 600], p3: [620, 620] } },
        { t: 86, ev: 2, p: { p2: [605, 605] } },
      ],
      shots: [],
      aims: [
        { t: 40, ev: 0, pid: "p1", dx: 1, dy: 0 },
        { t: 86, ev: 1, pid: "p2", dx: -1, dy: 0 },
        { t: 86, ev: 2, pid: "p2", dx: 0, dy: 1 },
      ],
    } as unknown as ReplayRound;

    const feed = buildRoundFeedEvents(vlrRound);
    expect(feed.map((e) => [e.idx, e.type, e.t])).toEqual([
      [0, "plant", 40],
      [1, "kill", 86],
      [2, "kill", 86],
    ]);
    expect(eventIndexAtTime(vlrRound, 0)).toBe(0);
    expect(eventIndexAtTime(vlrRound, 86)).toBe(2);

    const s0 = snapshotStateAtEvent(vlrRound, 0);
    expect(s0.spike).toMatchObject({ state: "planted", ghosted: false });
    expect(s0.living.find((l) => l.id === "p1")?.isActor).toBe(true);

    // At ev 1 (boom=1): spike is ghosted/exploded, only ev=1 aim (dx:-1,dy:0) is attached, p1 is currentVictim
    const s1 = snapshotStateAtEvent(vlrRound, 1);
    expect(s1.spike.ghosted).toBe(true);
    expect(s1.currentVictim).toMatchObject({ id: "p1", xy: [505, 505] });
    expect(s1.living.find((l) => l.id === "p2")?.aim).toEqual({ dx: -1, dy: 0 });
    expect(s1.priorDeaths).toEqual([]);

    // At ev 2: p1 becomes priorDeath ghost X, p3 becomes currentVictim
    const s2 = snapshotStateAtEvent(vlrRound, 2);
    expect(s2.priorDeaths).toEqual([{ id: "p1", xy: [505, 505], tid: "T1" }]);
    expect(s2.currentVictim).toMatchObject({ id: "p3", xy: [620, 620] });
    expect(s2.living.find((l) => l.id === "p2")?.aim).toEqual({ dx: 0, dy: 1 });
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
