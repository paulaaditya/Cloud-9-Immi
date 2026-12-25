"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bomb, Film, PenTool, RotateCcw, Shield, SlidersHorizontal, ZoomIn, ZoomOut } from "lucide-react";
import { MAP_SIZE, isKnownMap, isTrustedMap, radarImageSources, titleCase } from "../lib/mapConfig";
import {
  TELESTRATION_COLORS,
  TelestrationOverlay,
  TelestrationToolbar,
  type TelestrationStroke,
  type TelestrationTool,
} from "./TelestrationOverlay";
import { VlrEventFeed } from "./VlrEventFeed";
import { VodRoundScrubber } from "./VodRoundScrubber";
import { VodSyncPanel, type VodSeekRequest } from "./VodSyncPanel";
import type { ReplayData, ReplayPlayer, ReplayRound } from "../types/replay";
import {
  mapCalloutsFor,
} from "../lib/mapCallouts";
import {
  activeCastsAt,
  aspectSafeToPixel,
  buildRoundFeedEvents,
  minimapToPixel,
  clock,
  dotsAt,
  eventIndexAtTime,
  normalise,
  playerStatusAt,
  positionAt,
  snapshotStateAtEvent,
  spikeStateAt,
  trailAt,
  type VlrFeedEvent,
} from "../lib/replayMath";
import {
  defaultVodCalibration,
  roundVodBounds,
  vodTimeForReplay,
  type VodCalibration,
} from "../lib/vodSync";
import { normalizeAgent, preloadImages, useAgentIcons } from "../lib/agentIcons";
import { useCoachStore } from "../store/coachStore";

type ReplayViewMode = "replay" | "vod";

export interface VlrReplayViewerProps {
  rep: ReplayData;
  gameIndex?: number;
  externalRound?: number;
  onRoundChange?: (round: number) => void;
  selectedPlayerId?: string | null;
  onSelectPlayer?: (playerId: string | null) => void;
  metaBanner?: string;
  defaultShowVod?: boolean;
}

const ATK_COLOR = "#fa4454";
const DEF_COLOR = "#14b8a6";
const KILL_LINE_SECONDS = 2.5;
// Keep ability cast rings & labels visible long enough to read while scrubbing or playing.
const ABILITY_VISIBLE_SECONDS = 4.5;
const ABILITY_CATEGORY_COLOR: Record<string, string> = {
  placeable: "#a78bfa",
  smoke: "#38bdf8",
  recon: "#22d3ee",
  flash: "#fbbf24",
  molly: "#fb923c",
  stall: "#34d399",
  other: "#7dd3fc",
};
const ABILITY_FILTERS: { id: string; label: string }[] = [
  { id: "all", label: "All" },
  { id: "buy", label: "Buy" },
  { id: "placeable", label: "Place" },
  { id: "smoke", label: "Smoke" },
  { id: "recon", label: "Recon" },
  { id: "flash", label: "Flash" },
  { id: "molly", label: "Molly" },
  { id: "stall", label: "Stall" },
];
const fmtCastClock = (t: number) => (t < 0 ? `${Math.round(t)}s` : clock(t));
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

export function VlrReplayViewer({
  rep,
  gameIndex: _gameIndex,
  externalRound,
  onRoundChange,
  selectedPlayerId: controlledPlayerId,
  onSelectPlayer,
  metaBanner,
  defaultShowVod = false,
}: VlrReplayViewerProps) {
  void _gameIndex;
  const teamIds = useMemo(() => Object.keys(rep.teams), [rep]);
  const [viewMode, setViewMode] = useState<ReplayViewMode>(() => (defaultShowVod ? "vod" : "replay"));

  // --- Isolated 2D Replay slice ---
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const [manualEventIdx, setManualEventIdx] = useState<number | null>(null);
  const [radarStrokes, setRadarStrokes] = useState<TelestrationStroke[]>([]);
  const [replayPlayback, setReplayPlayback] = useState<{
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

  const repChanged = replayPlayback.rep !== rep;
  const extChanged = externalRound !== undefined && externalRound !== replayPlayback.lastExternalRound;
  const replayRoundN = externalRound ?? (repChanged ? rep.rounds[0]?.n ?? 1 : replayPlayback.roundN);
  const replayT = repChanged || extChanged ? 0 : replayPlayback.t;

  const setReplayT = useCallback(
    (updater: number | ((cur: number) => number)) => {
      setReplayPlayback((prev) => {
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

  // --- Isolated VOD slice ---
  const [vodState, setVodState] = useState<{
    rep: ReplayData;
    roundN: number;
    t: number;
  }>(() => ({
    rep,
    roundN: rep.rounds[0]?.n ?? 1,
    t: 0,
  }));
  const [vodPlaying, setVodPlaying] = useState(false);
  const [vodSpeed, setVodSpeed] = useState(1);
  const [vodCal, setVodCal] = useState<VodCalibration>(() => defaultVodCalibration(rep.vod));
  const [vodSeekRequest, setVodSeekRequest] = useState<VodSeekRequest | null>(null);
  const vodSeekNonceRef = useRef<number>(0);
  const [vodActualTimeS, setVodActualTimeS] = useState<number | null>(null);
  const [vodClockActive, setVodClockActive] = useState(false);
  const [vodAutoSkipDismissedRound, setVodAutoSkipDismissedRound] = useState<number | null>(null);
  const [vodStrokes, setVodStrokes] = useState<TelestrationStroke[]>([]);
  const roundTabRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const vodRepChanged = vodState.rep !== rep;
  const vodRoundN = vodRepChanged ? (rep.rounds[0]?.n ?? 1) : vodState.roundN;
  const vodT = vodRepChanged ? 0 : vodState.t;

  const setVodT = useCallback(
    (updater: number | ((cur: number) => number)) => {
      setVodState((prev) => {
        const baseRound = prev.rep === rep ? prev.roundN : (rep.rounds[0]?.n ?? 1);
        const curT = prev.rep === rep ? prev.t : 0;
        const nextT = typeof updater === "function" ? updater(curT) : updater;
        return { rep, roundN: baseRound, t: nextT };
      });
    },
    [rep]
  );

  const issueVodSeek = useCallback((targetRoundN: number, targetT: number, autoPlay?: boolean) => {
    setVodSeekRequest({
      roundN: targetRoundN,
      t: targetT,
      nonce: ++vodSeekNonceRef.current,
      ...(autoPlay !== undefined ? { autoPlay } : {}),
    });
  }, []);

  const setReplayRound = useCallback(
    (n: number) => {
      setManualEventIdx(null);
      if (externalRound === undefined || n === externalRound) {
        setReplayPlayback({ rep, roundN: n, t: 0, lastExternalRound: externalRound });
      }
      setReplayPlaying(false);
      onRoundChange?.(n);
    },
    [externalRound, onRoundChange, rep]
  );

  const setVodRound = useCallback(
    (n: number) => {
      setVodAutoSkipDismissedRound(null);
      setVodState({ rep, roundN: n, t: 0 });
      issueVodSeek(n, 0, vodClockActive);
      setVodPlaying(vodClockActive);
    },
    [issueVodSeek, rep, vodClockActive]
  );

  const handleVodInternalSeek = useCallback(
    (targetRoundN: number, targetT: number) => {
      setVodState({ rep, roundN: targetRoundN, t: targetT });
    },
    [rep]
  );

  const switchViewMode = useCallback(
    (nextMode: ReplayViewMode) => {
      if (nextMode === viewMode) return;
      if (nextMode === "replay") {
        setVodPlaying(false);
        setVodClockActive(false);
        setViewMode("replay");
      } else {
        setReplayPlaying(false);
        setViewMode("vod");
        issueVodSeek(vodRoundN, vodT, false);
      }
    },
    [issueVodSeek, viewMode, vodRoundN, vodT]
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

  const replayRoundObj: ReplayRound = rep.rounds.find((r) => r.n === replayRoundN) ?? rep.rounds[0];
  const vodRoundObj: ReplayRound = rep.rounds.find((r) => r.n === vodRoundN) ?? rep.rounds[0];
  const isVodMode = viewMode === "vod";
  const round = isVodMode ? vodRoundObj : replayRoundObj;
  const t = isVodMode ? vodT : replayT;
  const playing = isVodMode ? vodPlaying : replayPlaying;
  const speed = isVodMode ? vodSpeed : replaySpeed;

  const setActivePlaying = useCallback(
    (updater: boolean | ((cur: boolean) => boolean)) => {
      if (isVodMode) setVodPlaying(updater);
      else setReplayPlaying(updater);
    },
    [isVodMode]
  );

  const setActiveSpeed = useCallback(
    (nextSpeed: number) => {
      if (isVodMode) setVodSpeed(nextSpeed);
      else setReplaySpeed(nextSpeed);
    },
    [isVodMode]
  );

  const setActiveRound = useCallback(
    (n: number) => {
      if (isVodMode) setVodRound(n);
      else setReplayRound(n);
    },
    [isVodMode, setReplayRound, setVodRound]
  );

  const [showNames, setShowNames] = useState(true);
  const [showCallouts, setShowCallouts] = useState(true);
  const [showTrails, setShowTrails] = useState(true);
  const [showAbilities, setShowAbilities] = useState(true);
  const [abilityFilter, setAbilityFilter] = useState<string>("all");
  const [showAim, setShowAim] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [mapRotationDeg, setMapRotationDeg] = useState<0 | 180>(0);
  const dragRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);
  const lastRepRef = useRef<ReplayData>(rep);
  const [drawMenuOpen, setDrawMenuOpen] = useState(false);
  const [drawTool, setDrawTool] = useState<TelestrationTool>("off");
  const [drawColor, setDrawColor] = useState<string>(TELESTRATION_COLORS[0]);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const filterMenuRef = useRef<HTMLDivElement>(null);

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
  const feedEvents = useMemo(() => (round ? buildRoundFeedEvents(round) : []), [round]);
  const eventTimes = useMemo(
    () => (round?.frames_hold ? [...new Set(round.frames.map((f) => f.t))].sort((a, b) => a - b) : []),
    [round]
  );
  const replayEventTimes = useMemo(
    () => (replayRoundObj?.frames_hold ? [...new Set(replayRoundObj.frames.map((f) => f.t))].sort((a, b) => a - b) : []),
    [replayRoundObj]
  );
  const activeEventIdx = useMemo(() => {
    if (!round || feedEvents.length === 0) return 0;
    if (!isVodMode && manualEventIdx !== null) return Math.max(0, Math.min(feedEvents.length - 1, manualEventIdx));
    return eventIndexAtTime(round, t);
  }, [feedEvents.length, isVodMode, manualEventIdx, round, t]);
  const activeSnap = useMemo(
    () => (round && eventSnapshots && feedEvents.length > 0 ? snapshotStateAtEvent(round, activeEventIdx) : null),
    [activeEventIdx, eventSnapshots, feedEvents.length, round]
  );
  const discreteDeadIds = useMemo(() => {
    if (!activeSnap) return null;
    const dead = new Set<string>();
    for (const pd of activeSnap.priorDeaths) dead.add(pd.id);
    if (activeSnap.currentVictim) dead.add(activeSnap.currentVictim.id);
    return dead;
  }, [activeSnap]);

  const maxDuration = Math.max(1, round?.duration ?? 1);
  const activeBounds = useMemo(
    () => (isVodMode && vodRoundObj ? roundVodBounds(vodRoundObj.n, rep.rounds, vodCal) : null),
    [isVodMode, vodRoundObj, rep.rounds, vodCal]
  );
  const scrubberDuration =
    isVodMode && activeBounds ? Math.max(1, activeBounds.scrubberEndVodS - activeBounds.liveStartVodS) : maxDuration;
  const currentRoundIdx = rep.rounds.findIndex((r) => r.n === round?.n);
  const nextRoundObj =
    currentRoundIdx >= 0 && currentRoundIdx + 1 < rep.rounds.length ? rep.rounds[currentRoundIdx + 1] : null;
  const showAutoSkip = Boolean(
    isVodMode &&
      vodRoundObj &&
      nextRoundObj &&
      activeBounds &&
      activeBounds.nextLiveStartVodS !== null &&
      activeBounds.nextLiveStartVodS - activeBounds.scrubberEndVodS >= 8 &&
      vodT >= scrubberDuration - 5 &&
      vodAutoSkipDismissedRound !== vodRoundObj.n
  );

  useEffect(() => {
    if (replayPlaying) setManualEventIdx(null);
  }, [replayPlaying]);

  useEffect(() => {
    if (round) {
      roundTabRefs.current[round.n]?.scrollIntoView?.({ block: "nearest", inline: "center" });
    }
  }, [round?.n]);

  const stepEvent = useCallback(
    (delta: -1 | 1) => {
      if (!feedEvents.length) return;
      const nextIdx = Math.max(0, Math.min(feedEvents.length - 1, activeEventIdx + delta));
      const targetEv = feedEvents[nextIdx];
      if (isVodMode) {
        setVodPlaying(false);
        setVodT(targetEv.t);
        if (vodRoundObj) issueVodSeek(vodRoundObj.n, targetEv.t, false);
      } else {
        setReplayPlaying(false);
        setManualEventIdx(nextIdx);
        setReplayT(targetEv.t);
      }
    },
    [activeEventIdx, feedEvents, isVodMode, issueVodSeek, setReplayT, setVodT, vodRoundObj]
  );

  const handleSelectEvent = useCallback(
    (ev: VlrFeedEvent, listIdx: number) => {
      const targetT = eventSnapshots ? ev.t : Math.max(0, ev.t - 1);
      if (isVodMode) {
        setVodPlaying(false);
        setVodT(targetT);
        if (vodRoundObj) issueVodSeek(vodRoundObj.n, targetT, false);
      } else {
        setReplayPlaying(false);
        setManualEventIdx(eventSnapshots ? listIdx : null);
        setReplayT(targetT);
      }
    },
    [eventSnapshots, isVodMode, issueVodSeek, setReplayT, setVodT, vodRoundObj]
  );

  const handleScrub = useCallback(
    (nextT: number) => {
      if (isVodMode) {
        setVodPlaying(false);
        setVodT(nextT);
        if (vodRoundObj) issueVodSeek(vodRoundObj.n, nextT, false);
      } else {
        setReplayPlaying(false);
        setManualEventIdx(null);
        setReplayT(nextT);
      }
    },
    [isVodMode, issueVodSeek, setReplayT, setVodT, vodRoundObj]
  );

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
    if (replayPlayback.rep !== rep || (externalRound !== undefined && externalRound !== replayPlayback.lastExternalRound)) {
      setReplayPlayback({ rep, roundN: replayRoundN, t: 0, lastExternalRound: externalRound });
      setReplayPlaying(false);
    }
  }, [rep, externalRound, replayRoundN, replayPlayback.rep, replayPlayback.lastExternalRound]);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFilterMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [filterMenuOpen]);

  const handleToggleDraw = useCallback(() => {
    const nextOpen = !drawMenuOpen;
    setDrawMenuOpen(nextOpen);
    setDrawTool(nextOpen ? "pen" : "off");
  }, [drawMenuOpen]);

  const activeTimeBucket = Math.floor(t * 2) / 2;
  const activeContextVodT = isVodMode ? vodActualTimeS : null;
  useEffect(() => {
    if (!round) return;
    useCoachStore.getState().setActiveReplayContext({
      gridSeriesId: rep.series_id,
      gridGameId: rep.game_id,
      roundNumber: round.n,
      replayT: activeTimeBucket,
      vodT: activeContextVodT,
    });
  }, [rep.series_id, rep.game_id, round, activeTimeBucket, activeContextVodT]);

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
    if (lastRepRef.current === rep) return;
    lastRepRef.current = rep;
    setViewMode(defaultShowVod ? "vod" : "replay");
    setReplayPlaying(false);
    setManualEventIdx(null);
    setRadarStrokes([]);
    setVodState({ rep, roundN: rep.rounds[0]?.n ?? 1, t: 0 });
    setVodPlaying(false);
    setVodCal(defaultVodCalibration(rep.vod));
    setVodSeekRequest(null);
    setVodActualTimeS(null);
    setVodClockActive(false);
    setVodAutoSkipDismissedRound(null);
    setVodStrokes([]);
    setFilterMenuOpen(false);
  }, [defaultShowVod, rep]);

  useEffect(() => {
    if (viewMode === "vod" && rep.vod?.minimap_windows && vodActualTimeS !== null) {
      const windows = rep.vod.minimap_windows;
      const inWindow =
        windows.length === 0 ||
        windows.some(([start, end]) => vodActualTimeS >= start && vodActualTimeS <= end);
      if (!inWindow && vodPlaying && !vodClockActive) {
        setVodPlaying(false);
      }
    }
  }, [viewMode, rep.vod?.minimap_windows, vodActualTimeS, vodPlaying, vodClockActive]);

  // 2D Replay 40ms timer (active only in "replay" mode; skips dead pauses on discrete vlr.gg snapshots)
  useEffect(() => {
    if (viewMode !== "replay" || !replayPlaying || !replayRoundObj) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      if (document.hidden) {
        last = now;
        return;
      }
      const dt = (now - last) / 1000;
      last = now;
      setReplayT((cur) => {
        const next = cur + dt * replaySpeed;
        if (replayEventTimes.length > 0) {
          const upcoming = replayEventTimes.find((et) => et > cur + 1e-3);
          if (upcoming !== undefined && upcoming - next > EVENT_LEAD_SECONDS) {
            return Math.min(replayRoundObj.duration, upcoming - EVENT_LEAD_SECONDS);
          }
        }
        return Math.min(replayRoundObj.duration, next);
      });
    }, 40);
    return () => window.clearInterval(id);
  }, [viewMode, replayPlaying, replaySpeed, replayRoundObj, replayEventTimes, setReplayT]);

  // VOD fallback timer when YouTube/local video clock is not active
  useEffect(() => {
    if (viewMode !== "vod" || !vodPlaying || !vodRoundObj || vodClockActive) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      if (document.hidden) {
        last = now;
        return;
      }
      const dt = (now - last) / 1000;
      last = now;
      setVodT((cur) => Math.min(vodRoundObj.duration, cur + dt * vodSpeed));
    }, 40);
    return () => window.clearInterval(id);
  }, [viewMode, vodPlaying, vodSpeed, vodRoundObj, vodClockActive, setVodT]);

  // Auto-stop 2D Replay at round end; in VOD mode keep playing across intermediate rounds for buy phase
  useEffect(() => {
    if (viewMode === "replay" && replayPlaying && replayRoundObj && replayT >= replayRoundObj.duration) {
      setReplayPlaying(false);
    }
  }, [viewMode, replayPlaying, replayT, replayRoundObj]);

  useEffect(() => {
    const isLastRound = !vodRoundObj || vodRoundObj.n === rep.rounds[rep.rounds.length - 1]?.n;
    if (viewMode === "vod" && vodPlaying && vodRoundObj && vodT >= vodRoundObj.duration && isLastRound && !vodClockActive) {
      setVodPlaying(false);
    }
  }, [viewMode, vodPlaying, vodT, vodRoundObj, rep.rounds, vodClockActive]);

  // Sync CSS custom properties for modern-web-guidance range slider fill
  useEffect(() => {
    const el = sliderRef.current;
    if (!el) return;
    el.style.setProperty("--attr-min", "0");
    el.style.setProperty("--attr-max", String(scrubberDuration));
    el.style.setProperty("--control-value", String(t));
  }, [t, scrubberDuration]);

  // Keyboard shortcuts: Space (play/pause), Left/Right (-5s/+5s), [/] (prev/next round), Up/Down (prev/next event)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        setActivePlaying((p) => !p);
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        handleScrub(Math.max(0, t - 5));
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        handleScrub(Math.min(scrubberDuration, t + 5));
      } else if (e.key === "[" && currentRoundIdx > 0) {
        e.preventDefault();
        setActiveRound(rep.rounds[currentRoundIdx - 1].n);
      } else if (e.key === "]" && currentRoundIdx >= 0 && currentRoundIdx + 1 < rep.rounds.length) {
        e.preventDefault();
        setActiveRound(rep.rounds[currentRoundIdx + 1].n);
      } else if ((e.code === "ArrowDown" || e.code === "ArrowUp") && feedEvents.length > 0) {
        e.preventDefault();
        stepEvent(e.code === "ArrowDown" ? 1 : -1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [currentRoundIdx, feedEvents.length, handleScrub, rep.rounds, scrubberDuration, setActivePlaying, setActiveRound, stepEvent, t]);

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

    if (showCallouts && canLoadMap) {
      const mapCallouts = mapCalloutsFor(rep.map, rep.callouts);
      ctx.save();
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const c of mapCallouts) {
        const pt = aspectSafeToPixel("", c.u, c.v, MAP_SIZE, MAP_SIZE, imgAspect);
        if (!pt) continue;
        const [cx, cy] = pt;
        const w = ctx.measureText(c.name).width + 8;
        ctx.fillStyle = "rgba(2, 6, 23, 0.72)";
        ctx.fillRect(cx - w / 2, cy - 7, w, 14);
        ctx.fillStyle =
          c.super_region === "A" || c.super_region === "B" || c.super_region === "C"
            ? "#fde68a"
            : "rgba(226, 232, 240, 0.9)";
        drawUprightText(c.name, cx, cy);
      }
      ctx.restore();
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
      // 1. Persistent buy-phase defender/attacker setups (visible throughout early round so coaches read setups at t=0)
      if (!eventSnapshots) {
        const buyCasts = round.casts.filter((c) => c.phase === "buy" || c.t < 0);
        for (const cast of buyCasts) {
          if (abilityFilter !== "all" && abilityFilter !== "buy" && cast.cat !== abilityFilter) continue;
          const cp = px(cast.x, cast.y);
          if (!cp) continue;
          const cColor = ABILITY_CATEGORY_COLOR[cast.cat] ?? ABILITY_CATEGORY_COLOR.other;
          const caster = playersById[cast.pid];
          ctx.save();
          ctx.globalAlpha = t <= 25 ? 0.85 : 0.35;
          ctx.strokeStyle = cColor;
          ctx.lineWidth = 2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.arc(cp[0], cp[1], 11, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = sideColor(caster?.side, caster?.tid);
          ctx.beginPath();
          ctx.arc(cp[0], cp[1], 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#f8fafc";
          ctx.font = "700 9px system-ui, sans-serif";
          ctx.textAlign = "center";
          drawUprightText(titleCase(cast.ability).slice(0, 12), cp[0], cp[1], -14);
          ctx.restore();
        }
      }

      // 2. Live-round ability casts with category-specific colors & zone discs
      for (const cast of activeCastsAt(round, t, ABILITY_VISIBLE_SECONDS)) {
        const fullCast = round.casts.find(
          (rc) => rc.pid === cast.pid && rc.t === cast.t && rc.ability === cast.ability
        );
        if (fullCast && (fullCast.phase === "buy" || fullCast.t < 0)) continue;
        if (abilityFilter !== "all" && (abilityFilter === "buy" || cast.cat !== abilityFilter)) continue;
        const cp = px(cast.x, cast.y);
        if (!cp) continue;
        const cColor = ABILITY_CATEGORY_COLOR[cast.cat] ?? ABILITY_CATEGORY_COLOR.other;
        ctx.save();
        ctx.globalAlpha = Math.max(0.18, 1 - cast.progress);
        if (cast.cat === "smoke" || cast.cat === "molly" || cast.cat === "stall") {
          ctx.fillStyle = cColor;
          ctx.globalAlpha = Math.max(0.1, (1 - cast.progress) * 0.28);
          ctx.beginPath();
          ctx.arc(cp[0], cp[1], 18 + cast.progress * 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = Math.max(0.22, 1 - cast.progress);
        }
        ctx.strokeStyle = cColor;
        ctx.lineWidth = cast.cat === "placeable" ? 2.5 : 2;
        ctx.beginPath();
        ctx.arc(cp[0], cp[1], 10 + cast.progress * 12, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#e0f2fe";
        ctx.font = "700 10px system-ui, sans-serif";
        ctx.textAlign = "center";
        drawUprightText(titleCase(cast.ability).slice(0, 12), cp[0], cp[1], -14);
        ctx.restore();
      }
    }

    if (eventSnapshots && hasPositions && activeSnap) {
      const snap = activeSnap;

      // 1. Prior deaths (dimmed X ghosts)
      for (const pd of snap.priorDeaths) {
        const dp = px(pd.xy[0], pd.xy[1]);
        if (!dp) continue;
        const pInfo = playersById[pd.id];
        ctx.save();
        ctx.strokeStyle = sideColor(pInfo?.side, pd.tid ?? undefined);
        ctx.globalAlpha = 0.6;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(dp[0] - 6, dp[1] - 6);
        ctx.lineTo(dp[0] + 6, dp[1] + 6);
        ctx.moveTo(dp[0] + 6, dp[1] - 6);
        ctx.lineTo(dp[0] - 6, dp[1] + 6);
        ctx.stroke();
        ctx.restore();
      }

      // 2. Spike state (bright while planted, ghosted after boom/defuse)
      if (snap.spike.state !== "none" && snap.spike.xy) {
        const sp = px(snap.spike.xy[0], snap.spike.xy[1]);
        if (sp) {
          ctx.save();
          ctx.globalAlpha = snap.spike.ghosted ? 0.35 : 1;
          ctx.fillStyle = snap.spike.state === "defused" ? DEF_COLOR : "#f59e0b";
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
          if (snap.spike.state === "planted" && snap.spike.plantRemaining != null) {
            ctx.fillStyle = "#fef3c7";
            ctx.font = "800 11px system-ui, sans-serif";
            ctx.textAlign = "center";
            drawUprightText(`${snap.spike.plantRemaining.toFixed(1)}s`, sp[0], sp[1], -14);
          }
          ctx.restore();
        }
      }

      // 3. Per-event directional view cones (only living players at this exact event)
      if (showAim) {
        for (const l of snap.living) {
          if (!l.aim || (l.isActor && snap.killLine)) continue;
          const info = playersById[l.id];
          const from = px(l.xy[0], l.xy[1]);
          const to = px(l.xy[0] + l.aim.dx * aimReach, l.xy[1] + l.aim.dy * aimReach);
          if (!info || !from || !to) continue;
          const len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
          const ux = (to[0] - from[0]) / len;
          const uy = (to[1] - from[1]) / len;
          const reach = 64;
          const ang = (Math.PI / 180) * 24;
          const ldx = ux * Math.cos(-ang) - uy * Math.sin(-ang);
          const ldy = ux * Math.sin(-ang) + uy * Math.cos(-ang);
          const rdx = ux * Math.cos(ang) - uy * Math.sin(ang);
          const rdy = ux * Math.sin(ang) + uy * Math.cos(ang);
          ctx.save();
          ctx.globalAlpha = l.isActor ? 0.55 : 0.35;
          ctx.fillStyle = sideColor(info.side, info.tid);
          ctx.beginPath();
          ctx.moveTo(from[0], from[1]);
          ctx.lineTo(from[0] + ldx * reach, from[1] + ldy * reach);
          ctx.lineTo(from[0] + rdx * reach, from[1] + rdy * reach);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        }
      }

      // 4. Active kill line (dashed amber vector matching vlr.gg)
      if (snap.killLine) {
        const kf = px(snap.killLine.from[0], snap.killLine.from[1]);
        const kt = px(snap.killLine.to[0], snap.killLine.to[1]);
        if (kf && kt) {
          ctx.save();
          ctx.strokeStyle = "#fbbf24";
          ctx.lineWidth = 3;
          ctx.setLineDash([7, 5]);
          ctx.beginPath();
          ctx.moveTo(kf[0], kf[1]);
          ctx.lineTo(kt[0], kt[1]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
      }

      // 5. Living players at active event (actor gets amber halo, non-actors slightly dimmed)
      for (const l of snap.living) {
        const p = px(l.xy[0], l.xy[1]);
        const info = playersById[l.id];
        if (!p || !info) continue;
        const color = sideColor(info.side, info.tid);
        const focused = focusPlayerId === l.id;
        ctx.save();
        ctx.globalAlpha = l.isActor || focused ? 1 : 0.72;
        if (l.isActor) {
          ctx.beginPath();
          ctx.arc(p[0], p[1], 18, 0, Math.PI * 2);
          ctx.strokeStyle = "#fbbf24";
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
        if (focused) {
          ctx.beginPath();
          ctx.arc(p[0], p[1], 21, 0, Math.PI * 2);
          ctx.strokeStyle = "#fde047";
          ctx.lineWidth = 2.5;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(p[0], p[1], 14, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        const icon = agentImgs[normalizeAgent(info.agent)];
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
        if (showNames) {
          ctx.fillStyle = "#f8fafc";
          ctx.font = "700 11px system-ui, sans-serif";
          ctx.textAlign = "center";
          drawUprightText(info.name, p[0], p[1], 24);
        }
        ctx.restore();
      }

      // 6. Current event victim portrait + X marker
      if (snap.currentVictim) {
        const vp = px(snap.currentVictim.xy[0], snap.currentVictim.xy[1]);
        const vInfo = playersById[snap.currentVictim.id];
        if (vp && vInfo) {
          const vColor = sideColor(vInfo.side, snap.currentVictim.tid ?? vInfo.tid);
          ctx.save();
          ctx.beginPath();
          ctx.arc(vp[0], vp[1], 14, 0, Math.PI * 2);
          ctx.fillStyle = vColor;
          ctx.fill();
          const vIcon = agentImgs[normalizeAgent(vInfo.agent)];
          if (vIcon && vIcon.complete && vIcon.naturalWidth > 0) {
            ctx.save();
            ctx.globalAlpha = 0.7;
            ctx.beginPath();
            ctx.arc(vp[0], vp[1], 11.5, 0, Math.PI * 2);
            ctx.clip();
            if (mapRotationDeg === 180) {
              ctx.translate(vp[0], vp[1]);
              ctx.rotate(Math.PI);
              ctx.drawImage(vIcon, -11.5, -11.5, 23, 23);
            } else {
              ctx.drawImage(vIcon, vp[0] - 11.5, vp[1] - 11.5, 23, 23);
            }
            ctx.restore();
          }
          ctx.strokeStyle = "#f8fafc";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(vp[0] - 5, vp[1] - 5);
          ctx.lineTo(vp[0] + 5, vp[1] + 5);
          ctx.moveTo(vp[0] + 5, vp[1] - 5);
          ctx.lineTo(vp[0] - 5, vp[1] + 5);
          ctx.stroke();
          if (showNames) {
            ctx.fillStyle = "#fca5a5";
            ctx.font = "700 11px system-ui, sans-serif";
            ctx.textAlign = "center";
            drawUprightText(vInfo.name, vp[0], vp[1], 24);
          }
          ctx.restore();
        }
      }
    } else {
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
  }, [viewMode, rep, round, t, img, playersById, sideColor, agentImgs, iconTick, showAim, showTrails, showAbilities, abilityFilter, showNames, showCallouts, canLoadMap, zoom, pan, mapRotationDeg, focusPlayerId, spikeState, hasPositions, isMinimap, eventSnapshots, eventTimes, activeSnap]);

  const stampedRoundNums = useMemo(() => {
    const set = new Set<number>((vodCal.roundTimestamps ?? []).map((rt) => rt.round_n));
    for (const r of rep.rounds) {
      if (typeof r.vod_start_s === "number") set.add(r.n);
    }
    return set;
  }, [rep.rounds, vodCal.roundTimestamps]);

  if (!round) return <div className="p-4 text-sm text-slate-500">No round telemetry available.</div>;

  const t1Id = teamIds[0];
  const t2Id = teamIds[1];
  const score1 = rep.rounds.filter((r) => r.n <= round.n && r.winner === t1Id).length;
  const score2 = rep.rounds.filter((r) => r.n <= round.n && r.winner === t2Id).length;
  const attackers = round.players.filter((p) => p.side === "attacker" || round.sides[p.tid] === "attacker");
  const defenders = round.players.filter((p) => p.side === "defender" || round.sides[p.tid] === "defender");
  const castsSorted = useMemo(
    () => (round ? [...round.casts].sort((a, b) => a.t - b.t) : []),
    [round]
  );
  const castsByPlayer = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of castsSorted) {
      counts[c.pid] = (counts[c.pid] ?? 0) + 1;
    }
    return counts;
  }, [castsSorted]);

  const killsSorted = [...round.kills].sort((a, b) => a.t - b.t);

  const renderRosterRow = (p: ReplayPlayer, side: "attacker" | "defender") => {
    const rawStatus = playerStatusAt(round, p.id, t);
    const alive = discreteDeadIds ? !discreteDeadIds.has(p.id) : rawStatus.alive;
    const status = discreteDeadIds
      ? { ...rawStatus, alive, hp: alive ? (rawStatus.hp > 0 ? rawStatus.hp : 100) : 0 }
      : rawStatus;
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
          status.alive ? "border-slate-800/90 bg-[#071022]/90" : "border-slate-900 bg-[#040914]/60 opacity-45"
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
          <span className="flex flex-shrink-0 items-center gap-1.5 tabular-nums">
            {(castsByPlayer[p.id] ?? 0) > 0 && (
              <span
                data-testid={`player-casts-${p.id}`}
                className="rounded bg-sky-900/80 px-1 text-[9px] font-bold text-sky-300"
                title={`${castsByPlayer[p.id]} abilities cast this round`}
              >
                {castsByPlayer[p.id]} util
              </span>
            )}
            <span>${p.money ?? 0}</span>
            {typeof p.ult === "number" && (
              <span
                className="rounded bg-amber-900/60 px-1 text-[9px] font-bold text-amber-300"
                title={`Ultimate points: ${p.ult}`}
              >
                U{p.ult}
              </span>
            )}
          </span>
        </div>
      </button>
    );
  };

  return (
    <div
      data-testid="vlr-replay-root"
      className="vlr-surface h-full flex-1 min-w-0 min-h-0 overflow-x-hidden flex flex-col gap-2 rounded-xl border border-slate-800 bg-[#0b1426] p-2.5 text-slate-100 shadow-[0_12px_36px_-12px_rgba(2,6,23,0.75)]"
    >
      {metaBanner && (
        <div className="flex-shrink-0 rounded-lg border border-slate-800 bg-[#071022]/85 px-3 py-1 text-xs text-slate-300">{metaBanner}</div>
      )}

      {/* Match Header & Half-Time / OT Round Strip */}
      <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="flex items-center gap-3 text-sm font-black">
          <span style={{ color: sideColor(round.sides[t1Id], t1Id) }}>{rep.teams[t1Id] ?? "Team 1"}</span>
          <span className="rounded bg-slate-900 px-2 py-0.5 tabular-nums text-white">
            {score1} : {score2}
          </span>
          <span style={{ color: sideColor(round.sides[t2Id], t2Id) }}>{rep.teams[t2Id] ?? "Team 2"}</span>
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{titleCase(rep.map)}</span>
        </div>

        <div className="flex max-w-full items-center gap-1 overflow-x-auto pb-0.5" role="tablist" aria-label="Rounds">
          {rep.rounds.map((r) => {
            const winSide = r.winner ? r.sides[r.winner] : undefined;
            const bg = winSide === "attacker" ? ATK_COLOR : winSide === "defender" ? DEF_COLOR : "#475569";
            const halfBreak = r.n === 13 || (r.n > 24 && r.n % 2 === 1);
            const stamped = isVodMode && stampedRoundNums.has(r.n);
            const vodStart = isVodMode ? vodTimeForReplay(r.n, 0, rep.rounds, vodCal) : null;
            return (
              <React.Fragment key={r.n}>
                {halfBreak && <span aria-hidden="true" className="mx-1 h-6 w-px flex-shrink-0 bg-slate-700" />}
                <button
                  ref={(el) => {
                    roundTabRefs.current[r.n] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={r.n === round.n}
                  data-stamped={stamped ? "true" : "false"}
                  title={vodStart != null ? `Round ${r.n} (VOD ${clock(vodStart)})` : `Round ${r.n}`}
                  onClick={() => (isVodMode ? setVodRound(r.n) : setReplayRound(r.n))}
                  className={`relative h-7 min-w-[30px] flex-none rounded px-1 text-[10px] font-bold leading-tight text-white ${
                    r.n === round.n ? "ring-2 ring-white" : "opacity-80 hover:opacity-100"
                  }`}
                  style={{ backgroundColor: bg }}
                >
                  {stamped && (
                    <span
                      aria-hidden="true"
                      className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-emerald-300"
                    />
                  )}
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
        className="flex-1 min-h-0 grid grid-cols-1 gap-3 lg:grid-cols-[220px_minmax(0,1fr)_260px]"
      >
        <section
          aria-label="Attackers roster"
          className="min-w-0 min-h-0 overflow-y-auto space-y-1.5 pr-1"
        >
          <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#fa4454]">Attackers</div>
          {attackers.map((p) => renderRosterRow(p, "attacker"))}
        </section>

        <div
          data-testid="vlr-center-column"
          className="min-w-0 min-h-0 flex flex-col gap-2"
        >
          <div className="flex-shrink-0 flex flex-wrap items-center justify-between gap-1">
            <div className="flex flex-wrap gap-1">
              <div className="inline-flex rounded-md border border-slate-700 bg-slate-950 p-0.5">
                <button
                  type="button"
                  data-testid="vlr-mode-replay"
                  aria-pressed={viewMode === "replay"}
                  onClick={() => switchViewMode("replay")}
                  className={`rounded px-2 py-0.5 text-[11px] font-bold transition-colors ${
                    viewMode === "replay"
                      ? "bg-sky-500/25 text-sky-100 ring-1 ring-sky-400/60"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  2D Replay
                </button>
                <button
                  type="button"
                  data-testid="vlr-mode-vod"
                  aria-pressed={viewMode === "vod"}
                  onClick={() => switchViewMode("vod")}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold transition-colors ${
                    viewMode === "vod"
                      ? "bg-sky-500/25 text-sky-100 ring-1 ring-sky-400/60"
                      : "text-slate-400 hover:text-slate-200"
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
              </div>
              {viewMode === "replay" && (() => {
                const filterItems = [
                  { label: "Names", active: showNames, toggle: () => setShowNames((v) => !v), testId: undefined },
                  { label: "Callouts", active: showCallouts, toggle: () => setShowCallouts((v) => !v), testId: "vlr-callouts-toggle" },
                  { label: "Trails", active: showTrails, toggle: () => setShowTrails((v) => !v), testId: undefined },
                  { label: "Abilities", active: showAbilities, toggle: () => setShowAbilities((v) => !v), testId: undefined },
                  { label: "Aim & Shots", active: showAim, toggle: () => setShowAim((v) => !v), testId: undefined },
                ];
                const activeCount = filterItems.filter((item) => item.active).length;
                return (
                  <div ref={filterMenuRef} className="relative">
                    <button
                      type="button"
                      data-testid="vlr-filter-btn"
                      aria-haspopup="menu"
                      aria-expanded={filterMenuOpen}
                      onClick={() => setFilterMenuOpen((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                        filterMenuOpen
                          ? "border-sky-400 bg-sky-500/25 text-sky-100"
                          : "border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-500/70"
                      }`}
                    >
                      <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                      Filter
                      <span className="rounded bg-slate-800 px-1 text-[10px] font-bold tabular-nums text-sky-300">
                        {activeCount}/{filterItems.length}
                      </span>
                    </button>
                    {filterMenuOpen && (
                      <div
                        role="menu"
                        aria-label="Replay overlay filters"
                        data-testid="vlr-filter-menu"
                        className="absolute left-0 top-full z-50 mt-1 min-w-[168px] rounded-lg border border-sky-700/70 bg-slate-950/95 p-1.5 shadow-xl backdrop-blur"
                      >
                        {filterItems.map((item) => (
                          <button
                            key={item.label}
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={item.active}
                            data-testid={item.testId}
                            onClick={item.toggle}
                            className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[11px] font-semibold text-slate-200 hover:bg-slate-800/80"
                          >
                            <span>{item.label}</span>
                            <span
                              className={`h-2 w-2 rounded-full ${
                                item.active ? "bg-sky-400 shadow-[0_0_6px_rgba(56,189,248,0.8)]" : "bg-slate-700"
                              }`}
                            />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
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
            </div>
            {viewMode === "replay" && (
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
            )}
          </div>

          {drawMenuOpen && (
            <div className="flex-shrink-0">
              <TelestrationToolbar
                tool={drawTool}
                onToolChange={setDrawTool}
                color={drawColor}
                onColorChange={setDrawColor}
                canUndo={isVodMode ? vodStrokes.length > 0 : radarStrokes.length > 0}
                onUndo={() => {
                  if (isVodMode) setVodStrokes((s) => s.slice(0, -1));
                  else setRadarStrokes((s) => s.slice(0, -1));
                }}
                canClear={isVodMode ? vodStrokes.length > 0 : radarStrokes.length > 0}
                onClear={() => {
                  if (isVodMode) setVodStrokes([]);
                  else setRadarStrokes([]);
                }}
              />
            </div>
          )}

          <div
            data-testid="vlr-stage-wrapper"
            className={
              isVodMode
                ? "flex-1 min-h-0 flex flex-col overflow-y-auto"
                : "flex-1 min-h-0 flex items-center justify-center [container-type:size]"
            }
          >
            {isVodMode ? (
              <VodSyncPanel
                seriesId={rep.series_id}
                gameId={rep.game_id}
                vodMeta={rep.vod}
                roundN={vodRoundObj.n}
                roundOffsetS={vodRoundObj.offset_s ?? 0}
                rounds={rep.rounds}
                t={vodT}
                playing={vodPlaying}
                speed={vodSpeed}
                seekRequest={vodSeekRequest}
                onSeekReplay={handleVodInternalSeek}
                onPlayingChange={setVodPlaying}
                onVodTimeChange={setVodActualTimeS}
                onVideoClockChange={setVodClockActive}
                onCalibrationChange={setVodCal}
                mapName={rep.map}
                mapBounds={rep.bounds}
                mapImage={img}
                activeRound={vodRoundObj}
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
                  </>
                }
              />
            ) : (
              <div className="relative aspect-square w-[min(100cqw,100cqh)] h-[min(100cqw,100cqh)] overflow-hidden rounded-xl border border-slate-800 bg-[#040a16] shadow-[0_8px_28px_-8px_rgba(2,6,23,0.85)]">
                {eventSnapshots && (
                  <div
                    data-testid="vlr-snapshot-hint"
                    className="pointer-events-none absolute left-2 top-2 z-30 rounded bg-slate-950/80 px-2 py-1 text-[10px] font-semibold text-slate-300"
                  >
                    Positions from vlr.gg at each kill / plant / defuse
                    {(() => {
                      const upcoming = eventTimes.find((et) => et > replayT + 1e-3);
                      return upcoming !== undefined ? ` · next event ${clock(upcoming)}` : " · last event";
                    })()}
                    <span className="ml-1 text-slate-500">(↑/↓ to step)</span>
                  </div>
                )}
                {!eventSnapshots && hasPositions && (() => {
                  const atkAlive = attackers.filter((p) => playerStatusAt(round, p.id, t).alive).length;
                  const defAlive = defenders.filter((p) => playerStatusAt(round, p.id, t).alive).length;
                  const buyCount = round.casts.filter((c) => c.phase === "buy" || c.t < 0).length;
                  const phaseLabel =
                    spikeState.state === "planted"
                      ? "POST-PLANT"
                      : t <= 1.0
                        ? "BARRIER DROP"
                        : t <= 20.0
                          ? "EARLY SETUP"
                          : t <= 55.0
                            ? "MID-ROUND"
                            : "LATE ROUND";
                  return (
                    <div
                      data-testid="grid-phase-badge"
                      className="pointer-events-none absolute left-2 top-2 z-30 flex items-center gap-1.5 rounded bg-slate-950/85 px-2 py-1 text-[10px] font-bold text-slate-200 ring-1 ring-slate-700/70"
                    >
                      <span className="tabular-nums text-[#fa4454]">{atkAlive}</span>
                      <span className="text-slate-500">v</span>
                      <span className="tabular-nums text-[#14b8a6]">{defAlive}</span>
                      <span className="text-slate-600">|</span>
                      <span className="text-sky-300">{phaseLabel}</span>
                      {buyCount > 0 && (
                        <>
                          <span className="text-slate-600">|</span>
                          <span className="text-violet-300">{buyCount} buy util</span>
                        </>
                      )}
                    </div>
                  );
                })()}
                {!hasPositions && (
                  <div
                    data-testid="vlr-no-positions-hint"
                    className="pointer-events-none absolute left-2 top-2 z-30 max-w-[80%] rounded bg-slate-950/80 px-2 py-1 text-[10px] font-semibold text-amber-200"
                  >
                    No player positions available for this GRID round; showing event timeline only.
                  </div>
                )}
                <canvas
                  ref={canvasRef}
                  data-testid="vlr-replay-canvas"
                  width={MAP_SIZE}
                  height={MAP_SIZE}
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
                  className={`block h-full w-full ${zoom > 1 ? "cursor-grab" : "cursor-default"}`}
                  aria-label={`2D replay of round ${replayRoundObj.n} on ${rep.map}`}
                />
                <TelestrationOverlay
                  tool={drawTool}
                  color={drawColor}
                  strokes={radarStrokes}
                  onStrokesChange={setRadarStrokes}
                  width={MAP_SIZE}
                  height={MAP_SIZE}
                />
              </div>
            )}
          </div>

          {/* Center-Column VLR Timeline Scrubber Bar */}
          <VodRoundScrubber
            round={round}
            t={t}
            maxDuration={scrubberDuration}
            playing={playing}
            speed={speed}
            sliderRef={sliderRef}
            killsSorted={killsSorted}
            playersById={playersById}
            sideColor={sideColor}
            showAutoSkip={showAutoSkip}
            nextRoundN={nextRoundObj?.n ?? null}
            onTogglePlay={() => setActivePlaying((p) => !p)}
            onScrub={handleScrub}
            onSpeedChange={setActiveSpeed}
            onSkipToNextRound={() => nextRoundObj && setActiveRound(nextRoundObj.n)}
            onDismissAutoSkip={() => setVodAutoSkipDismissedRound(round.n)}
          />
        </div>

        <div className="min-w-0 min-h-0 overflow-y-auto space-y-2 pr-1">
          <section aria-label="Defenders roster" className="min-w-0 space-y-1.5">
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#14b8a6]">Defenders</div>
            {defenders.map((p) => renderRosterRow(p, "defender"))}
          </section>

          <VlrEventFeed
            round={round}
            map={rep.map}
            coordSpace={rep.coord_space}
            bounds={rep.bounds}
            callouts={rep.callouts}
            playersById={playersById}
            feedEvents={feedEvents}
            activeEventIdx={activeEventIdx}
            currentT={t}
            discreteMode={eventSnapshots}
            brokenWeaponIcons={brokenWeaponIcons}
            onBrokenIcon={(src) => setBrokenWeaponIcons((b) => ({ ...b, [src]: true }))}
            sideColor={sideColor}
            onSelectEvent={handleSelectEvent}
            onStepEvent={stepEvent}
          />

          {(!eventSnapshots || castsSorted.length > 0) && (() => {
            const visibleCasts = castsSorted.filter((c) => {
              if (abilityFilter === "all") return true;
              if (abilityFilter === "buy") return c.phase === "buy" || c.t < 0;
              return c.cat === abilityFilter;
            });
            return (
              <section
                aria-label="Ability feed"
                data-testid="vlr-ability-feed"
                className="rounded-lg border border-slate-800/90 bg-[#071022]/85 p-2"
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-sky-300">
                    Abilities (Round {round.n})
                  </span>
                  <span className="text-[10px] font-bold tabular-nums text-slate-400">
                    {visibleCasts.length}/{castsSorted.length}
                  </span>
                </div>
                {castsSorted.length > 0 && (
                  <div className="mb-1.5 flex flex-wrap gap-1" role="group" aria-label="Filter abilities">
                    {ABILITY_FILTERS.map((af) => {
                      const active = abilityFilter === af.id;
                      const dotColor = ABILITY_CATEGORY_COLOR[af.id];
                      return (
                        <button
                          key={af.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setAbilityFilter(af.id)}
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide transition-colors ${
                            active
                              ? "bg-sky-500/30 text-sky-100 ring-1 ring-sky-400/70"
                              : "bg-slate-900 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {dotColor && (
                            <span
                              aria-hidden="true"
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: dotColor }}
                            />
                          )}
                          {af.label}
                        </button>
                      );
                    })}
                  </div>
                )}
                {visibleCasts.length === 0 ? (
                  <p className="text-[11px] text-slate-400">
                    {castsSorted.length === 0
                      ? "No ability casts recorded for this round."
                      : "No abilities match this filter."}
                  </p>
                ) : (
                  <ul className="max-h-56 space-y-1 overflow-y-auto pr-0.5 text-xs">
                    {visibleCasts.map((c, idx) => {
                      const caster = playersById[c.pid];
                      const isBuy = c.phase === "buy" || c.t < 0;
                      const active = isBuy || t >= c.t;
                      const catColor = ABILITY_CATEGORY_COLOR[c.cat] ?? ABILITY_CATEGORY_COLOR.other;
                      return (
                        <li key={`cast-${idx}-${c.pid}-${c.t}-${c.ability}`}>
                          <button
                            type="button"
                            data-testid={`ability-item-${idx}`}
                            onClick={() => handleScrub(Math.max(0, c.t))}
                            className={`flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left transition-colors hover:bg-slate-800/80 ${
                              active ? "bg-slate-800/50" : "opacity-55"
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className="h-2 w-2 flex-shrink-0 rounded-full"
                              style={{ backgroundColor: catColor }}
                            />
                            <span className="w-8 flex-shrink-0 tabular-nums text-[10px] text-slate-400">
                              {fmtCastClock(c.t)}
                            </span>
                            {isBuy && (
                              <span className="flex-shrink-0 rounded bg-violet-900/80 px-1 text-[8px] font-bold uppercase text-violet-200">
                                Buy
                              </span>
                            )}
                            <span
                              className="vlr-truncate max-w-[66px] flex-shrink-0 font-bold"
                              style={{ color: sideColor(caster?.side, caster?.tid) }}
                            >
                              {caster?.name ?? "?"}
                            </span>
                            <span className="vlr-truncate min-w-0 flex-1 font-semibold text-sky-200">
                              {titleCase(c.ability)}
                            </span>
                            {c.loc && (
                              <span className="flex-shrink-0 rounded bg-slate-800/90 px-1 text-[9px] font-medium text-slate-300">
                                {c.loc}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })()}
        </div>
      </div>
    </div>
  );
}
