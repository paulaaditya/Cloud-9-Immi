"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bomb, Crosshair, Film, Pause, PenTool, Play, RotateCcw, Shield, ZoomIn, ZoomOut } from "lucide-react";
import { MAP_SIZE, isKnownMap, isTrustedMap, radarImageSources, titleCase } from "../lib/mapConfig";
import {
  TELESTRATION_COLORS,
  TelestrationOverlay,
  TelestrationToolbar,
  type TelestrationStroke,
  type TelestrationTool,
} from "./TelestrationOverlay";
import { VodSyncPanel } from "./VodSyncPanel";
import type { ReplayData, ReplayPlayer, ReplayRound } from "../types/replay";
import { sendChatMessage, type MomentPinPayload } from "../lib/api";
import {
  activeCastsAt,
  aspectSafeToPixel,
  minimapToPixel,
  clock,
  dotsAt,
  normalise,
  pixelToWorld,
  playerStatusAt,
  positionAt,
  spikeStateAt,
  trailAt,
} from "../lib/replayMath";
import { describeVideoRegion } from "../lib/vodSync";
import { normalizeAgent, preloadImages, useAgentIcons } from "../lib/agentIcons";
import { vlrFeedIcon, weaponKillIcon } from "../lib/valorantAssets";
import { useCoachStore } from "../store/coachStore";

export interface VlrReplayViewerProps {
  rep: ReplayData;
  externalRound?: number;
  onRoundChange?: (round: number) => void;
  selectedPlayerId?: string | null;
  onSelectPlayer?: (playerId: string | null) => void;
  metaBanner?: string;
}

const ATK_COLOR = "#fa4454";
const DEF_COLOR = "#14b8a6";
const SPEEDS = [0.5, 1, 2, 4];
const KILL_LINE_SECONDS = 2.5;
// Playback lead-in before each vlr.gg event snapshot (dead time before it is skipped).
const EVENT_LEAD_SECONDS = 1.2;
const AIM_SECONDS = 1.5;
const SHOT_SECONDS = 0.6;
const AIM_REACH_CM = 1500;
const END_LABEL: Record<string, string> = {
  elimination: "Elim",
  detonation: "Boom",
  defuse: "Defuse",
  time: "Time",
  unknown: "?",
};

function MomentPinMarker({ x, y, ariaLabel }: { x: number; y: number; ariaLabel: string }) {
  return (
    <span
      data-testid="vlr-moment-pin"
      aria-label={ariaLabel}
      style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
      className="pointer-events-none absolute z-40 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-amber-400 shadow-[0_0_0_4px_rgba(245,158,11,0.35)]"
    />
  );
}

export function VlrReplayViewer({
  rep,
  externalRound,
  onRoundChange,
  selectedPlayerId: controlledPlayerId,
  onSelectPlayer,
  metaBanner,
}: VlrReplayViewerProps) {
  const teamIds = useMemo(() => Object.keys(rep.teams), [rep]);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  // True while a synced YouTube VOD is the master clock: replay time is derived from the video
  // (like vods.space) instead of from our own timer, so the two can never drift apart.
  const [vodClockActive, setVodClockActive] = useState(false);
  const [playback, setPlayback] = useState<{
    rep: ReplayData;
    roundN: number;
    t: number;
    lastExternalRound?: number;
  }>(() => ({
    rep,
    roundN: externalRound ?? rep.rounds[0]?.n ?? 1,
    t: 0,
    lastExternalRound: externalRound,
  }));
  const pendingSeekRef = useRef<{ roundN: number; t: number } | null>(null);

  const repChanged = playback.rep !== rep;
  const extChanged = externalRound !== undefined && externalRound !== playback.lastExternalRound;
  const roundN = externalRound ?? (repChanged ? rep.rounds[0]?.n ?? 1 : playback.roundN);
  const t = repChanged
    ? 0
    : extChanged
      ? pendingSeekRef.current?.roundN === roundN
        ? pendingSeekRef.current.t
        : 0
      : playback.t;

  const setT = useCallback(
    (updater: number | ((cur: number) => number)) => {
      setPlayback((prev) => {
        const curT = prev.rep === rep ? prev.t : 0;
        const nextT = typeof updater === "function" ? updater(curT) : updater;
        return {
          ...prev,
          rep,
          roundN: externalRound ?? prev.roundN,
          t: nextT,
          lastExternalRound: externalRound,
        };
      });
    },
    [externalRound, rep]
  );

  const setRound = useCallback(
    (n: number) => {
      if (externalRound !== undefined && n === externalRound) {
        // Re-clicking the active round restarts it (the parent value won't change, so reset t here).
        pendingSeekRef.current = null;
        setPlayback((prev) => ({ ...prev, rep, roundN: n, t: 0, lastExternalRound: externalRound }));
      } else if (externalRound !== undefined) {
        // Controlled round: don't write t=0 against the *old* round. That stale intermediate
        // render made the VOD seek to the previous round's start before the parent caught up.
        pendingSeekRef.current = { roundN: n, t: 0 };
      } else {
        pendingSeekRef.current = null;
        setPlayback({ rep, roundN: n, t: 0, lastExternalRound: externalRound });
      }
      // With the VOD as clock, a round button just seeks the video and keeps its play state.
      if (!vodClockActive) setPlaying(false);
      onRoundChange?.(n);
    },
    [externalRound, onRoundChange, rep, vodClockActive]
  );

  const [internalPlayerId, setInternalPlayerId] = useState<string | null>(null);
  const focusPlayerId = controlledPlayerId !== undefined ? controlledPlayerId : internalPlayerId;
  const toggleFocusPlayer = useCallback(
    (pid: string) => {
      const next = focusPlayerId === pid ? null : pid;
      setInternalPlayerId(next);
      onSelectPlayer?.(next);
    },
    [focusPlayerId, onSelectPlayer]
  );

  const round: ReplayRound = rep.rounds.find((r) => r.n === roundN) ?? rep.rounds[0];
  const [showNames, setShowNames] = useState(true);
  const [showTrails, setShowTrails] = useState(true);
  const [showAbilities, setShowAbilities] = useState(true);
  const [showAim, setShowAim] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [mapRotationDeg, setMapRotationDeg] = useState<0 | 180>(0);
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const [showVod, setShowVod] = useState(
    () => Boolean(rep.vod?.url) && (rep.rounds[0]?.frames?.length ?? 0) === 0
  );
  const lastAutoVodUrlRef = useRef<string | null>(rep.vod?.url ?? null);
  const lastAutoRepRef = useRef<ReplayData>(rep);
  const [drawMenuOpen, setDrawMenuOpen] = useState(false);
  const [drawTool, setDrawTool] = useState<TelestrationTool>("off");
  const [drawColor, setDrawColor] = useState<string>(TELESTRATION_COLORS[0]);
  const [radarStrokes, setRadarStrokes] = useState<TelestrationStroke[]>([]);
  const [vodStrokes, setVodStrokes] = useState<TelestrationStroke[]>([]);
  const [pointMode, setPointMode] = useState(false);
  const [pin, setPin] = useState<{
    surface: "map" | "video";
    x: number;
    y: number;
    worldX?: number;
    worldY?: number;
    region?: string;
    label: string;
  } | null>(null);
  const [vodTimeS, setVodTimeS] = useState<number | null>(null);
  const [pointQuestion, setPointQuestion] = useState("");
  const [pointAnswer, setPointAnswer] = useState<string | null>(null);
  const [pointLoading, setPointLoading] = useState(false);
  const [pointError, setPointError] = useState<string | null>(null);

  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sliderRef = useRef<HTMLInputElement>(null);
  const icons = useAgentIcons();
  const [brokenWeaponIcons, setBrokenWeaponIcons] = useState<Record<string, true>>({});
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});
  const [iconTick, setIconTick] = useState(0);
  const agentImgs = useMemo(
    () =>
      preloadImages(
        icons,
        rep.rounds.flatMap((r) => r.players.map((p) => p.agent)),
        () => setIconTick((n) => n + 1)
      ),
    [icons, rep]
  );

  const playersById = useMemo(
    () => Object.fromEntries((round?.players ?? []).map((p) => [p.id, p])),
    [round]
  );
  const trusted = isTrustedMap(rep.map);
  const hasPositions = round ? round.frames.length > 0 : false;
  // vlr.gg 2D Replay data is in minimap pixels with its own fitted transform, so the radar is
  // always usable for it (the GRID-calibration trust check only applies to world coordinates).
  const isMinimap = rep.coord_space === "minimap";
  const eventSnapshots = Boolean(round?.frames_hold);
  const canLoadMap = trusted || ((isMinimap || !hasPositions) && isKnownMap(rep.map));
  const eventTimes = useMemo(
    () => (round?.frames_hold ? [...new Set(round.frames.map((f) => f.t))].sort((a, b) => a - b) : []),
    [round]
  );
  const maxDuration = Math.max(1, round?.duration ?? 1);

  const sideColor = useCallback(
    (side?: string, tid?: string) => {
      if (side === "attacker") return ATK_COLOR;
      if (side === "defender") return DEF_COLOR;
      if (tid && round?.sides?.[tid]) {
        return round.sides[tid] === "attacker" ? ATK_COLOR : DEF_COLOR;
      }
      return teamIds.indexOf(tid ?? "") === 0 ? ATK_COLOR : DEF_COLOR;
    },
    [round, teamIds]
  );

  useEffect(() => {
    if (playback.rep !== rep || (externalRound !== undefined && externalRound !== playback.lastExternalRound)) {
      const fromVodSeek = playback.rep === rep && pendingSeekRef.current?.roundN === roundN;
      const nextT = fromVodSeek ? pendingSeekRef.current!.t : 0;
      pendingSeekRef.current = null;
      setPlayback({ rep, roundN, t: nextT, lastExternalRound: externalRound });
      if (nextT === 0 && !fromVodSeek) setPlaying(false);
    }
  }, [rep, externalRound, roundN, playback.rep, playback.lastExternalRound]);

  const handleSeekFromVod = useCallback(
    (targetRoundN: number, targetT: number) => {
      if (targetRoundN !== roundN) {
        pendingSeekRef.current = { roundN: targetRoundN, t: targetT };
        if (externalRound === undefined) {
          setPlayback({ rep, roundN: targetRoundN, t: targetT, lastExternalRound: externalRound });
        }
        // Controlled: the new t is applied together with the parent's round update (pendingSeekRef),
        // so the VOD never sees {old round, new t} and gets yanked backwards.
        onRoundChange?.(targetRoundN);
      } else {
        setT(targetT);
      }
    },
    [externalRound, onRoundChange, rep, roundN, setT]
  );

  const handleToggleDraw = useCallback(() => {
    const nextOpen = !drawMenuOpen;
    setDrawMenuOpen(nextOpen);
    setDrawTool(nextOpen ? "pen" : "off");
    if (nextOpen) setPointMode(false);
  }, [drawMenuOpen]);

  const handleTogglePoint = useCallback(() => {
    const next = !pointMode;
    setPointMode(next);
    if (next) {
      setDrawMenuOpen(false);
      setDrawTool("off");
    }
  }, [pointMode]);

  const timeBucket = Math.floor(t * 2) / 2;
  useEffect(() => {
    if (!round) return;
    useCoachStore.getState().setActiveReplayContext({
      gridSeriesId: rep.series_id,
      gridGameId: rep.game_id,
      roundNumber: round.n,
      replayT: timeBucket,
      vodT: vodTimeS,
    });
  }, [rep.series_id, rep.game_id, round, timeBucket, vodTimeS]);

  const dropMapPin = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (!pointMode || !round) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / (rect.width || MAP_SIZE)));
      const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / (rect.height || MAP_SIZE)));
      const canvasX = nx * MAP_SIZE;
      const canvasY = ny * MAP_SIZE;
      const safeZoom = zoom > 0 ? zoom : 1;
      const ux = (canvasX - pan.x) / safeZoom;
      const uy = (canvasY - pan.y) / safeZoom;
      const mx = mapRotationDeg === 180 ? MAP_SIZE - ux : ux;
      const my = mapRotationDeg === 180 ? MAP_SIZE - uy : uy;
      const imgAspect =
        img && img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
      const world = pixelToWorld(rep.map, rep.bounds, mx, my, MAP_SIZE, MAP_SIZE, imgAspect, 1, { x: 0, y: 0 });
      if (!world) return;
      const [worldX, worldY] = world;

      let nearestDist = Infinity;
      let nearestInfo: ReplayPlayer | null = null;
      for (const d of dotsAt(round, t)) {
        const info = playersById[d.id];
        if (!info) continue;
        const dist = Math.hypot(d.xy[0] - worldX, d.xy[1] - worldY);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestInfo = info;
        }
      }
      const label = nearestInfo
        ? `Near ${nearestInfo.name} (${titleCase(nearestInfo.agent)})`
        : `Map (${Math.round(worldX)}, ${Math.round(worldY)})`;

      const nextPin = { surface: "map" as const, x: nx, y: ny, worldX, worldY, label };
      setPin(nextPin);
      setPointAnswer(null);
      setPointError(null);
      useCoachStore.getState().setPinnedMoment({
        gridSeriesId: rep.series_id,
        gridGameId: rep.game_id,
        roundNumber: round.n,
        replayT: Number(t.toFixed(2)),
        vodT: vodTimeS,
        summary: label,
        pin: {
          surface: "map",
          x: nx,
          y: ny,
          world_x: worldX,
          world_y: worldY,
          label,
        },
      });
    },
    [img, mapRotationDeg, pan, playersById, pointMode, rep.bounds, rep.game_id, rep.map, rep.series_id, round, t, vodTimeS, zoom]
  );

  const dropVideoPin = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!pointMode || !round) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const nx = Math.min(1, Math.max(0, (e.clientX - rect.left) / (rect.width || 640)));
      const ny = Math.min(1, Math.max(0, (e.clientY - rect.top) / (rect.height || 360)));
      const region = describeVideoRegion(nx, ny);
      const nextPin = { surface: "video" as const, x: nx, y: ny, region, label: region };
      setPin(nextPin);
      setPointAnswer(null);
      setPointError(null);
      useCoachStore.getState().setPinnedMoment({
        gridSeriesId: rep.series_id,
        gridGameId: rep.game_id,
        roundNumber: round.n,
        replayT: Number(t.toFixed(2)),
        vodT: vodTimeS,
        summary: region,
        pin: {
          surface: "video",
          x: nx,
          y: ny,
          region,
          label: region,
        },
      });
    },
    [pointMode, rep.game_id, rep.series_id, round, t, vodTimeS]
  );

  const handleAskPoint = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const q = pointQuestion.trim();
      if (!q || !pin || !round || pointLoading) return;
      setPointLoading(true);
      setPointError(null);
      const pinPayload: MomentPinPayload = {
        surface: pin.surface,
        x: pin.x,
        y: pin.y,
        ...(pin.worldX !== undefined ? { world_x: pin.worldX } : {}),
        ...(pin.worldY !== undefined ? { world_y: pin.worldY } : {}),
        ...(pin.region ? { region: pin.region } : {}),
        label: pin.label,
      };
      try {
        const reply = await sendChatMessage(q, rep.series_id, 0, {
          round_number: round.n,
          replay_t: Number(t.toFixed(2)),
          vod_t: vodTimeS,
          pin: pinPayload,
        });
        setPointAnswer(reply);
      } catch (err) {
        setPointError(err instanceof Error ? err.message : "Could not reach the local LLM.");
      } finally {
        setPointLoading(false);
      }
    },
    [pin, pointLoading, pointQuestion, rep.game_id, rep.series_id, round, t, vodTimeS]
  );

  useEffect(() => {
    setImg(null);
    if (!canLoadMap) return;
    let cancelled = false;
    const sources = radarImageSources(rep.map);
    const tryLoad = (i: number) => {
      if (cancelled || i >= sources.length) return;
      const im = new Image();
      im.onload = () => {
        if (!cancelled) setImg(im);
      };
      im.onerror = () => tryLoad(i + 1);
      im.src = sources[i];
    };
    tryLoad(0);
    return () => {
      cancelled = true;
    };
  }, [rep.map, canLoadMap]);

  useEffect(() => {
    const nextUrl = rep.vod?.url || null;
    const isNewRep = lastAutoRepRef.current !== rep;
    if (isNewRep) {
      lastAutoRepRef.current = rep;
      const isVlrNoFrames = (rep.rounds[0]?.frames?.length ?? 0) === 0;
      if (nextUrl && (nextUrl !== lastAutoVodUrlRef.current || isVlrNoFrames)) {
        setShowVod(true);
      }
      lastAutoVodUrlRef.current = nextUrl;
    } else if (nextUrl && nextUrl !== lastAutoVodUrlRef.current) {
      lastAutoVodUrlRef.current = nextUrl;
      setShowVod(true);
    } else if (!nextUrl) {
      lastAutoVodUrlRef.current = null;
    }
  }, [rep]);

  useEffect(() => {
    if (showVod && rep.vod?.minimap_windows && vodTimeS !== null) {
      const windows = rep.vod.minimap_windows;
      const inWindow =
        windows.length === 0 ||
        windows.some(([start, end]) => vodTimeS >= start && vodTimeS <= end);
      if (!inWindow && playing && !vodClockActive) {
        setPlaying(false);
      }
    }
  }, [showVod, rep.vod?.minimap_windows, vodTimeS, playing, vodClockActive]);

  useEffect(() => {
    if (!playing || !round || (showVod && vodClockActive)) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      if (document.hidden) {
        last = now;
        return;
      }
      const dt = (now - last) / 1000;
      last = now;
      setT((cur) => {
        const next = cur + dt * speed;
        // vlr.gg data only has positions at events; skip the dead time between them so playback
        // shows each event for a moment instead of a frozen map for tens of seconds.
        if (eventTimes.length > 0) {
          const upcoming = eventTimes.find((et) => et > cur + 1e-3);
          if (upcoming !== undefined && upcoming - next > EVENT_LEAD_SECONDS) {
            return Math.min(round.duration, upcoming - EVENT_LEAD_SECONDS);
          }
        }
        return Math.min(round.duration, next);
      });
    }, 40);
    return () => window.clearInterval(id);
  }, [playing, speed, round, showVod, vodClockActive, eventTimes]);

  useEffect(() => {
    const isLastRound = !round || round.n === rep.rounds[rep.rounds.length - 1]?.n;
    if (playing && round && t >= round.duration && (!showVod || (isLastRound && !vodClockActive))) {
      setPlaying(false);
    }
  }, [playing, t, round, showVod, rep.rounds, vodClockActive]);

  // Sync CSS custom properties for modern-web-guidance range slider fill
  useEffect(() => {
    const el = sliderRef.current;
    if (!el) return;
    el.style.setProperty("--attr-min", "0");
    el.style.setProperty("--attr-max", String(maxDuration));
    el.style.setProperty("--control-value", String(t));
  }, [t, maxDuration]);

  // Keyboard shortcuts: Space (play/pause), Left/Right (-5s / +5s)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        setT((cur) => Math.max(0, cur - 5));
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        setPlaying(false);
        setT((cur) => Math.min(maxDuration, cur + 5));
      } else if ((e.code === "ArrowDown" || e.code === "ArrowUp") && eventTimes.length > 0) {
        // vlr.gg-style event stepping: Down = next event, Up = previous event.
        e.preventDefault();
        setPlaying(false);
        setT((cur) => {
          if (e.code === "ArrowDown") return eventTimes.find((et) => et > cur + 0.01) ?? cur;
          const prev = eventTimes.filter((et) => et < cur - 0.01);
          return prev.length > 0 ? prev[prev.length - 1] : 0;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [maxDuration, eventTimes]);

  const spikeState = useMemo(() => (round ? spikeStateAt(round, t) : { state: "unknown" as const }), [round, t]);

  // Canvas rendering
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !round) return;
    const imgAspect = img && img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
    const px = (x: number, y: number): [number, number] | null => {
      if (isMinimap) return minimapToPixel(rep.map, x, y, MAP_SIZE, MAP_SIZE, imgAspect);
      const n = normalise(rep.bounds, x, y);
      return n ? aspectSafeToPixel(rep.map, n[0], n[1], MAP_SIZE, MAP_SIZE, imgAspect) : null;
    };
    const aimReach = isMinimap ? 60 : AIM_REACH_CM;
    const latestEventT = eventSnapshots
      ? eventTimes.filter((et) => et <= t).pop() ?? eventTimes[0] ?? 0
      : null;

    ctx.clearRect(0, 0, MAP_SIZE, MAP_SIZE);
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, MAP_SIZE, MAP_SIZE);

    ctx.save();
    ctx.translate(pan.x, pan.y);
    ctx.scale(zoom, zoom);
    if (mapRotationDeg === 180) {
      ctx.translate(MAP_SIZE / 2, MAP_SIZE / 2);
      ctx.rotate(Math.PI);
      ctx.translate(-MAP_SIZE / 2, -MAP_SIZE / 2);
    }

    const drawUprightText = (text: string, x: number, y: number, offsetY = 0) => {
      if (mapRotationDeg === 180) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI);
        ctx.fillText(text, 0, offsetY);
        ctx.restore();
      } else {
        ctx.fillText(text, x, y + offsetY);
      }
    };

    if (img) {
      ctx.globalAlpha = 0.88;
      ctx.drawImage(img, 0, 0, MAP_SIZE, MAP_SIZE);
      ctx.globalAlpha = 1;
    } else {
      ctx.strokeStyle = "rgba(148,163,184,0.18)";
      ctx.lineWidth = 1;
      for (let g = 0; g <= MAP_SIZE; g += MAP_SIZE / 10) {
        ctx.beginPath();
        ctx.moveTo(g, 0);
        ctx.lineTo(g, MAP_SIZE);
        ctx.moveTo(0, g);
        ctx.lineTo(MAP_SIZE, g);
        ctx.stroke();
      }
    }

    if (hasPositions && showTrails && !eventSnapshots) {
      for (const p of round.players) {
        const pts = trailAt(round, p.id, t, 4);
        if (pts.length < 2) continue;
        const c = sideColor(p.side, p.tid);
        ctx.save();
        ctx.strokeStyle = c;
        ctx.lineWidth = focusPlayerId === p.id ? 3.5 : 2;
        ctx.globalAlpha = focusPlayerId && focusPlayerId !== p.id ? 0.15 : 0.45;
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          const mapped = px(pt[0], pt[1]);
          if (!mapped) return;
          if (idx === 0) ctx.moveTo(mapped[0], mapped[1]);
          else ctx.lineTo(mapped[0], mapped[1]);
        });
        ctx.stroke();
        ctx.restore();
      }
    }

    if (hasPositions && showAbilities) {
      for (const cast of activeCastsAt(round, t, 2.0)) {
        const cp = px(cast.x, cast.y);
        if (!cp) continue;
        ctx.save();
        ctx.globalAlpha = Math.max(0.15, 1 - cast.progress);
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cp[0], cp[1], 10 + cast.progress * 10, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#e0f2fe";
        ctx.font = "700 10px system-ui, sans-serif";
        ctx.textAlign = "center";
        drawUprightText(titleCase(cast.ability).slice(0, 12), cp[0], cp[1], -14);
        ctx.restore();
      }
    }

    // Spike dropped / planted / defused visuals
    if (
      hasPositions &&
      spikeState.xy &&
      (spikeState.state === "dropped" ||
        spikeState.state === "planted" ||
        spikeState.state === "defused" ||
        spikeState.state === "exploded")
    ) {
      const sp = px(spikeState.xy[0], spikeState.xy[1]);
      if (sp) {
        ctx.save();
        ctx.fillStyle = spikeState.state === "defused" ? DEF_COLOR : "#f59e0b";
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(sp[0], sp[1] - 10);
        ctx.lineTo(sp[0] + 10, sp[1]);
        ctx.lineTo(sp[0], sp[1] + 10);
        ctx.lineTo(sp[0] - 10, sp[1]);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        if (spikeState.state === "planted" && spikeState.plantRemaining != null) {
          ctx.fillStyle = "#fef3c7";
          ctx.font = "800 11px system-ui, sans-serif";
          ctx.textAlign = "center";
          drawUprightText(`${spikeState.plantRemaining.toFixed(1)}s`, sp[0], sp[1], -14);
        }
        ctx.restore();
      }
    }

    if (hasPositions) {
      for (const k of round.kills) {
        if (t < k.t || t > k.t + KILL_LINE_SECONDS || k.kx == null || k.ky == null || k.vx == null || k.vy == null) continue;
        const a = px(k.kx, k.ky);
        const b = px(k.vx, k.vy);
        if (!a || !b) continue;
        ctx.strokeStyle = sideColor(undefined, k.ktid);
        ctx.lineWidth = 3;
        ctx.globalAlpha = 1 - (t - k.t) / KILL_LINE_SECONDS;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    if (hasPositions && showAim) {
      for (const a of round.aims) {
        // Event snapshots show where everyone was facing at the current event (like vlr.gg's rays).
        if (latestEventT !== null ? a.t !== latestEventT : t < a.t || t > a.t + AIM_SECONDS) continue;
        const info = playersById[a.pid];
        const pos = info ? positionAt(round, a.pid, t) : null;
        if (!info || !pos) continue;
        const from = px(pos[0], pos[1]);
        const to = px(pos[0] + a.dx * aimReach, pos[1] + a.dy * aimReach);
        if (!from || !to) continue;
        const len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
        const ux = (to[0] - from[0]) / len;
        const uy = (to[1] - from[1]) / len;
        const reach = 64;
        const ang = (Math.PI / 180) * 24;
        const rot = (x: number, y: number, r: number): [number, number] => [
          x * Math.cos(r) - y * Math.sin(r),
          x * Math.sin(r) + y * Math.cos(r),
        ];
        const l = rot(ux, uy, -ang);
        const r2 = rot(ux, uy, ang);
        ctx.globalAlpha = latestEventT !== null ? 0.45 : 0.45 * (1 - (t - a.t) / AIM_SECONDS);
        ctx.fillStyle = sideColor(info.side, info.tid);
        ctx.beginPath();
        ctx.moveTo(from[0], from[1]);
        ctx.lineTo(from[0] + l[0] * reach, from[1] + l[1] * reach);
        ctx.lineTo(from[0] + r2[0] * reach, from[1] + r2[1] * reach);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      for (const sh of round.shots) {
        if (t < sh.t || t > sh.t + SHOT_SECONDS) continue;
        const ap = positionAt(round, sh.a, sh.t);
        const vp = positionAt(round, sh.v, sh.t);
        const a = ap ? px(ap[0], ap[1]) : null;
        const v = vp ? px(vp[0], vp[1]) : null;
        if (!a || !v) continue;
        ctx.globalAlpha = 1 - (t - sh.t) / SHOT_SECONDS;
        ctx.strokeStyle = "#fde047";
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(v[0], v[1]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }
    }

    if (hasPositions) {
      for (const d of dotsAt(round, t)) {
        const p = px(d.xy[0], d.xy[1]);
        const info = playersById[d.id];
        if (!p || !info) continue;
        const color = sideColor(info.side, info.tid);
        const status = playerStatusAt(round, d.id, t);
        const focused = focusPlayerId === d.id;

        if (d.alive && status.alive) {
          if (focused) {
            ctx.beginPath();
            ctx.arc(p[0], p[1], 21, 0, Math.PI * 2);
            ctx.strokeStyle = "#fde047";
            ctx.lineWidth = 2.5;
            ctx.stroke();
          }
          const icon = agentImgs[normalizeAgent(info.agent)];
          ctx.beginPath();
          ctx.arc(p[0], p[1], 14, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
          if (icon && icon.complete && icon.naturalWidth > 0) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(p[0], p[1], 11.5, 0, Math.PI * 2);
            ctx.clip();
            if (mapRotationDeg === 180) {
              ctx.translate(p[0], p[1]);
              ctx.rotate(Math.PI);
              ctx.drawImage(icon, -11.5, -11.5, 23, 23);
            } else {
              ctx.drawImage(icon, p[0] - 11.5, p[1] - 11.5, 23, 23);
            }
            ctx.restore();
          } else {
            ctx.fillStyle = "#ffffff";
            ctx.font = "800 11px system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            drawUprightText((info.agent || info.name || "?").slice(0, 2).toUpperCase(), p[0], p[1], 0.5);
          }
          // HP arc around player ring
          ctx.beginPath();
          ctx.arc(p[0], p[1], 15.5, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * Math.max(0, status.hp)) / 100);
          ctx.lineWidth = 3;
          ctx.strokeStyle = status.hp > 35 ? color : "#f59e0b";
          ctx.stroke();

          if (spikeState.state === "carried" && spikeState.pid === d.id) {
            ctx.beginPath();
            ctx.arc(p[0] + 12, p[1] - 12, 4.5, 0, Math.PI * 2);
            ctx.fillStyle = "#f59e0b";
            ctx.fill();
          }
          if (showNames) {
            ctx.fillStyle = "#f8fafc";
            ctx.font = "700 11px system-ui, sans-serif";
            ctx.textAlign = "center";
            drawUprightText(info.name, p[0], p[1], 24);
          }
        } else {
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.65;
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.moveTo(p[0] - 6, p[1] - 6);
          ctx.lineTo(p[0] + 6, p[1] + 6);
          ctx.moveTo(p[0] + 6, p[1] - 6);
          ctx.lineTo(p[0] - 6, p[1] + 6);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    }

    ctx.restore();

    if (!hasPositions) {
      // VLR Round Event HUD overlay when minimap positional telemetry is unavailable
      ctx.save();
      ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 1.5;
      ctx.fillRect(18, 18, MAP_SIZE - 36, 44);
      ctx.strokeRect(18, 18, MAP_SIZE - 36, 44);

      ctx.fillStyle = "#f8fafc";
      ctx.font = "800 16px system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(`R${round.n}  ${clock(t)}`, 34, 40);

      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 13px system-ui, sans-serif";
      ctx.fillText("VLR Event Timeline", 150, 40);

      if (spikeState.state === "planted" && spikeState.plantRemaining != null) {
        const badgeW = 190;
        const badgeX = MAP_SIZE - 28 - badgeW;
        ctx.fillStyle = "rgba(245, 158, 11, 0.22)";
        ctx.strokeStyle = "#f59e0b";
        ctx.fillRect(badgeX, 24, badgeW, 32);
        ctx.strokeRect(badgeX, 24, badgeW, 32);
        ctx.fillStyle = "#fde68a";
        ctx.font = "800 13px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`SPIKE ${spikeState.plantRemaining.toFixed(1)}s`, badgeX + badgeW / 2, 40);
      }

      const timelineEvents: { t: number; text: string; color: string }[] = [];
      for (const k of round.kills) {
        if (k.t > t) continue;
        const killerName = playersById[k.kid]?.name ?? k.kid;
        const victimName = playersById[k.vid]?.name ?? k.vid;
        const weapon = k.weapon ? ` [${titleCase(k.weapon)}]` : "";
        timelineEvents.push({
          t: k.t,
          text: `${clock(k.t)}  ${killerName}${weapon} -> ${victimName}`,
          color: sideColor(playersById[k.kid]?.side, k.ktid),
        });
      }
      if (round.plant && round.plant.t <= t) {
        const planterName = playersById[round.plant.pid]?.name ?? round.plant.pid;
        timelineEvents.push({
          t: round.plant.t,
          text: `${clock(round.plant.t)}  SPIKE PLANTED by ${planterName}`,
          color: "#fbbf24",
        });
      }
      timelineEvents.sort((a, b) => a.t - b.t);
      const recent = timelineEvents.slice(-4);

      const boxH = 128;
      const boxY = MAP_SIZE - boxH - 18;
      ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.fillRect(18, boxY, MAP_SIZE - 36, boxH);
      ctx.strokeRect(18, boxY, MAP_SIZE - 36, boxH);

      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      if (recent.length === 0) {
        ctx.fillStyle = "#94a3b8";
        ctx.font = "600 14px system-ui, sans-serif";
        ctx.fillText(`No round events at or before ${clock(t)}`, 34, boxY + 52);
      } else {
        recent.forEach((ev, idx) => {
          ctx.fillStyle = ev.color;
          ctx.font = "700 14px system-ui, sans-serif";
          ctx.fillText(ev.text, 34, boxY + 18 + idx * 25);
        });
      }
      ctx.restore();
    }
  }, [rep, round, t, img, playersById, sideColor, agentImgs, iconTick, showAim, showTrails, showAbilities, showNames, zoom, pan, mapRotationDeg, focusPlayerId, spikeState, hasPositions, isMinimap, eventSnapshots, eventTimes]);

  if (!round) return <div className="p-4 text-sm text-slate-500">No round telemetry available.</div>;

  const t1Id = teamIds[0];
  const t2Id = teamIds[1];
  const score1 = rep.rounds.filter((r) => r.n <= round.n && r.winner === t1Id).length;
  const score2 = rep.rounds.filter((r) => r.n <= round.n && r.winner === t2Id).length;
  const attackers = round.players.filter((p) => p.side === "attacker" || round.sides[p.tid] === "attacker");
  const defenders = round.players.filter((p) => p.side === "defender" || round.sides[p.tid] === "defender");
  const killsSorted = [...round.kills].sort((a, b) => a.t - b.t);

  const renderRosterRow = (p: ReplayPlayer, side: "attacker" | "defender") => {
    const status = playerStatusAt(round, p.id, t);
    const barColor = side === "attacker" ? "bg-[#fa4454]" : "bg-[#14b8a6]";
    const isCarrier = spikeState.state === "carried" && spikeState.pid === p.id && status.alive;
    const isFocused = focusPlayerId === p.id;
    const agentKey = normalizeAgent(p.agent);
    const iconUrl = icons[agentKey];
    const showIcon = Boolean(iconUrl) && !failedIcons[agentKey];
    return (
      <button
        key={p.id}
        type="button"
        data-testid={`player-row-${p.id}`}
        onClick={() => toggleFocusPlayer(p.id)}
        className={`w-full min-w-0 rounded-lg border px-2 py-1.5 text-left transition ${
          status.alive ? "border-sky-800/70 bg-sky-950/70" : "border-slate-800 bg-slate-950/60 opacity-45"
        } ${isFocused ? "ring-2 ring-amber-400" : "hover:border-slate-500"}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {showIcon ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={iconUrl}
              alt=""
              width={24}
              height={24}
              onError={() =>
                setFailedIcons((prev) => (prev[agentKey] ? prev : { ...prev, [agentKey]: true }))
              }
              className="h-6 w-6 flex-shrink-0 rounded-full"
            />
          ) : (
            <span
              data-testid={`agent-fallback-${p.id}`}
              className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-slate-700 text-[10px] font-bold text-white"
            >
              {(p.agent || p.name).slice(0, 2).toUpperCase()}
            </span>
          )}
          <span className="vlr-truncate min-w-0 flex-1 text-xs font-bold text-slate-100">{p.name}</span>
          {isCarrier && (
            <span data-testid={`spike-carrier-badge-${p.id}`} title="Carrying Spike" className="text-amber-400">
              <Bomb className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          )}
          <span data-testid={`player-hp-${p.id}`} className="tabular-nums text-xs font-extrabold text-slate-100">
            {status.hp}
          </span>
          {status.armor != null && status.armor > 0 && (
            <span className="inline-flex items-center gap-0.5 text-[10px] text-sky-300 tabular-nums">
              <Shield className="h-3 w-3" aria-hidden="true" />
              {status.armor}
            </span>
          )}
        </div>
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
          <div className={`h-full ${barColor}`} style={{ width: `${Math.min(100, Math.max(0, status.hp))}%` }} />
        </div>
        <div className="mt-0.5 flex min-w-0 items-center justify-between gap-2 text-[10px] text-slate-400">
          <span className="vlr-truncate min-w-0">{(p.weapons ?? []).map(titleCase).join(", ") || "Sidearm"}</span>
          <span className="flex-shrink-0 tabular-nums">${p.money ?? 0}</span>
        </div>
      </button>
    );
  };

  return (
    <div
      data-testid="vlr-replay-root"
      className="vlr-surface h-full flex-1 min-w-0 min-h-0 overflow-x-hidden flex flex-col gap-2 rounded-xl border border-sky-700/60 bg-[#06142b] p-2.5 text-slate-100 shadow-[0_0_40px_-12px_rgba(56,189,248,0.55)]"
    >
      {metaBanner && (
        <div className="flex-shrink-0 rounded-lg border border-sky-700/60 bg-sky-950/60 px-3 py-1 text-xs text-sky-200">{metaBanner}</div>
      )}

      {/* Match Header & Half-Time / OT Round Strip */}
      <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-sky-800/70 pb-2">
        <div className="flex items-center gap-3 text-sm font-black">
          <span className="text-[#fa4454]">{rep.teams[t1Id] ?? "Team 1"}</span>
          <span className="rounded bg-slate-900 px-2 py-0.5 tabular-nums text-white">
            {score1} : {score2}
          </span>
          <span className="text-[#14b8a6]">{rep.teams[t2Id] ?? "Team 2"}</span>
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{titleCase(rep.map)}</span>
        </div>

        <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Rounds">
          {rep.rounds.map((r) => {
            const winSide = r.winner ? r.sides[r.winner] : undefined;
            const bg = winSide === "attacker" ? ATK_COLOR : winSide === "defender" ? DEF_COLOR : "#475569";
            const halfBreak = r.n === 13 || (r.n > 24 && r.n % 2 === 1);
            return (
              <React.Fragment key={r.n}>
                {halfBreak && <span aria-hidden="true" className="mx-1 h-6 w-px bg-slate-700" />}
                <button
                  type="button"
                  role="tab"
                  aria-selected={r.n === round.n}
                  onClick={() => setRound(r.n)}
                  className={`h-7 min-w-[30px] rounded px-1 text-[10px] font-bold leading-tight text-white ${
                    r.n === round.n ? "ring-2 ring-white" : "opacity-80 hover:opacity-100"
                  }`}
                  style={{ backgroundColor: bg }}
                >
                  <div>{r.n}</div>
                  <div className="text-[8px] font-semibold opacity-90">{END_LABEL[r.end.type] ?? "?"}</div>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      </div>

      {/* 3-Column VLR Replay Workspace */}
      <div
        data-testid="vlr-workspace-grid"
        className={
          showVod
            ? "flex-1 min-h-0 overflow-y-auto overflow-x-hidden xl:overflow-hidden flex flex-col gap-3 xl:grid xl:grid-cols-[190px_minmax(0,1fr)_220px]"
            : "flex-1 min-h-0 grid grid-cols-1 gap-3 lg:grid-cols-[220px_minmax(0,1fr)_260px]"
        }
      >
        <section
          aria-label="Attackers roster"
          className={
            showVod
              ? "order-2 xl:order-1 flex-shrink-0 min-w-0 xl:min-h-0 xl:overflow-y-auto space-y-1.5 pr-1"
              : "min-w-0 min-h-0 overflow-y-auto space-y-1.5 pr-1"
          }
        >
          <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#fa4454]">Attackers</div>
          {attackers.map((p) => renderRosterRow(p, "attacker"))}
        </section>

        <div
          data-testid="vlr-center-column"
          className={
            showVod
              ? "order-1 xl:order-2 flex-none h-full min-h-[430px] xl:h-auto xl:min-h-0 min-w-0 flex flex-col gap-2"
              : "min-w-0 min-h-0 flex flex-col gap-2"
          }
        >
          <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap gap-1">
              {[
                { label: "Names", active: showNames, toggle: () => setShowNames((v) => !v) },
                { label: "Trails", active: showTrails, toggle: () => setShowTrails((v) => !v) },
                { label: "Abilities", active: showAbilities, toggle: () => setShowAbilities((v) => !v) },
                { label: "Aim & Shots", active: showAim, toggle: () => setShowAim((v) => !v) },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  aria-pressed={item.active}
                  onClick={item.toggle}
                  className={`rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                    item.active ? "border-sky-500 bg-sky-500/20 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"
                  }`}
                >
                  {item.label}
                </button>
              ))}
              <button
                type="button"
                data-testid="vlr-draw-toggle"
                aria-pressed={drawMenuOpen}
                onClick={handleToggleDraw}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                  drawMenuOpen ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-slate-700 bg-slate-900 text-slate-300"
                }`}
              >
                <PenTool className="h-3 w-3" aria-hidden="true" />
                Draw
              </button>
              <button
                type="button"
                data-testid="vlr-vod-toggle"
                aria-pressed={showVod}
                onClick={() => setShowVod((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                  showVod ? "border-sky-500 bg-sky-500/20 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-300"
                }`}
              >
                <Film className="h-3 w-3" aria-hidden="true" />
                VOD
                {rep.vod && (
                  <span className="rounded bg-sky-500/20 px-1 py-0.2 text-[9px] font-bold uppercase text-sky-300">
                    Official
                  </span>
                )}
              </button>
              <button
                type="button"
                data-testid="vlr-point-toggle"
                aria-pressed={pointMode}
                onClick={handleTogglePoint}
                className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold ${
                  pointMode ? "border-amber-400 bg-amber-500/20 text-amber-200" : "border-slate-700 bg-slate-900 text-slate-300"
                }`}
              >
                <Crosshair className="h-3 w-3" aria-hidden="true" />
                Point &amp; Ask
              </button>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="vlr-flip-map-btn"
                aria-pressed={mapRotationDeg === 180}
                onClick={() => setMapRotationDeg((deg) => (deg === 0 ? 180 : 0))}
                className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                  mapRotationDeg === 180
                    ? "border-sky-500 bg-sky-500/20 text-sky-200"
                    : "border-slate-700 bg-slate-900 text-slate-300 hover:text-white"
                }`}
                title="Flip map 180 degrees to match broadcast minimap orientation"
              >
                Flip 180
              </button>
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(2))))}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-300 hover:text-white"
              >
                <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Reset zoom"
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
                className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-slate-300"
              >
                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                {zoom}x
              </button>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(2))))}
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-300 hover:text-white"
              >
                <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {drawMenuOpen && (
            <div className="flex-shrink-0">
              <TelestrationToolbar
                tool={drawTool}
                onToolChange={setDrawTool}
                color={drawColor}
                onColorChange={setDrawColor}
                canUndo={radarStrokes.length > 0 || vodStrokes.length > 0}
                onUndo={() => {
                  if (vodStrokes.length > 0) setVodStrokes((s) => s.slice(0, -1));
                  else setRadarStrokes((s) => s.slice(0, -1));
                }}
                canClear={radarStrokes.length > 0 || vodStrokes.length > 0}
                onClear={() => {
                  setRadarStrokes([]);
                  setVodStrokes([]);
                }}
              />
            </div>
          )}

          <div
            data-testid="vlr-stage-wrapper"
            className={
              showVod
                ? "vlr-stage-pair flex-1 min-h-0 flex flex-col md:flex-row items-center justify-center gap-3 [container-type:size]"
                : "flex-1 min-h-0 flex items-center justify-center [container-type:size]"
            }
          >
            <div className={showVod ? "vlr-pair-cell flex-shrink-0" : "contents"}>
              <div className={`relative aspect-square ${showVod ? "w-full h-full" : "w-[min(100cqw,100cqh)] h-[min(100cqw,100cqh)]"} overflow-hidden rounded-xl border border-sky-700/50 bg-slate-900 shadow-[0_0_28px_-6px_rgba(56,189,248,0.45)]`}>
                {eventSnapshots && (
                  <div
                    data-testid="vlr-snapshot-hint"
                    className="pointer-events-none absolute left-2 top-2 z-30 rounded bg-slate-950/80 px-2 py-1 text-[10px] font-semibold text-slate-300"
                  >
                    Positions from vlr.gg at each kill / plant / defuse
                    {(() => {
                      const upcoming = eventTimes.find((et) => et > t + 1e-3);
                      return upcoming !== undefined ? ` · next event ${clock(upcoming)}` : " · last event";
                    })()}
                    <span className="ml-1 text-slate-500">(↑/↓ to step)</span>
                  </div>
                )}
                {!hasPositions && (
                  <div
                    data-testid="vlr-no-positions-hint"
                    className="pointer-events-none absolute left-2 top-2 z-30 max-w-[80%] rounded bg-slate-950/80 px-2 py-1 text-[10px] font-semibold text-amber-200"
                  >
                    No player positions for this match: it has no real vlr.gg 2D Replay, so only
                    the round events are shown.
                  </div>
                )}
                <canvas
                  ref={canvasRef}
                  data-testid="vlr-replay-canvas"
                  width={MAP_SIZE}
                  height={MAP_SIZE}
                  onClick={dropMapPin}
                  onMouseDown={(e) => {
                    if (zoom <= 1 || drawTool !== "off") return;
                    dragRef.current = { sx: e.clientX, sy: e.clientY, ox: pan.x, oy: pan.y };
                  }}
                  onMouseMove={(e) => {
                    if (!dragRef.current) return;
                    setPan({
                      x: dragRef.current.ox + (e.clientX - dragRef.current.sx),
                      y: dragRef.current.oy + (e.clientY - dragRef.current.sy),
                    });
                  }}
                  onMouseUp={() => {
                    dragRef.current = null;
                  }}
                  onMouseLeave={() => {
                    dragRef.current = null;
                  }}
                  className={`block h-full w-full ${zoom > 1 ? "cursor-grab" : "cursor-crosshair"}`}
                  aria-label={`2D replay of round ${round.n} on ${rep.map}`}
                />
                <TelestrationOverlay
                  tool={drawTool}
                  color={drawColor}
                  strokes={radarStrokes}
                  onStrokesChange={setRadarStrokes}
                  width={MAP_SIZE}
                  height={MAP_SIZE}
                />
                {pin && pin.surface === "map" && (
                  <MomentPinMarker x={pin.x} y={pin.y} ariaLabel={`Pinned moment: ${pin.label}`} />
                )}
              </div>
            </div>

            {showVod && (
              <div className="vlr-pair-cell min-h-0 overflow-y-auto">
                <VodSyncPanel
                  seriesId={rep.series_id}
                  gameId={rep.game_id}
                  vodMeta={rep.vod}
                  roundN={round.n}
                  roundOffsetS={round.offset_s ?? 0}
                  rounds={rep.rounds}
                  t={t}
                  playing={playing}
                  speed={speed}
                  onSeekReplay={handleSeekFromVod}
                  onPlayingChange={setPlaying}
                  onVodTimeChange={setVodTimeS}
                  onVideoClockChange={setVodClockActive}
                  mapName={rep.map}
                  mapBounds={rep.bounds}
                  mapImage={img}
                  activeRound={round}
                  mapOrientationDeg={mapRotationDeg}
                  onMapOrientationChange={setMapRotationDeg}
                  mediaOverlay={
                    <>
                      {drawTool !== "off" && (
                        <TelestrationOverlay
                          tool={drawTool}
                          color={drawColor}
                          strokes={vodStrokes}
                          onStrokesChange={setVodStrokes}
                          width={640}
                          height={360}
                        />
                      )}
                      {pointMode && (
                        <div
                          data-testid="vod-point-overlay"
                          onClick={dropVideoPin}
                          className="absolute inset-0 z-30 cursor-crosshair bg-transparent"
                          aria-label="Click VOD frame to drop Point and Ask pin"
                        />
                      )}
                      {pin && pin.surface === "video" && (
                        <MomentPinMarker x={pin.x} y={pin.y} ariaLabel={`Pinned video moment: ${pin.label}`} />
                      )}
                    </>
                  }
                />
              </div>
            )}
          </div>

          {/* Center-Column VLR Timeline Scrubber Bar */}
          <div className="relative z-20 flex-shrink-0 flex flex-wrap items-center gap-2 border-t border-sky-800/70 bg-transparent pt-2">
            <button
              type="button"
              data-testid="vlr-play-btn"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? "Pause replay" : "Play replay"}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#fa4454] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#e13b4a]"
            >
              {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
              {playing ? "Pause" : "Play"}
            </button>

            <div className="relative flex min-w-[140px] flex-1 items-center">
              <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2">
                {killsSorted.map((k, idx) => (
                  <span
                    key={`tick-${idx}-${k.t}-${k.vid}`}
                    aria-hidden="true"
                    className="absolute top-1/2 h-3 w-0.5 -translate-y-1/2"
                    style={{
                      left: `${Math.min(100, Math.max(0, (k.t / maxDuration) * 100))}%`,
                      backgroundColor: sideColor(playersById[k.kid]?.side, k.ktid),
                    }}
                  />
                ))}
                {round.plant && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 bg-amber-400"
                    style={{ left: `${Math.min(100, Math.max(0, (round.plant.t / maxDuration) * 100))}%` }}
                  />
                )}
              </div>
              <input
                ref={sliderRef}
                type="range"
                min={0}
                max={maxDuration}
                step={0.1}
                value={t}
                aria-label="Round timeline"
                aria-valuetext={`${clock(t)} of ${clock(round.duration)}`}
                onChange={(e) => {
                  setPlaying(false);
                  setT(Number(e.target.value));
                }}
                className="vlr-scrubber relative z-10"
              />
            </div>

            <span className="w-20 text-right text-xs font-semibold tabular-nums text-slate-300">
              {clock(t)} / {clock(round.duration)}
            </span>

            <div className="flex items-center gap-1">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={speed === s}
                  onClick={() => setSpeed(s)}
                  className={`rounded border px-1.5 py-1 text-xs font-bold tabular-nums ${
                    speed === s ? "border-sky-500 bg-sky-500/20 text-sky-200" : "border-slate-700 bg-slate-900 text-slate-400"
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>

          {(pointMode || pin) && (
            <div
              data-testid="vlr-point-ask-bar"
              className="relative z-20 flex-shrink-0 rounded-lg border border-amber-500/40 bg-slate-900/95 p-2 text-xs text-slate-200"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-amber-300">
                  {pin
                    ? `Pinned R${round.n} ${clock(t)} - ${pin.label}`
                    : "Click anywhere on the 2D map or VOD frame to drop a pin."}
                </span>
                <span className="text-[11px] text-slate-400">
                  Text-only local LLM answers using live telemetry at this timestamp and your pin.
                </span>
              </div>
              {pin && (
                <form onSubmit={handleAskPoint} className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    aria-label="Ask about this moment"
                    value={pointQuestion}
                    onChange={(e) => setPointQuestion(e.target.value)}
                    placeholder="Ask Local LLM about this moment..."
                    className="min-w-[180px] flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    disabled={pointLoading || !pointQuestion.trim()}
                    className="rounded bg-amber-500 px-2.5 py-1 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    {pointLoading ? "Thinking..." : "Ask AI"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPin(null);
                      setPointAnswer(null);
                      setPointError(null);
                      useCoachStore.getState().setPinnedMoment(null);
                    }}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-300 hover:text-white"
                  >
                    Clear
                  </button>
                </form>
              )}
              {pointAnswer && (
                <p className="mt-1.5 max-h-32 overflow-y-auto rounded border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 text-xs text-slate-100">
                  {pointAnswer}
                </p>
              )}
              {pointError && <p className="mt-1.5 text-xs text-rose-400">{pointError}</p>}
            </div>
          )}
        </div>

        <div
          className={
            showVod
              ? "order-3 xl:order-3 flex-shrink-0 min-w-0 xl:min-h-0 xl:overflow-y-auto grid grid-cols-1 md:grid-cols-2 xl:grid-cols-1 gap-3 pr-1"
              : "min-w-0 min-h-0 overflow-y-auto space-y-2 pr-1"
          }
        >
          <section aria-label="Defenders roster" className="min-w-0 space-y-1.5">
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#14b8a6]">Defenders</div>
            {defenders.map((p) => renderRosterRow(p, "defender"))}
          </section>

          <section aria-label="Kill feed" className="rounded-lg border border-sky-800/70 bg-sky-950/60 p-2">
            <div className="mb-1 text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
              Kill Feed (Round {round.n})
            </div>
            <ul className="space-y-1 text-xs">
              {killsSorted.length === 0 && <li className="text-slate-500">No kills recorded.</li>}
              {killsSorted.map((k, idx) => {
                const killer = playersById[k.kid];
                const victim = playersById[k.vid];
                const live = t >= k.t;
                return (
                  <li key={`${idx}-${k.t}-${k.vid}`}>
                    <button
                      type="button"
                      data-testid={`killfeed-item-${idx}`}
                      aria-label={`Seek to kill at ${clock(k.t)}`}
                      onClick={() => {
                        setPlaying(false);
                        setT(eventSnapshots ? k.t : Math.max(0, k.t - 1));
                      }}
                      className={`killfeed-row flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left ${
                        live ? "" : "opacity-45"
                      }`}
                      style={{ ["--kf-side" as string]: sideColor(killer?.side, k.ktid) }}
                    >
                      <span className="w-8 flex-shrink-0 tabular-nums text-[10px] text-slate-400">{clock(k.t)}</span>
                      <span className="vlr-truncate font-bold" style={{ color: sideColor(killer?.side, k.ktid) }}>
                        {killer?.name ?? "?"}
                      </span>
                      {(() => {
                        // vlr.gg's own feed icon (also covers ability and spike kills), else the gun's kill-stream art.
                        const src = vlrFeedIcon(k.weapon_icon) ?? weaponKillIcon(k.weapon);
                        const mirror = k.weapon_kind ? k.weapon_kind === "weapon" : true;
                        return src && !brokenWeaponIcons[src] ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={src}
                            alt={titleCase(k.weapon ?? "")}
                            title={titleCase(k.weapon ?? "")}
                            data-testid="killfeed-weapon-icon"
                            onError={() => setBrokenWeaponIcons((b) => ({ ...b, [src]: true }))}
                            className={`killfeed-weapon h-3.5 w-auto max-w-[56px] flex-shrink-0 object-contain ${mirror ? "-scale-x-100" : ""}`}
                          />
                        ) : (
                          <span className="flex-shrink-0 rounded bg-slate-800/80 px-1 text-[9px] font-semibold uppercase text-slate-300">
                            {k.weapon ? titleCase(k.weapon) : "kill"}
                          </span>
                        );
                      })()}
                      <span className="vlr-truncate font-bold" style={{ color: sideColor(victim?.side, k.vtid) }}>
                        {victim?.name ?? "?"}
                      </span>
                      {k.first && (
                        <span className="ml-auto flex-shrink-0 rounded bg-amber-500/20 px-1 text-[9px] font-bold text-amber-300">
                          FIRST
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
