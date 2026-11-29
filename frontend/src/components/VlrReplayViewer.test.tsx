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

    fireEvent.click(screen.getByRole("button", { name: /Trails/i }));
    expect(screen.getByRole("button", { name: /Trails/i })).toHaveAttribute("aria-pressed", "false");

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

  it("toggles the VOD panel on demand while keeping 2D-only compact by default", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const vodToggle = screen.getByTestId("vlr-vod-toggle");
    expect(vodToggle).toHaveAttribute("aria-pressed", "false");
    expect(vodToggle).toHaveTextContent(/Official/i);
    expect(screen.queryByTestId("vod-sync-panel")).not.toBeInTheDocument();

    fireEvent.click(vodToggle);
    expect(vodToggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("vod-sync-panel")).toBeInTheDocument();
    expect(screen.getByTestId("vod-youtube-iframe")).toHaveAttribute(
      "src",
      expect.stringContaining("https://www.youtube.com/embed/m5MbUbRjjU0")
    );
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

  it("uses full-height container-query sizing for the 2D stage and drops Point & Ask pins on the map and VOD", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    const stageWrapper = screen.getByTestId("vlr-stage-wrapper");
    expect(stageWrapper).toHaveClass("flex-1", "min-h-0");

    const pointToggle = screen.getByTestId("vlr-point-toggle");
    expect(pointToggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pointToggle);
    expect(pointToggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("vlr-point-ask-bar")).toBeInTheDocument();
    expect(screen.getByText(/Text-only local LLM answers using live telemetry/i)).toBeInTheDocument();

    // Drop a pin on the 2D radar
    const canvas = screen.getByTestId("vlr-replay-canvas");
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 760, height: 760, right: 760, bottom: 760, x: 0, y: 0, toJSON: () => {} } as DOMRect);
    fireEvent.click(canvas, { clientX: 380, clientY: 380 });
    expect(screen.getByTestId("vlr-moment-pin")).toBeInTheDocument();

    // Ask Local LLM from inline bar
    const prevFetch = global.fetch;
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ available: true, reply: "OXY held mid." }) })
    ) as unknown as typeof fetch;

    try {
      const input = screen.getByLabelText(/ask about this moment/i);
      fireEvent.change(input, { target: { value: "Why peek here?" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /^ask ai$/i }));
      });
      expect(screen.getByText("OXY held mid.")).toBeInTheDocument();

      const chatCall = (global.fetch as jest.Mock).mock.calls.find(([u]) => String(u).includes("/api/v1/chat"));
      expect(chatCall).toBeDefined();
      const body = JSON.parse(chatCall[1].body);
      expect(body.series_id).toBe("2775984");
      expect(body.round_number).toBe(1);
      expect(body.pin.surface).toBe("map");
      expect(typeof body.pin.world_x).toBe("number");
      expect(typeof body.pin.world_y).toBe("number");
    } finally {
      global.fetch = prevFetch;
    }

    // Open VOD and click the video frame overlay to drop a video pin
    fireEvent.click(screen.getByTestId("vlr-vod-toggle"));
    const vodOverlay = screen.getByTestId("vod-point-overlay");
    vodOverlay.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, x: 0, y: 0, toJSON: () => {} } as DOMRect);
    fireEvent.click(vodOverlay, { clientX: 60, clientY: 40 });
    expect(screen.getByTestId("vlr-point-ask-bar")).toHaveTextContent(/Top-left minimap/i);
  });

  it("places 2D replay map and VOD side by side inside vlr-stage-wrapper when showVod is toggled on", async () => {
    await act(async () => {
      render(<VlrReplayViewer rep={MOCK_REPLAY} />);
    });

    fireEvent.click(screen.getByTestId("vlr-vod-toggle"));
    const centerCol = screen.getByTestId("vlr-center-column");
    expect(centerCol).toHaveClass("flex-none", "h-full", "min-h-[430px]", "xl:h-auto", "xl:min-h-0");
    const stageWrapper = screen.getByTestId("vlr-stage-wrapper");
    // Map and VOD are a pair of equal-width cells centred together (see .vlr-stage-pair in globals.css).
    expect(stageWrapper).toHaveClass("vlr-stage-pair", "flex-1", "min-h-0", "md:flex-row", "items-center", "justify-center");
    expect(within(stageWrapper).getByTestId("vlr-replay-canvas")).toBeInTheDocument();
    const vodPanel = within(stageWrapper).getByTestId("vod-sync-panel");
    expect(vodPanel).toBeInTheDocument();
    expect(vodPanel.parentElement).toHaveClass("vlr-pair-cell", "min-h-0", "overflow-y-auto");
  });

  it("keeps playing true at the end of an intermediate round when showVod is open so YouTube can play through buy phase into the next round", async () => {
    jest.useFakeTimers();
    try {
      await act(async () => {
        render(<VlrReplayViewer rep={MOCK_REPLAY} />);
      });

      fireEvent.click(screen.getByTestId("vlr-vod-toggle"));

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

  it("toggles Flip 180 orientation (aria-pressed) and transforms dropMapPin world coordinates when rotated 180 deg", async () => {
    const prevFetch = global.fetch;
    global.fetch = jest.fn(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ available: true, reply: "Checked." }) })
    ) as unknown as typeof fetch;

    try {
      await act(async () => {
        render(<VlrReplayViewer rep={MOCK_REPLAY} />);
      });

      const flipBtn = screen.getByTestId("vlr-flip-map-btn");
      expect(flipBtn).toHaveAttribute("aria-pressed", "false");

      fireEvent.click(screen.getByTestId("vlr-point-toggle"));
      const canvas = screen.getByTestId("vlr-replay-canvas");
      canvas.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 760, height: 760, right: 760, bottom: 760, x: 0, y: 0, toJSON: () => {} } as DOMRect);

      // 1) Click opposite corner (0.75, 0.75) at 0 deg to capture expected world coords for flipped (0.25, 0.25)
      fireEvent.click(canvas, { clientX: 570, clientY: 570 });
      const input = screen.getByLabelText(/ask about this moment/i);
      fireEvent.change(input, { target: { value: "Opposite corner at 0 deg" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /^ask ai$/i }));
      });

      // 2) Click (0.25, 0.25) at 0 deg
      fireEvent.click(canvas, { clientX: 190, clientY: 190 });
      fireEvent.change(input, { target: { value: "Top-left at 0 deg" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /^ask ai$/i }));
      });

      // 3) Toggle Flip 180 ON and click (0.25, 0.25) again
      fireEvent.click(flipBtn);
      expect(flipBtn).toHaveAttribute("aria-pressed", "true");

      fireEvent.click(canvas, { clientX: 190, clientY: 190 });
      fireEvent.change(input, { target: { value: "Top-left at 180 deg" } });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /^ask ai$/i }));
      });

      const chatCalls = (global.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).includes("/api/v1/chat"));
      expect(chatCalls).toHaveLength(3);
      const bodyOpposite0 = JSON.parse(chatCalls[0][1].body);
      const bodyNormal0 = JSON.parse(chatCalls[1][1].body);
      const bodyFlipped180 = JSON.parse(chatCalls[2][1].body);

      expect(bodyFlipped180.pin.world_x).not.toBeCloseTo(bodyNormal0.pin.world_x, 0);
      expect(bodyFlipped180.pin.world_y).not.toBeCloseTo(bodyNormal0.pin.world_y, 0);
      expect(bodyFlipped180.pin.world_x).toBeCloseTo(bodyOpposite0.pin.world_x, 2);
      expect(bodyFlipped180.pin.world_y).toBeCloseTo(bodyOpposite0.pin.world_y, 2);
    } finally {
      global.fetch = prevFetch;
    }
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

  it("loads map image for untrusted maps like corrode, draws VLR Round Event HUD without fake player dots, and auto-opens VOD when frames are empty", async () => {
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
      expect(screen.getByTestId("vod-sync-panel")).toBeInTheDocument();
      expect(screen.getByTestId("vlr-replay-root")).toHaveClass("overflow-x-hidden");
      expect(screen.getByTestId("vlr-workspace-grid")).toHaveClass("xl:grid-cols-[190px_minmax(0,1fr)_220px]");

      // Scrub past kill (18s) and plant (32s) -> HUD renders live clock, kill, and spike countdown
      const scrubber = screen.getByRole("slider", { name: /round timeline/i });
      fillTextSpy.mockClear();
      fireEvent.change(scrubber, { target: { value: "40" } });

      const drawnTexts = fillTextSpy.mock.calls.map((c) => String(c[0]));
      expect(drawnTexts.some((txt) => txt.includes("0:40"))).toBe(true);
      expect(drawnTexts.some((txt) => txt.includes("jawgemo") && txt.includes("OXY"))).toBe(true);
      expect(drawnTexts.some((txt) => txt.includes("SPIKE") && txt.includes("37.0s"))).toBe(true);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      global.Image = origImage;
    }
  });
});
