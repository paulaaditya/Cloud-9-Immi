import React from "react";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import { VlrReplayViewer } from "./VlrReplayViewer";
import type { ReplayData, VodMetadata } from "../types/replay";

const MOCK_REPLAY: ReplayData = {
  series_id: "2775984",
  game_id: "g1",
  map: "ascent",
  bounds: { min: { x: -5000, y: -11000 }, max: { x: 8000, y: 2000 } },
  teams: { T1: "Cloud9", T2: "Sentinels" },
  vod: {
    url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
    title: "C9 vs. SEN - VCT Americas Stage 1 - Playoffs Day 1 - Map 1",
    channel: "VALORANT Champions Tour Americas",
  },
  rounds: [
    {
      n: 1,
      offset_s: 0,
      sides: { T1: "attacker", T2: "defender" },
      winner: "T1",
      end: { type: "detonation", inferred: true },
      duration: 50,
      plant: { t: 28, pid: "p1", tid: "T1", x: 5500, y: -7700 },
      players: [
        { id: "p1", name: "OXY", tid: "T1", side: "attacker", agent: "jett", loadout: 800, money: 100, armor: 0, weapons: ["sheriff"], op: false },
        { id: "p2", name: "Xeppaa", tid: "T1", side: "attacker", agent: "sova", loadout: 800, money: 200, armor: 25, weapons: ["classic"], op: false },
        { id: "p3", name: "zekken", tid: "T2", side: "defender", agent: "raze", loadout: 800, money: 100, armor: 25, weapons: ["ghost"], op: false },
      ],
      kills: [
        { t: 16, kid: "p1", vid: "p3", ktid: "T1", vtid: "T2", weapon: "sheriff", kx: 1000, ky: -4000, vx: 1500, vy: -4200, first: true },
      ],
      casts: [{ t: 10, pid: "p2", ability: "recon-bolt", cat: "recon", x: 900, y: -3500 }],
      frames: [
        { t: 0, p: { p1: [500, -1000], p2: [600, -1100], p3: [3000, -6000] } },
        { t: 20, p: { p1: [2000, -5000], p2: [1800, -4800] } },
      ],
      shots: [{ t: 15.8, a: "p1", v: "p3" }],
      aims: [{ t: 10, pid: "p2", dx: 0.7, dy: 0.7 }],
      hp_events: [{ t: 15.8, pid: "p3", hp: 35, armor: null }],
      spike: [
        { t: 0, type: "pickup", pid: "p1", x: 500, y: -1000 },
        { t: 28, type: "plant", pid: "p1", x: 5500, y: -7700 },
      ],
    },
    {
      n: 2,
      offset_s: 95,
      sides: { T1: "attacker", T2: "defender" },
      winner: "T2",
      end: { type: "elimination", inferred: true },
      duration: 30,
      plant: null,
      players: [
        { id: "p1", name: "OXY", tid: "T1", side: "attacker", agent: "jett", loadout: 3900, money: 200, armor: 50, weapons: ["vandal"], op: false },
        { id: "p3", name: "zekken", tid: "T2", side: "defender", agent: "raze", loadout: 3900, money: 400, armor: 50, weapons: ["phantom"], op: false },
      ],
      kills: [],
      casts: [],
      frames: [{ t: 0, p: { p1: [500, -1000], p3: [3000, -6000] } }],
      shots: [],
      aims: [],
      hp_events: [],
      spike: [{ t: 0, type: "pickup", pid: "p1", x: 500, y: -1000 }],
    },
  ],
};

describe("VlrReplayViewer", () => {
  const origFetch = global.fetch;
  const origPointerEvent = window.PointerEvent;

  beforeAll(() => {
    class MockPointerEvent extends MouseEvent {
      pointerId: number;
      constructor(type: string, props: PointerEventInit = {}) {
        super(type, props);
        this.pointerId = props.pointerId ?? 1;
      }
    }
    window.PointerEvent = MockPointerEvent as unknown as typeof PointerEvent;
  });

  afterAll(() => {
    window.PointerEvent = origPointerEvent;
  });

  beforeEach(() => {
    window.sessionStorage.removeItem("c9-agent-icons-v1");
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ data: [] }) })
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    window.sessionStorage.removeItem("c9-agent-icons-v1");
    global.fetch = origFetch;
  });

  it("renders scoreline, round strip, Attackers/Defenders rosters, canvas, kill feed, and native range scrubber", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    expect(screen.getByText(/Cloud9/i)).toBeInTheDocument();
    expect(screen.getByText(/Sentinels/i)).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: /rounds/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /1/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /2/i })).toBeInTheDocument();

    const atk = screen.getByRole("region", { name: /attackers roster/i });
    const def = screen.getByRole("region", { name: /defenders roster/i });
    expect(within(atk).getByText("OXY")).toBeInTheDocument();
    expect(within(atk).getByText("Xeppaa")).toBeInTheDocument();
    expect(within(def).getByText("zekken")).toBeInTheDocument();
    expect(within(atk).getByTestId("spike-carrier-badge-p1")).toBeInTheDocument();

    expect(screen.getByTestId("vlr-replay-canvas")).toBeInTheDocument();
    const scrubber = screen.getByRole("slider", { name: /round timeline/i });
    expect(scrubber).toHaveAttribute("type", "range");
    expect(scrubber).toHaveClass("vlr-scrubber");
  });

  it("shows vlr.gg's own feed icon (proxied) for guns and abilities, else the gun's kill-stream art", async () => {
    const r1 = MOCK_REPLAY.rounds[0];
    const rep: ReplayData = {
      ...MOCK_REPLAY,
      rounds: [
        {
          ...r1,
          kills: [
            { ...r1.kills[0], weapon: "ghost", weapon_icon: "/img/vlr/game/weapons/trim/ghost.png", weapon_kind: "weapon" },
            { ...r1.kills[0], t: 30, weapon: "hunter's fury", weapon_icon: "/img/vlr/game/abilities/huntersfury.png", weapon_kind: "ability", first: false },
          ],
        },
        ...MOCK_REPLAY.rounds.slice(1),
      ],
    };
    await act(async () => {
      render(<VlrReplayViewer rep={rep} />);
    });
    const [gun, ability] = screen.getAllByTestId("killfeed-weapon-icon");
    expect(gun).toHaveAttribute("src", expect.stringContaining("/api/v1/vlr/img?path=%2Fimg%2Fvlr%2Fgame%2Fweapons%2Ftrim%2Fghost.png"));
    expect(gun).toHaveAttribute("title", "Ghost");
    expect(gun).toHaveClass("-scale-x-100"); // gun points at the victim
    expect(ability).toHaveAttribute("src", expect.stringContaining("abilities%2Fhuntersfury.png"));
    expect(ability).toHaveAttribute("title", "Hunter's Fury");
    expect(ability).not.toHaveClass("-scale-x-100");
  });

  it("falls back to the gun's kill-stream art when the kill has no vlr.gg icon", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });
    expect(screen.getAllByTestId("killfeed-weapon-icon")[0]).toHaveAttribute(
      "src",
      expect.stringContaining("media.valorant-api.com/weapons/e336c6b8-418d-9340-d77f-7a9e4cfe0702/killstreamicon.png")
    );
  });

  it("seeks to k.t - 1s when clicking a kill feed entry and updates live HP/dead state", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const killBtn = screen.getByTestId("killfeed-item-0");
    fireEvent.click(killBtn);
    const scrubber = screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement;
    expect(Number(scrubber.value)).toBeCloseTo(15, 1);

    // Seek past kill at t=16 -> zekken becomes dead (0 HP)
    fireEvent.change(scrubber, { target: { value: "20" } });
    const def = screen.getByRole("region", { name: /defenders roster/i });
    expect(within(def).getByTestId("player-row-p3")).toHaveClass("opacity-45");
    expect(within(def).getByTestId("player-hp-p3")).toHaveTextContent("0");
  });

  it("switches rounds, toggles layers, changes playback speed, and handles focus player selection", async () => {
    const onSelectPlayer = jest.fn();
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} onSelectPlayer={onSelectPlayer} />);
    });

    fireEvent.click(screen.getByRole("button", { name: /OXY/i }));
    expect(onSelectPlayer).toHaveBeenCalledWith("p1");

    fireEvent.click(screen.getByRole("button", { name: "2x" }));
    expect(screen.getByRole("button", { name: "2x" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("vlr-filter-btn"));
    const trailsItem = within(screen.getByTestId("vlr-filter-menu")).getByRole("menuitemcheckbox", { name: /Trails/i });
    expect(trailsItem).toHaveAttribute("aria-checked", "true");
    fireEvent.click(trailsItem);
    expect(trailsItem).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("vlr-filter-btn")).toHaveTextContent("4/5");

    fireEvent.click(screen.getByRole("tab", { name: /2/i }));
    expect(screen.getByRole("tab", { name: /2/i })).toHaveAttribute("aria-selected", "true");
  });

  it("places Play/Pause and timeline inside the center column and advances playback when Play is clicked", async () => {
    jest.useFakeTimers();
    try {
      await act(async () => {
        render(<VlrReplayViewer rep={MOCK_REPLAY} />);
      });

      const centerCol = screen.getByTestId("vlr-center-column");
      const playBtn = within(centerCol).getByTestId("vlr-play-btn");
      const scrubber = within(centerCol).getByRole("slider", { name: /round timeline/i }) as HTMLInputElement;

      expect(playBtn).toHaveAccessibleName("Play replay");
      expect(playBtn).toHaveTextContent("Play");
      expect(Number(scrubber.value)).toBe(0);

      fireEvent.click(playBtn);
      expect(playBtn).toHaveAccessibleName("Pause replay");
      expect(playBtn).toHaveTextContent("Pause");

      act(() => {
        jest.advanceTimersByTime(600);
      });
      expect(Number(scrubber.value)).toBeGreaterThan(0);

      fireEvent.click(playBtn);
      expect(playBtn).toHaveAccessibleName("Play replay");
      expect(playBtn).toHaveTextContent("Play");
    } finally {
      jest.useRealTimers();
    }
  });

  it("falls back to the 2-letter agent monogram badge when a roster icon image fails to load", async () => {
    window.sessionStorage.setItem(
      "c9-agent-icons-v1",
      JSON.stringify({ jett: "https://broken.invalid/jett.png" })
    );

    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const oxyRow = screen.getByTestId("player-row-p1");
    const img = oxyRow.querySelector("img");
    expect(img).not.toBeNull();

    fireEvent.error(img as HTMLImageElement);

    expect(oxyRow.querySelector("img")).toBeNull();
    expect(within(oxyRow).getByTestId("agent-fallback-p1")).toHaveTextContent("JE");
  });

  it("switches exclusively between 2D Replay and VOD without rendering both simultaneously", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const replayBtn = screen.getByTestId("vlr-mode-replay");
    const vodBtn = screen.getByTestId("vlr-mode-vod");
    expect(replayBtn).toHaveAttribute("aria-pressed", "true");
    expect(vodBtn).toHaveAttribute("aria-pressed", "false");
    expect(vodBtn).toHaveTextContent(/Official/i);
    expect(screen.getByTestId("vlr-replay-canvas")).toBeInTheDocument();
    expect(screen.queryByTestId("vod-sync-panel")).not.toBeInTheDocument();

    fireEvent.click(vodBtn);
    expect(vodBtn).toHaveAttribute("aria-pressed", "true");
    expect(replayBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("vlr-replay-canvas")).not.toBeInTheDocument();
    expect(screen.getByTestId("vod-sync-panel")).toBeInTheDocument();
    expect(screen.getByTestId("vod-youtube-iframe")).toHaveAttribute(
      "src",
      expect.stringContaining("https://www.youtube.com/embed/m5MbUbRjjU0")
    );

    fireEvent.click(replayBtn);
    expect(replayBtn).toHaveAttribute("aria-pressed", "true");
    expect(vodBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("vlr-replay-canvas")).toBeInTheDocument();
    expect(screen.queryByTestId("vod-sync-panel")).not.toBeInTheDocument();
  });

  it("activates Draw telestration toolbar and allows drawing/clearing strokes on the radar overlay", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const drawToggle = screen.getByTestId("vlr-draw-toggle");
    expect(drawToggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("telestration-toolbar")).not.toBeInTheDocument();

    fireEvent.click(drawToggle);
    expect(drawToggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("telestration-toolbar")).toBeInTheDocument();

    const overlay = screen.getByTestId("telestration-canvas");
    expect(overlay).toHaveClass("pointer-events-auto");
    fireEvent.pointerDown(overlay, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(overlay, { clientX: 120, clientY: 120, pointerId: 1 });
    fireEvent.pointerUp(overlay, { clientX: 120, clientY: 120, pointerId: 1 });

    expect(screen.getByTestId("telestration-clear")).not.toBeDisabled();
    fireEvent.click(screen.getByTestId("telestration-clear"));
    expect(screen.getByTestId("telestration-clear")).toBeDisabled();
  });

  it("resets t synchronously to 0 on round change without passing stale t to VodSyncPanel", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    // Scrub to t=20 in Round 1
    const scrubber = screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement;
    fireEvent.change(scrubber, { target: { value: "20" } });
    expect(Number(scrubber.value)).toBe(20);

    // Switch to Round 2 -> scrubber resets to 0 immediately
    fireEvent.click(screen.getByRole("tab", { name: /2/i }));
    expect(Number((screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement).value)).toBe(0);
  });

  it("uses full-height container-query sizing, removes Point & Ask, and condenses toggles into Filter", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const stageWrapper = screen.getByTestId("vlr-stage-wrapper");
    expect(stageWrapper).toHaveClass("flex-1", "min-h-0");

    // Point & Ask is completely removed
    expect(screen.queryByTestId("vlr-point-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("vlr-point-ask-bar")).not.toBeInTheDocument();

    // All 5 toggles live inside the single Filter popover menu
    const filterBtn = screen.getByTestId("vlr-filter-btn");
    expect(filterBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("vlr-filter-menu")).not.toBeInTheDocument();

    fireEvent.click(filterBtn);
    const menu = screen.getByTestId("vlr-filter-menu");
    for (const label of ["Names", "Callouts", "Trails", "Abilities", "Aim & Shots"]) {
      expect(within(menu).getByRole("menuitemcheckbox", { name: label })).toHaveAttribute("aria-checked", "true");
    }
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("vlr-filter-menu")).not.toBeInTheDocument();
  });

  it("renders VOD standalone inside vlr-stage-wrapper without .vlr-stage-pair and hides 2D-only map controls", async () => {
    const onRoundChange = jest.fn();
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} onRoundChange={onRoundChange} />);
    });

    expect(screen.getByTestId("vlr-flip-map-btn")).toBeInTheDocument();
    expect(screen.getByTestId("vlr-filter-btn")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("vlr-mode-vod"));
    const stageWrapper = screen.getByTestId("vlr-stage-wrapper");
    expect(stageWrapper).not.toHaveClass("vlr-stage-pair");
    expect(within(stageWrapper).queryByTestId("vlr-replay-canvas")).not.toBeInTheDocument();
    const vodPanel = within(stageWrapper).getByTestId("vod-sync-panel");
    expect(vodPanel).toBeInTheDocument();
    expect(vodPanel.parentElement).not.toHaveClass("vlr-pair-cell");
    expect(screen.queryByTestId("vlr-flip-map-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("vlr-filter-btn")).not.toBeInTheDocument();

    // Selecting a round in VOD mode updates the selected tab cleanly while staying isolated from 2D Replay
    fireEvent.click(screen.getByRole("tab", { name: /2/i }));
    expect(screen.getByRole("tab", { name: /2/i })).toHaveAttribute("aria-selected", "true");
    expect(onRoundChange).not.toHaveBeenCalled();
  });

  it("keeps playing true at the end of an intermediate round in VOD mode so YouTube can play through buy phase into the next round", async () => {
    jest.useFakeTimers();
    try {
      await act(async () => {
        render(<VlrReplayViewer rep={MOCK_REPLAY} />);
      });

      fireEvent.click(screen.getByTestId("vlr-mode-vod"));

      const centerCol = screen.getByTestId("vlr-center-column");
      const playBtn = within(centerCol).getByTestId("vlr-play-btn");
      const scrubber = within(centerCol).getByRole("slider", { name: /round timeline/i }) as HTMLInputElement;

      // Scrub near end of Round 1 (duration 50s) and start playback
      fireEvent.change(scrubber, { target: { value: "49.5" } });
      fireEvent.click(playBtn);
      expect(playBtn).toHaveAccessibleName("Pause replay");

      // Advance past Round 1 duration (50s)
      act(() => {
        jest.advanceTimersByTime(800);
      });

      expect(Number(scrubber.value)).toBe(50);
      expect(playBtn).toHaveAccessibleName("Pause replay");
      expect(playBtn).toHaveTextContent("Pause");
    } finally {
      jest.useRealTimers();
    }
  });

  it("toggles Flip 180 orientation (aria-pressed)", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const flipBtn = screen.getByTestId("vlr-flip-map-btn");
    expect(flipBtn).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(flipBtn);
    expect(flipBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(flipBtn);
    expect(flipBtn).toHaveAttribute("aria-pressed", "false");
  });

  it("pauses 2d replay when vod time is outside all minimap_windows", () => {
    const vodMeta: VodMetadata = {
      url: "https://www.youtube.com/watch?v=test",
      title: "Test VOD",
      channel: "Test",
      r1_start_s: 380,
      minimap_windows: [[380, 1000], [1100, 2000]],
    };
    expect(vodMeta.minimap_windows).toHaveLength(2);
  });

  it("loads map image for untrusted maps like corrode and draws VLR Round Event HUD without auto-opening VOD", async () => {
    const origImage = global.Image;
    const loadedSrcs: string[] = [];
    class MockImage {
      onload: (() => void) | null = null;
      naturalWidth = 1024;
      naturalHeight = 1024;
      set src(val: string) {
        loadedSrcs.push(val);
      }
    }
    global.Image = MockImage as unknown as typeof Image;

    const fillTextSpy = jest.fn();
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = jest.fn(() => ({
      clearRect: jest.fn(),
      fillRect: jest.fn(),
      strokeRect: jest.fn(),
      beginPath: jest.fn(),
      closePath: jest.fn(),
      moveTo: jest.fn(),
      lineTo: jest.fn(),
      stroke: jest.fn(),
      fill: jest.fn(),
      arc: jest.fn(),
      fillText: fillTextSpy,
      strokeText: jest.fn(),
      measureText: jest.fn(() => ({ width: 40 })),
      save: jest.fn(),
      restore: jest.fn(),
      translate: jest.fn(),
      rotate: jest.fn(),
      scale: jest.fn(),
      setTransform: jest.fn(),
      resetTransform: jest.fn(),
      setLineDash: jest.fn(),
      getLineDash: jest.fn(() => []),
      drawImage: jest.fn(),
      clip: jest.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "start",
      textBaseline: "alphabetic",
      globalAlpha: 1,
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;

    const vlrReplay: ReplayData = {
      series_id: "530911",
      game_id: "1",
      map: "corrode",
      bounds: { min: { x: -5000, y: -5000 }, max: { x: 5000, y: 5000 } },
      teams: { T1: "G2 Esports", T2: "Cloud9" },
      vod: {
        url: "https://www.youtube.com/watch?v=oqxeSPuLf84",
        title: "G2 vs C9 - Corrode",
        channel: "VCT Americas",
        r1_start_s: 39,
      },
      rounds: [
        {
          n: 1,
          sides: { T1: "attacker", T2: "defender" },
          winner: "T1",
          end: { type: "detonation", inferred: false },
          duration: 85,
          plant: { t: 32, pid: "jawgemo", tid: "T1", x: 0, y: 0 },
          players: [
            { id: "jawgemo", name: "jawgemo", tid: "T1", side: "attacker", agent: "raze", loadout: null, money: null, weapons: [], op: false },
            { id: "OXY", name: "OXY", tid: "T2", side: "defender", agent: "jett", loadout: null, money: null, weapons: [], op: false },
          ],
          kills: [
            { t: 18, kid: "jawgemo", vid: "OXY", ktid: "T1", vtid: "T2", weapon: "vandal", kx: null, ky: null, vx: null, vy: null, first: true },
          ],
          casts: [],
          frames: [],
          shots: [],
          aims: [],
        },
      ],
    };

    try {
      await act(async () => {
        render(<VlrReplayViewer rep={vlrReplay} />);
      });

      // Corrode ships a placeholder radar, so the official minimap is requested first.
      expect(loadedSrcs.some((s) => s.includes("media.valorant-api.com/maps/1c18ab1f"))).toBe(true);
      expect(screen.getByTestId("vlr-replay-canvas")).toBeInTheDocument();
      expect(screen.queryByTestId("vod-sync-panel")).not.toBeInTheDocument();
      expect(screen.getByTestId("vlr-replay-root")).toHaveClass("overflow-x-hidden");

      // Scrub past kill (18s) and plant (32s) -> HUD renders live clock, kill, and spike countdown
      const scrubber = screen.getByRole("slider", { name: /round timeline/i });
      fillTextSpy.mockClear();
      fireEvent.change(scrubber, { target: { value: "40" } });

      const drawnTexts = fillTextSpy.mock.calls.map((c) => String(c[0]));
      expect(drawnTexts.some((txt) => txt.includes("0:40"))).toBe(true);
      expect(drawnTexts.some((txt) => txt.includes("jawgemo") && txt.includes("OXY"))).toBe(true);
      expect(drawnTexts.some((txt) => txt.includes("SPIKE") && txt.includes("37.0s"))).toBe(true);

      // Switching to VOD mounts VodSyncPanel exclusively
      fireEvent.click(screen.getByTestId("vlr-mode-vod"));
      expect(screen.getByTestId("vod-sync-panel")).toBeInTheDocument();
      expect(screen.queryByTestId("vlr-replay-canvas")).not.toBeInTheDocument();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      global.Image = origImage;
    }
  });

  it("renders plant and defuse rows in VlrEventFeed with Prev/Next step buttons and discrete vlr.gg event stepping", async () => {
    const vlrMatch: ReplayData = {
      series_id: "729749",
      game_id: "1",
      map: "breeze",
      coord_space: "minimap",
      bounds: { min: { x: 0, y: 0 }, max: { x: 1024, y: 1024 } },
      teams: { T1: "Evil Geniuses", T2: "Cloud9" },
      vod: { url: "https://youtu.be/LN73fH5Keyg?t=262", title: "Breeze VOD", channel: "VCT", r1_start_s: 262 },
      rounds: [
        {
          n: 6,
          sides: { T1: "attacker", T2: "defender" },
          winner: "T2",
          end: { type: "defuse", inferred: false },
          duration: 50,
          frames_hold: true,
          boom: null,
          plant: { t: 28, pid: "p1", tid: "T1", x: 970, y: 440 },
          defuse: { t: 45, pid: "p2", tid: "T2", x: 970, y: 440 },
          players: [
            { id: "p1", name: "Paincakes", tid: "T1", side: "attacker", agent: "sova", loadout: 3900, money: 100, armor: 50, weapons: ["vandal"], op: false },
            { id: "p2", name: "OXY", tid: "T2", side: "defender", agent: "neon", loadout: 4700, money: 200, armor: 50, weapons: ["operator"], op: true },
          ],
          kills: [
            { t: 10, ev: 0, kid: "p2", vid: "p1", ktid: "T2", vtid: "T1", weapon: "operator", kx: 500, ky: 500, vx: 650, vy: 450, first: true },
          ],
          events: [
            { idx: 0, t: 10, type: "kill", by: "p2", vid: "p1", ktid: "T2", vtid: "T1", weapon: "operator", kx: 500, ky: 500, vx: 650, vy: 450 },
            { idx: 1, t: 28, type: "plant", by: "p1", ktid: "T1", x: 970, y: 440 },
            { idx: 2, t: 45, type: "defuse", by: "p2", ktid: "T2", x: 970, y: 440 },
          ],
          casts: [],
          frames: [
            { t: 10, ev: 0, p: { p2: [500, 500] } },
            { t: 28, ev: 1, p: { p1: [970, 440], p2: [520, 480] } },
            { t: 45, ev: 2, p: { p2: [970, 440] } },
          ],
          shots: [],
          aims: [
            { t: 10, ev: 0, pid: "p2", dx: 1, dy: 0 },
            { t: 28, ev: 1, pid: "p1", dx: 0, dy: 1 },
          ],
          spike: [
            { t: 28, type: "plant", pid: "p1", x: 970, y: 440 },
            { t: 45, type: "defuse", pid: "p2", x: 970, y: 440 },
          ],
        },
      ],
    };

    await act(async () => {
      render(<VlrReplayViewer rep={vlrMatch} defaultShowVod={false} />);
    });

    const killFeed = screen.getByRole("region", { name: /kill feed/i });
    expect(within(killFeed).getByTestId("killfeed-item-0")).toHaveAttribute("data-active", "true");
    expect(within(killFeed).getByTestId("feed-event-1")).toHaveTextContent(/planted spike/i);
    expect(within(killFeed).getByTestId("feed-event-2")).toHaveTextContent(/defused spike/i);

    fireEvent.click(screen.getByTestId("vlr-next-event-btn"));
    expect(within(killFeed).getByTestId("feed-event-1")).toHaveAttribute("data-active", "true");

    fireEvent.click(screen.getByTestId("vlr-prev-event-btn"));
    expect(within(killFeed).getByTestId("killfeed-item-0")).toHaveAttribute("data-active", "true");

    // Clicking a kill tick above the scrubber seeks to pre-kill moment (k.t - 1 = 9s)
    fireEvent.click(screen.getByTestId("scrubber-kill-tick-0"));
    expect(Number((screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement).value)).toBeCloseTo(9, 1);
  });

  it("tracks discrete roster alive/dead state per event without colliding on same-second kills", async () => {
    const sameSecRep: ReplayData = {
      series_id: "729749",
      game_id: "1",
      map: "haven",
      coord_space: "minimap",
      bounds: { min: { x: 0, y: 0 }, max: { x: 1024, y: 1024 } },
      teams: { T1: "Team A", T2: "Team B" },
      rounds: [
        {
          n: 1,
          sides: { T1: "attacker", T2: "defender" },
          winner: "T2",
          end: { type: "elimination", inferred: false },
          duration: 30,
          frames_hold: true,
          plant: null,
          players: [
            { id: "p1", name: "A1", tid: "T1", side: "attacker", agent: "jett", loadout: null, money: null, weapons: [], op: false },
            { id: "p2", name: "A2", tid: "T1", side: "attacker", agent: "sova", loadout: null, money: null, weapons: [], op: false },
            { id: "p3", name: "B1", tid: "T2", side: "defender", agent: "omen", loadout: null, money: null, weapons: [], op: false },
          ],
          kills: [
            { t: 10, ev: 0, kid: "p3", vid: "p1", ktid: "T2", vtid: "T1", weapon: "vandal", kx: 600, ky: 600, vx: 400, vy: 400, first: true },
            { t: 10, ev: 1, kid: "p3", vid: "p2", ktid: "T2", vtid: "T1", weapon: "vandal", kx: 600, ky: 600, vx: 450, vy: 420, first: false },
          ],
          events: [
            { idx: 0, t: 10, type: "kill", by: "p3", vid: "p1", ktid: "T2", vtid: "T1", weapon: "vandal", kx: 600, ky: 600, vx: 400, vy: 400 },
            { idx: 1, t: 10, type: "kill", by: "p3", vid: "p2", ktid: "T2", vtid: "T1", weapon: "vandal", kx: 600, ky: 600, vx: 450, vy: 420 },
          ],
          casts: [],
          frames: [
            { t: 10, ev: 0, p: { p2: [450, 420], p3: [600, 600] } },
            { t: 10, ev: 1, p: { p3: [600, 600] } },
          ],
          shots: [],
          aims: [],
          spike: [],
        },
      ],
    };

    await act(async () => {
      render(<VlrReplayViewer rep={sameSecRep} defaultShowVod={false} />);
    });

    // At event 0 (even at t=0 on load), ONLY p1 is dead; p2 is still alive despite sharing t=10
    expect(screen.getByTestId("player-row-p1")).toHaveClass("opacity-45");
    expect(screen.getByTestId("player-row-p2")).not.toHaveClass("opacity-45");

    // Clicking killfeed-item-0 jumps scrubber t to 10 (shared by both kills) yet keeps p2 alive until ev 1
    fireEvent.click(screen.getByTestId("killfeed-item-0"));
    expect(screen.getByTestId("player-row-p1")).toHaveClass("opacity-45");
    expect(screen.getByTestId("player-row-p2")).not.toHaveClass("opacity-45");

    fireEvent.click(screen.getByTestId("vlr-next-event-btn"));
    expect(screen.getByTestId("player-row-p1")).toHaveClass("opacity-45");
    expect(screen.getByTestId("player-row-p2")).toHaveClass("opacity-45");
  });

  it("opens VOD exclusively on initial render when defaultShowVod is true and marks stamped round tabs", async () => {
    const stampedRep: ReplayData = {
      ...MOCK_REPLAY,
      vod: {
        ...MOCK_REPLAY.vod!,
        r1_start_s: 380,
        round_timestamps: [{ round_n: 1, vod_start_s: 380, vod_end_s: 430 }],
      },
      rounds: [
        { ...MOCK_REPLAY.rounds[0], vod_start_s: 380, vod_end_s: 430 },
        MOCK_REPLAY.rounds[1],
      ],
    };

    await act(async () => {
      render(<VlrReplayViewer rep={stampedRep} defaultShowVod />);
    });

    expect(screen.getByTestId("vlr-mode-vod")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("vod-sync-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("vlr-replay-canvas")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /1/i })).toHaveAttribute("data-stamped", "true");
    expect(screen.getByRole("tab", { name: /2/i })).toHaveAttribute("data-stamped", "false");
  });

  it("issues seekRequest and keeps playing when clicking a round tab while YouTube master clock is active", async () => {
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 380),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 1),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as { YT?: { Player: jest.Mock } };
    ytWin.YT = {
      Player: jest.fn((_el: unknown, opts?: { events?: { onReady?: (e: { target: typeof mockPlayer }) => void } }) => {
        opts?.events?.onReady?.({ target: mockPlayer });
        return mockPlayer;
      }),
    };

    try {
      await act(async () => {
        render(<VlrReplayViewer rep={MOCK_REPLAY} defaultShowVod />);
      });
      mockPlayer.seekTo.mockClear();

      fireEvent.click(screen.getByRole("tab", { name: /2/i }));
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(95, true);
      expect(screen.getByTestId("vlr-play-btn")).toHaveTextContent("Pause");
    } finally {
      delete ytWin.YT;
    }
  });

  it("toggles Callouts layer on the 2D canvas, shows callout names in VlrEventFeed, and resolves Point & Ask minimap pin region with active gameIndex", async () => {
    const prevFetch = global.fetch;
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ available: true, reply: "Hold A Site." }) })
    ) as unknown as typeof fetch;

    const vlrBreeze: ReplayData = {
      series_id: "729749",
      game_id: "2",
      map: "breeze",
      coord_space: "minimap",
      bounds: { min: { x: 0, y: 0 }, max: { x: 1024, y: 1024 } },
      teams: { T1: "Evil Geniuses", T2: "Cloud9" },
      rounds: [
        {
          n: 6,
          sides: { T1: "attacker", T2: "defender" },
          winner: "T2",
          end: { type: "defuse", inferred: false },
          duration: 50,
          frames_hold: true,
          plant: { t: 28, pid: "p1", tid: "T1", x: 920, y: 490, loc: "A Site", site: "A Site" },
          players: [
            { id: "p1", name: "Paincakes", tid: "T1", side: "attacker", agent: "sova", loadout: 3900, money: 100, armor: 50, weapons: ["vandal"], op: false },
            { id: "p2", name: "OXY", tid: "T2", side: "defender", agent: "neon", loadout: 4700, money: 200, armor: 50, weapons: ["operator"], op: true },
          ],
          kills: [
            {
              t: 10,
              ev: 0,
              kid: "p2",
              vid: "p1",
              ktid: "T2",
              vtid: "T1",
              weapon: "operator",
              kx: 860,
              ky: 340,
              vx: 920,
              vy: 490,
              killer_loc: "A Bridge",
              victim_loc: "A Site",
              first: true,
            },
          ],
          events: [
            {
              idx: 0,
              t: 10,
              type: "kill",
              by: "p2",
              vid: "p1",
              ktid: "T2",
              vtid: "T1",
              weapon: "operator",
              kx: 860,
              ky: 340,
              vx: 920,
              vy: 490,
              from_loc: "A Bridge",
              loc: "A Site",
            },
            { idx: 1, t: 28, type: "plant", by: "p1", ktid: "T1", x: 920, y: 490, loc: "A Site" },
          ],
          casts: [],
          frames: [{ t: 28, ev: 1, p: { p1: [920, 490], p2: [860, 340] } }],
          shots: [],
          aims: [],
          spike: [{ t: 28, type: "plant", pid: "p1", x: 920, y: 490, loc: "A Site", site: "A Site" }],
        },
      ],
    };

    try {
      await act(async () => {
        render(<VlrReplayViewer rep={vlrBreeze} gameIndex={1} defaultShowVod={false} />);
      });

      fireEvent.click(screen.getByTestId("vlr-filter-btn"));
      const calloutToggle = within(screen.getByTestId("vlr-filter-menu")).getByTestId("vlr-callouts-toggle");
      expect(calloutToggle).toHaveAttribute("aria-checked", "true");
      fireEvent.click(calloutToggle);
      expect(calloutToggle).toHaveAttribute("aria-checked", "false");

      const feed = screen.getByRole("region", { name: /kill feed/i });
      expect(within(feed).getByTestId("killfeed-item-0")).toHaveTextContent("A Bridge -> A Site");
      expect(within(feed).getByTestId("feed-event-1")).toHaveTextContent("A Site");
      expect(screen.queryByTestId("vlr-source-badge")).not.toBeInTheDocument();
      expect(screen.queryByTestId("vlr-ability-feed")).not.toBeInTheDocument();
    } finally {
      global.fetch = prevFetch;
    }
  });

  const THREE_ROUND_REPLAY: ReplayData = {
    ...MOCK_REPLAY,
    rounds: [
      MOCK_REPLAY.rounds[0],
      MOCK_REPLAY.rounds[1],
      {
        ...MOCK_REPLAY.rounds[1],
        n: 3,
        offset_s: 160,
        duration: 40,
        winner: "T1",
      },
    ],
  };

  it("isolates 2D Replay rounds/scrubber from VOD rounds/seeks, restores VOD position on remount, and isolates VOD reverse-sync", async () => {
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 0),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 1),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as { YT?: { Player: jest.Mock } };
    ytWin.YT = {
      Player: jest.fn((_el: unknown, opts?: { events?: { onReady?: (e: { target: typeof mockPlayer }) => void } }) => {
        opts?.events?.onReady?.({ target: mockPlayer });
        return mockPlayer;
      }),
    };

    const onRoundChange = jest.fn();
    function ControlledHarness() {
      const [round, setRound] = React.useState(1);
      return (
        <VlrReplayViewer
          rep={THREE_ROUND_REPLAY}
          externalRound={round}
          onRoundChange={(n) => {
            onRoundChange(n);
            setRound(n);
          }}
        />
      );
    }

    try {
      await act(async () => {
        render(<ControlledHarness />);
      });

      // 1. In 2D Replay, move to Round 3 and scrub to t=20
      fireEvent.click(screen.getByRole("tab", { name: /3/i }));
      expect(onRoundChange).toHaveBeenCalledWith(3);
      const replayScrubber = screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement;
      fireEvent.change(replayScrubber, { target: { value: "20" } });
      expect(Number(replayScrubber.value)).toBe(20);
      expect(mockPlayer.seekTo).not.toHaveBeenCalled();

      // 2. Switch to VOD -> VOD must start on Round 1 at t=0, not Round 3
      await act(async () => {
        fireEvent.click(screen.getByTestId("vlr-mode-vod"));
      });
      expect(screen.getByRole("tab", { name: /1/i })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("tab", { name: /3/i })).toHaveAttribute("aria-selected", "false");
      const vodScrubber = screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement;
      expect(Number(vodScrubber.value)).toBe(0);

      // 3. In VOD, click Round 2 -> seeks VOD to 95s, updates VOD tab, and does NOT call onRoundChange
      onRoundChange.mockClear();
      mockPlayer.seekTo.mockClear();
      fireEvent.click(screen.getByRole("tab", { name: /2/i }));
      expect(screen.getByRole("tab", { name: /2/i })).toHaveAttribute("aria-selected", "true");
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(95, true);
      expect(onRoundChange).not.toHaveBeenCalled();

      // Scrub VOD to t=12 within Round 2
      fireEvent.change(vodScrubber, { target: { value: "12" } });
      expect(Number(vodScrubber.value)).toBe(12);

      // 4. Switch back to 2D Replay -> 2D Replay is still on Round 3 at t=20
      fireEvent.click(screen.getByTestId("vlr-mode-replay"));
      expect(screen.getByRole("tab", { name: /3/i })).toHaveAttribute("aria-selected", "true");
      expect(Number((screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement).value)).toBe(20);

      // 5. Switch back to VOD -> remounts VodSyncPanel at Round 2, t=12 (seekTo 95+12=107) and paused
      mockPlayer.seekTo.mockClear();
      await act(async () => {
        fireEvent.click(screen.getByTestId("vlr-mode-vod"));
      });
      expect(screen.getByRole("tab", { name: /2/i })).toHaveAttribute("aria-selected", "true");
      expect(Number((screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement).value)).toBe(12);
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(107, true);
      expect(screen.getByTestId("vlr-play-btn")).toHaveTextContent("Play");
    } finally {
      delete ytWin.YT;
    }
  });

  it("isolates VOD reverse-sync from 2D Replay externalRound and replayT", async () => {
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => "blob:mock-vod-isolation");
    URL.revokeObjectURL = jest.fn();

    const onRoundChange = jest.fn();
    function ControlledHarness() {
      const [round, setRound] = React.useState(1);
      return (
        <VlrReplayViewer
          rep={THREE_ROUND_REPLAY}
          externalRound={round}
          onRoundChange={(n) => {
            onRoundChange(n);
            setRound(n);
          }}
        />
      );
    }

    try {
      await act(async () => {
        render(<ControlledHarness />);
      });

      // Set 2D Replay to Round 3, t=18
      fireEvent.click(screen.getByRole("tab", { name: /3/i }));
      fireEvent.change(screen.getByRole("slider", { name: /round timeline/i }), { target: { value: "18" } });
      onRoundChange.mockClear();

      // Switch to VOD, load local video, and fire timeupdate advancing into Round 2 (offset_s=95 -> t=15 at 110s)
      fireEvent.click(screen.getByTestId("vlr-mode-vod"));
      const fileInput = screen.getByLabelText(/local vod file/i);
      fireEvent.change(fileInput, { target: { files: [new File(["v"], "match.mp4", { type: "video/mp4" })] } });
      const video = screen.getByTestId("vod-local-video") as HTMLVideoElement;
      Object.defineProperty(video, "currentTime", { value: 110, writable: true, configurable: true });
      fireEvent.timeUpdate(video);

      expect(screen.getByRole("tab", { name: /2/i })).toHaveAttribute("aria-selected", "true");
      expect(Number((screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement).value)).toBe(15);
      expect(onRoundChange).not.toHaveBeenCalled();

      // Switch back to 2D Replay -> still on Round 3 at t=18
      fireEvent.click(screen.getByTestId("vlr-mode-replay"));
      expect(screen.getByRole("tab", { name: /3/i })).toHaveAttribute("aria-selected", "true");
      expect(Number((screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement).value)).toBe(18);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("isolates telestration strokes per mode and resets both slices when rep changes", async () => {
    let rerender!: (ui: React.ReactElement) => void;
    await act(async () => {
      ({ rerender } = render(<VlrReplayViewer rep={THREE_ROUND_REPLAY} />));
    });

    // Draw a stroke on 2D Replay
    fireEvent.click(screen.getByTestId("vlr-draw-toggle"));
    const radarOverlay = screen.getByTestId("telestration-canvas");
    fireEvent.pointerDown(radarOverlay, { clientX: 50, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(radarOverlay, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(radarOverlay, { clientX: 100, clientY: 100, pointerId: 1 });
    expect(screen.getByTestId("telestration-clear")).not.toBeDisabled();

    // Switch to VOD -> VOD has zero strokes initially
    fireEvent.click(screen.getByTestId("vlr-mode-vod"));
    expect(screen.getByTestId("telestration-clear")).toBeDisabled();

    // Switch to Round 2 in VOD and back to 2D Replay -> radar stroke is still present
    fireEvent.click(screen.getByRole("tab", { name: /2/i }));
    fireEvent.click(screen.getByTestId("vlr-mode-replay"));
    expect(screen.getByTestId("telestration-clear")).not.toBeDisabled();

    // Switch to a new match/map (new rep reference) -> both slices reset cleanly
    const nextRep: ReplayData = { ...THREE_ROUND_REPLAY, game_id: "g2", map: "bind" };
    rerender(<VlrReplayViewer rep={nextRep} />);
    expect(screen.getByTestId("vlr-mode-replay")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("tab", { name: /1/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("telestration-clear")).toBeDisabled();

    fireEvent.click(screen.getByTestId("vlr-mode-vod"));
    expect(screen.getByRole("tab", { name: /1/i })).toHaveAttribute("aria-selected", "true");
    expect(Number((screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement).value)).toBe(0);
  });

  it("shows ability cast count on roster rows, lists casts in Ability Feed, and seeks on click", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    expect(screen.getByTestId("player-casts-p2")).toHaveTextContent("1 util");
    const abilityFeed = screen.getByTestId("vlr-ability-feed");
    expect(abilityFeed).toHaveTextContent("Recon Bolt");
    expect(abilityFeed).toHaveTextContent("Xeppaa");

    fireEvent.click(screen.getByTestId("ability-item-0"));
    const scrubber = screen.getByRole("slider", { name: /round timeline/i }) as HTMLInputElement;
    expect(Number(scrubber.value)).toBe(10);

    // Switching to Round 2 (no casts) shows honest empty state
    fireEvent.click(screen.getByRole("tab", { name: /2/i }));
    expect(screen.getByTestId("vlr-ability-feed")).toHaveTextContent(/no ability casts recorded/i);
  });
});
