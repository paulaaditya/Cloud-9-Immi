"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Film, Link2, RotateCcw, ScanSearch, Upload } from "lucide-react";
import { analyzeVodUrl } from "../lib/api";
import { clock } from "../lib/replayMath";
import type { ReplayData, ReplayRound, VodMetadata } from "../types/replay";
import {
  computeRound1Anchor,
  defaultVodCalibration,
  effectiveNudge,
  loadSavedVodCalibration,
  parseYouTubeId,
  parseYouTubeTimeParam,
  reconcilePausesFromVodDuration,
  replayTimeToVodTime,
  effectiveRoundOffsetS,
  vodTimeForReplay,
  resolveVodMoment,
  saveVodCalibration,
  type ReplayRoundTimingLike,
  type VodCalibration,
  type VodPhase,
} from "../lib/vodSync";

interface YtPlayerLike {
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  getCurrentTime: () => number;
  getDuration?: () => number;
  setPlaybackRate: (rate: number) => void;
  getPlayerState: () => number;
  destroy?: () => void;
}

interface YtWindow extends Window {
  YT?: {
    Player: new (
      el: HTMLElement | string,
      opts: {
        width?: number | string;
        height?: number | string;
        events?: {
          onReady?: (e: { target: YtPlayerLike }) => void;
          onStateChange?: (e: { data: number; target: YtPlayerLike }) => void;
          onError?: (e: { data: number; target: YtPlayerLike }) => void;
        };
      }
    ) => YtPlayerLike;
    ready?: (cb: () => void) => void;
  };
  onYouTubeIframeAPIReady?: () => void;
}

/** Single source of truth for replay -> VOD time, shared with resolveVodMoment's segment model. */
function mapReplayToVod(
  rounds: ReadonlyArray<ReplayRoundTimingLike>,
  roundN: number,
  roundOffsetS: number,
  t: number,
  cal: VodCalibration,
  roundVodStartS?: number | null
): number {
  return vodTimeForReplay(roundN, t, rounds, cal) ?? replayTimeToVodTime(roundN, roundOffsetS, t, cal, roundVodStartS);
}

const YT_IFRAME_API_SRC = "https://www.youtube.com/iframe_api";
let ytApiPromise: Promise<void> | null = null;

function ensureYouTubeIframeApi(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const win = window as YtWindow;
  if (win.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    let settled = false;
    let timeoutId: number | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (!ok || !win.YT?.Player) {
        ytApiPromise = null;
      }
      resolve();
    };

    const prevReady = win.onYouTubeIframeAPIReady;
    win.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      finish(true);
    };

    if (typeof win.YT?.ready === "function") {
      win.YT.ready(() => finish(true));
    }

    document
      .querySelectorAll(`script[src="${YT_IFRAME_API_SRC}"][data-yt-failed="1"]`)
      .forEach((el) => el.remove());
    const activeScript = document.querySelector(`script[src="${YT_IFRAME_API_SRC}"]`) as HTMLScriptElement | null;
    if (!activeScript) {
      const script = document.createElement("script");
      script.src = YT_IFRAME_API_SRC;
      script.async = true;
      script.onerror = () => {
        script.setAttribute("data-yt-failed", "1");
        finish(false);
      };
      document.head.appendChild(script);
    } else {
      activeScript.addEventListener(
        "error",
        () => {
          activeScript.setAttribute("data-yt-failed", "1");
          finish(false);
        },
        { once: true }
      );
    }

    timeoutId = window.setTimeout(() => finish(Boolean(win.YT?.Player)), 10000);
  });
  return ytApiPromise;
}

export interface VodSeekRequest {
  roundN: number;
  t: number;
  nonce: number;
  autoPlay?: boolean;
}

export interface VodSyncPanelProps {
  seriesId: string;
  gameId: string;
  vodMeta?: VodMetadata | null;
  roundN: number;
  roundOffsetS: number;
  rounds: ReadonlyArray<ReplayRoundTimingLike>;
  t: number;
  playing: boolean;
  speed: number;
  seekRequest?: VodSeekRequest | null;
  onSeekReplay: (roundN: number, t: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onVodTimeChange?: (sec: number | null) => void;
  /**
   * Fires true when a ready video player is acting as the master clock (vods.space-style):
   * replay time is derived from the video's currentTime, so the host must stop its own timer.
   */
  onVideoClockChange?: (active: boolean) => void;
  onCalibrationChange?: (cal: VodCalibration) => void;
  mediaOverlay?: React.ReactNode;
  mapName?: string;
  mapBounds?: ReplayData["bounds"];
  mapImage?: HTMLImageElement | null;
  activeRound?: ReplayRound;
  mapOrientationDeg?: 0 | 180;
  onMapOrientationChange?: (deg: 0 | 180) => void;
}

const DRIFT_RESYNC_THRESHOLD_S = 1.5;
const REVERSE_SYNC_THRESHOLD_S = 1.6;
// Seeks are treated as "in flight" until the player reports the target time (early release) or this
// guard expires. YouTube seeks routinely take >450ms to land, which used to let stale pre-seek
// times leak back into the replay and snap the round selection back.
const OUTBOUND_ECHO_GUARD_MS = 1200;
const YOUTUBE_JUMP_THRESHOLD_S = 0.75;
// YouTube's getCurrentTime() is interpolated per call, so polling at ~30Hz yields a smooth master clock.
const YOUTUBE_POLL_MS = 33;
const ECHO_MATCH_EPS_S = 0.25;
// Extra time we keep waiting for a queued seek while YouTube is still buffering (state 3).
const SEEK_BUFFER_GRACE_MS = 4000;
const ECHO_HISTORY = 6;
const PLAY_STATE_SUPPRESS_MS = 250;

const PHASE_LABEL: Record<VodPhase, string> = {
  live: "Live",
  buy: "Buy",
  timeout: "Tac Timeout",
  pause: "Tech Pause",
  post: "Post-Round",
  prematch: "Pre-Match",
};

const PHASE_BADGE_CLASS: Record<VodPhase, string> = {
  live: "border-emerald-600/50 bg-emerald-600/15 text-emerald-300",
  buy: "border-sky-600/50 bg-sky-600/15 text-sky-300",
  timeout: "border-amber-500/60 bg-amber-500/15 text-amber-200",
  pause: "border-rose-500/60 bg-rose-500/15 text-rose-200",
  post: "border-slate-700 bg-slate-900 text-slate-300",
  prematch: "border-slate-700 bg-slate-900 text-slate-400",
};

export function VodSyncPanel({
  seriesId,
  gameId,
  vodMeta,
  roundN,
  roundOffsetS,
  rounds,
  t,
  playing,
  speed,
  seekRequest,
  onSeekReplay,
  onPlayingChange,
  onVodTimeChange,
  onVideoClockChange,
  onCalibrationChange,
  mediaOverlay,
  mapName,
  mapBounds,
  mapImage,
  activeRound,
  mapOrientationDeg = 0,
  onMapOrientationChange,
}: VodSyncPanelProps) {
  const iframeId = useId();
  const mediaContainerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const ytPlayerRef = useRef<YtPlayerLike | null>(null);
  const ytReadyRef = useRef<boolean>(false);
  const pendingSyncRef = useRef<{
    roundN: number;
    roundOffsetS: number;
    t: number;
    cal: VodCalibration;
  } | null>(null);
  const localBlobUrlRef = useRef<string | null>(null);
  const suppressPlayStateUntilRef = useRef<number>(0);
  const outboundLockUntilRef = useRef<number>(0);
  const outboundTargetRef = useRef<number | null>(null);
  const seekRetriesRef = useRef<number>(0);
  // Recent (round, t) positions this panel pushed into the replay from the video clock. When the
  // replay re-renders with one of these it is an echo of the video, not a user seek, so we must not
  // seek the video again (that feedback loop caused jitter and round snap-backs).
  const echoesRef = useRef<Array<{ roundN: number; t: number }>>([]);

  const lastPlayRef = useRef<boolean | null>(null);
  const lastRateRef = useRef<number | null>(null);
  const lastRoundNRef = useRef<number | null>(null);
  const lastCalRef = useRef<VodCalibration | null>(null);
  const lastSyncEnabledRef = useRef<boolean>(true);
  const lastPolledYtTimeRef = useRef<number | null>(null);
  const prevDrivenTRef = useRef<number | null>(null);

  const [cal, setCal] = useState<VodCalibration>(() => loadSavedVodCalibration(seriesId, gameId, vodMeta));
  const [urlDraft, setUrlDraft] = useState<string>(() => cal.customUrl || vodMeta?.url || "");
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const [syncEnabled, setSyncEnabled] = useState<boolean>(true);
  const [ytOriginParam, setYtOriginParam] = useState<string | null>(null);
  const [ytReady, setYtReady] = useState<boolean>(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [vodDurationS, setVodDurationS] = useState<number | null>(null);
  const [livePhase, setLivePhase] = useState<VodPhase>("live");
  const [detectingRounds, setDetectingRounds] = useState<boolean>(false);
  const syncFeedbackTimerRef = useRef<number | null>(null);
  const pendingRoundLockRef = useRef<{ roundN: number; until: number } | null>(null);
  const pollSuppressUntilRef = useRef<number>(0);
  const playRetryTimerRef = useRef<number | null>(null);
  const lastSeekNonceRef = useRef<number | null>(null);
  const pendingEchoRoundRef = useRef<{ roundN: number; until: number } | null>(null);

  const stopPlayRetry = useCallback(() => {
    if (playRetryTimerRef.current !== null) {
      window.clearInterval(playRetryTimerRef.current);
      playRetryTimerRef.current = null;
    }
  }, []);

  const startPlayRetry = useCallback(() => {
    stopPlayRetry();
    if (!ytPlayerRef.current) return;
    let tries = 0;
    const attempt = () => {
      const yt = ytPlayerRef.current;
      if (!yt || tries >= 10) {
        stopPlayRetry();
        return;
      }
      tries += 1;
      try {
        if (typeof yt.getPlayerState === "function" && yt.getPlayerState() === 1) {
          stopPlayRetry();
          return;
        }
        suppressPlayStateUntilRef.current = Date.now() + PLAY_STATE_SUPPRESS_MS;
        yt.playVideo?.();
      } catch {
        // Ignore unready YT player state while retrying playback
      }
    };
    attempt();
    playRetryTimerRef.current = window.setInterval(attempt, 100);
  }, [stopPlayRetry]);

  useEffect(() => {
    const origin = window.location?.origin;
    setYtOriginParam(origin && origin.startsWith("http") ? `&origin=${encodeURIComponent(origin)}` : "");
  }, []);

  const latestRef = useRef({
    syncEnabled,
    roundN,
    roundOffsetS,
    rounds,
    t,
    playing,
    speed,
    cal,
    onSeekReplay,
    onPlayingChange,
    onVodTimeChange,
    mapName,
    mapBounds,
    activeRound,
    mapOrientationDeg,
    onMapOrientationChange,
  });
  latestRef.current = {
    syncEnabled,
    roundN,
    roundOffsetS,
    rounds,
    t,
    playing,
    speed,
    cal,
    onSeekReplay,
    onPlayingChange,
    onVodTimeChange,
    mapName,
    mapBounds,
    activeRound,
    mapOrientationDeg,
    onMapOrientationChange,
  };

  const isCalibrationActive = useCallback(
    (c: VodCalibration) =>
      Boolean(
        c.calibrated ||
          c.r1VodStartS > 0 ||
          Object.keys(c.roundNudges).length > 0 ||
          (c.roundTimestamps?.length ?? 0) > 0
      ),
    []
  );

  const resetSyncTracking = useCallback(() => {
    stopPlayRetry();
    lastPlayRef.current = null;
    lastRateRef.current = null;
    lastRoundNRef.current = null;
    lastCalRef.current = null;
    lastPolledYtTimeRef.current = null;
    prevDrivenTRef.current = null;
    outboundLockUntilRef.current = 0;
    outboundTargetRef.current = null;
    pendingSyncRef.current = null;
    pendingRoundLockRef.current = null;
    pollSuppressUntilRef.current = 0;
    pendingEchoRoundRef.current = null;
    echoesRef.current = [];
  }, [stopPlayRetry]);

  const pushReplayFromVod = useCallback((targetRoundN: number, targetT: number) => {
    const echoes = echoesRef.current;
    echoes.push({ roundN: targetRoundN, t: targetT });
    if (echoes.length > ECHO_HISTORY) echoes.splice(0, echoes.length - ECHO_HISTORY);
    // Guard intermediate React/Zustand render where prop roundN hasn't flipped to targetRoundN yet.
    if (targetRoundN !== latestRef.current.roundN) {
      pendingEchoRoundRef.current = { roundN: targetRoundN, until: Date.now() + 500 };
    }
    prevDrivenTRef.current = targetT;
    latestRef.current.onSeekReplay(targetRoundN, targetT);
  }, []);

  /** True while a seek we issued has not landed yet; releases early once the player reaches it. */
  const isSeekInFlight = useCallback((cur: number, playerState?: number) => {
    const target = outboundTargetRef.current;
    if (target != null && Math.abs(cur - target) <= 1.0) {
      outboundLockUntilRef.current = 0;
      outboundTargetRef.current = null;
      seekRetriesRef.current = 0;
      return false;
    }
    const now = Date.now();
    if (now < outboundLockUntilRef.current) return true;
    if (target == null) return false;
    // Guard expired but the player never reached our target. YouTube queues seeks issued while it is
    // still buffering a previous one (rapid round clicks), reporting the *old* time for seconds.
    // Keep holding while it buffers, and re-issue the seek once if it was dropped, instead of
    // treating the stale time as a user scrub and snapping the round selection back.
    if (playerState === 3 && now < outboundLockUntilRef.current + SEEK_BUFFER_GRACE_MS) {
      return true;
    }
    if (seekRetriesRef.current < 1 && ytPlayerRef.current) {
      seekRetriesRef.current += 1;
      try {
        ytPlayerRef.current.seekTo(target, true);
      } catch {
        // Ignore unready player
      }
      outboundLockUntilRef.current = now + OUTBOUND_ECHO_GUARD_MS;
      return true;
    }
    outboundTargetRef.current = null;
    seekRetriesRef.current = 0;
    return false;
  }, []);

  const vodNudgesKey = JSON.stringify(vodMeta?.round_nudges ?? null);
  const vodTimestampsKey = JSON.stringify(vodMeta?.round_timestamps ?? null);
  useEffect(() => {
    const loaded = loadSavedVodCalibration(seriesId, gameId, vodMeta);
    setCal(loaded);
    setUrlDraft(loaded.customUrl || vodMeta?.url || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesId, gameId, vodMeta?.url, vodMeta?.r1_start_s, vodNudgesKey, vodTimestampsKey]);

  useEffect(() => {
    onCalibrationChange?.(cal);
  }, [cal, onCalibrationChange]);

  useEffect(() => {
    return () => {
      stopPlayRetry();
      if (localBlobUrlRef.current) {
        URL.revokeObjectURL?.(localBlobUrlRef.current);
        localBlobUrlRef.current = null;
      }
      if (syncFeedbackTimerRef.current !== null) {
        window.clearTimeout(syncFeedbackTimerRef.current);
        syncFeedbackTimerRef.current = null;
      }
    };
  }, [stopPlayRetry]);

  const updateCal = useCallback(
    (updater: (prev: VodCalibration) => VodCalibration) => {
      setCal((prev) => {
        const next = updater(prev);
        saveVodCalibration(seriesId, gameId, next);
        return next;
      });
    },
    [seriesId, gameId]
  );

  const activeUrl = cal.customUrl || vodMeta?.url || "";
  const youtubeId = localVideoUrl ? null : parseYouTubeId(activeUrl);
  const currentNudge = effectiveNudge(roundN, cal.roundNudges);

  useEffect(() => {
    resetSyncTracking();
    setVodDurationS(null);
    setLivePhase("live");
  }, [localVideoUrl, youtubeId, resetSyncTracking]);

  const showSyncFeedback = useCallback((msg: string) => {
    setSyncFeedback(msg);
    if (syncFeedbackTimerRef.current !== null) {
      window.clearTimeout(syncFeedbackTimerRef.current);
    }
    syncFeedbackTimerRef.current = window.setTimeout(() => {
      syncFeedbackTimerRef.current = null;
      setSyncFeedback(null);
    }, 2500);
  }, []);

  const postYtIframeCommand = useCallback(
    (func: string, args: unknown[] = []) => {
      if (!youtubeId || ytReadyRef.current) return;
      try {
        iframeRef.current?.contentWindow?.postMessage(
          JSON.stringify({ event: "command", func, args }),
          "*"
        );
      } catch {
        // Ignore cross-origin postMessage errors
      }
    },
    [youtubeId]
  );

  const handleIframeLoad = useCallback(() => {
    // Wait for official YouTube IFrame API onReady rather than destroying and re-attaching at 800ms.
  }, []);

  const getVideoTime = useCallback((): number | null => {
    if (localVideoUrl && videoRef.current) {
      return Number.isFinite(videoRef.current.currentTime) ? videoRef.current.currentTime : 0;
    }
    if (youtubeId && ytPlayerRef.current) {
      try {
        const cur = ytPlayerRef.current.getCurrentTime();
        return Number.isFinite(cur) ? cur : 0;
      } catch {
        return null;
      }
    }
    return null;
  }, [localVideoUrl, youtubeId]);

  const driveVideo = useCallback(
    (
      targetSec: number,
      shouldPlay: boolean,
      rate: number,
      curRoundN: number,
      curCal: VodCalibration,
      curT: number,
      force = false
    ) => {
      const roundOrCalChanged = lastRoundNRef.current !== curRoundN || lastCalRef.current !== curCal;
      const syncJustEnabled = !lastSyncEnabledRef.current;
      const playChanged = force || syncJustEnabled || lastPlayRef.current !== shouldPlay;
      const rateChanged = force || syncJustEnabled || lastRateRef.current !== rate;

      const vid = videoRef.current;
      if (localVideoUrl && vid) {
        const cur = Number.isFinite(vid.currentTime) ? vid.currentTime : 0;
        const needsSeek =
          force ||
          syncJustEnabled ||
          roundOrCalChanged ||
          Math.abs(cur - targetSec) > DRIFT_RESYNC_THRESHOLD_S;

        if (needsSeek) {
          if (Math.abs(cur - targetSec) > 0.05) {
            const lockUntil = Date.now() + OUTBOUND_ECHO_GUARD_MS;
            outboundLockUntilRef.current = lockUntil;
            outboundTargetRef.current = targetSec;
            seekRetriesRef.current = 0;
            lastPolledYtTimeRef.current = null;
            vid.currentTime = targetSec;
          }
          latestRef.current.onVodTimeChange?.(targetSec);
        } else {
          latestRef.current.onVodTimeChange?.(cur);
        }
        if (rateChanged) {
          vid.playbackRate = rate;
        }
        if (playChanged) {
          suppressPlayStateUntilRef.current = Date.now() + PLAY_STATE_SUPPRESS_MS;
          if (shouldPlay && vid.paused) {
            const playPromise = vid.play?.();
            if (playPromise && typeof playPromise.catch === "function") {
              void playPromise.catch(() => {});
            }
          } else if (!shouldPlay && !vid.paused) {
            vid.pause?.();
          }
        }
        lastPlayRef.current = shouldPlay;
        lastRateRef.current = rate;
        lastRoundNRef.current = curRoundN;
        lastCalRef.current = curCal;
        lastSyncEnabledRef.current = true;
        prevDrivenTRef.current = curT;
        return;
      }

      if (youtubeId) {
        const yt = ytPlayerRef.current;
        if (!yt || !ytReadyRef.current) {
          pendingSyncRef.current = {
            roundN: curRoundN,
            roundOffsetS: latestRef.current.roundOffsetS,
            t: curT,
            cal: curCal,
          };
          postYtIframeCommand("seekTo", [targetSec, true]);
          if (playChanged) {
            if (shouldPlay) {
              postYtIframeCommand("playVideo", []);
            } else if (lastPlayRef.current === true) {
              postYtIframeCommand("pauseVideo", []);
            }
          }
          latestRef.current.onVodTimeChange?.(targetSec);
          return;
        }
        try {
          const cur = yt.getCurrentTime?.() ?? 0;
          const prevT = prevDrivenTRef.current;
          const explicitJump = prevT === null || Math.abs(curT - prevT) > YOUTUBE_JUMP_THRESHOLD_S;
          const needsSeek = force || syncJustEnabled || roundOrCalChanged || explicitJump;

          if (needsSeek) {
            const lockUntil = Date.now() + OUTBOUND_ECHO_GUARD_MS;
            outboundLockUntilRef.current = lockUntil;
            outboundTargetRef.current = targetSec;
            seekRetriesRef.current = 0;
            lastPolledYtTimeRef.current = null;
            yt.seekTo(targetSec, true);
            latestRef.current.onVodTimeChange?.(targetSec);
          } else {
            latestRef.current.onVodTimeChange?.(cur);
          }
          if (rateChanged) {
            yt.setPlaybackRate?.(Math.min(2, Math.max(0.25, rate)));
          }
          if (playChanged) {
            const ytState = typeof yt.getPlayerState === "function" ? yt.getPlayerState() : undefined;
            if (shouldPlay) {
              suppressPlayStateUntilRef.current = Date.now() + PLAY_STATE_SUPPRESS_MS;
              yt.playVideo?.();
            } else if (
              ytState === 1 || ytState === 3 || (ytState === undefined && lastPlayRef.current === true)
            ) {
              suppressPlayStateUntilRef.current = Date.now() + PLAY_STATE_SUPPRESS_MS;
              yt.pauseVideo?.();
            }
          }
          lastPlayRef.current = shouldPlay;
          lastRateRef.current = rate;
          lastRoundNRef.current = curRoundN;
          lastCalRef.current = curCal;
          lastSyncEnabledRef.current = true;
          prevDrivenTRef.current = curT;
        } catch {
          // Ignore YT player errors before ready
        }
      }
    },
    [localVideoUrl, youtubeId, postYtIframeCommand]
  );

  // Mount YouTube IFrame API controller onto the rendered iframe when youtubeId changes
  useEffect(() => {
    if (!youtubeId || !iframeRef.current || ytOriginParam === null) {
      ytReadyRef.current = false;
      ytPlayerRef.current = null;
      return;
    }
    let cancelled = false;
    let pendingPlayer: YtPlayerLike | null = null;
    ytReadyRef.current = false;

    void ensureYouTubeIframeApi().then(() => {
      if (cancelled || !iframeRef.current) return;
      const win = window as YtWindow;
      if (!win.YT?.Player) return;
      try {
        pendingPlayer = new win.YT.Player(iframeRef.current, {
          width: "100%",
          height: "100%",
          events: {
            onReady: (ev) => {
              if (cancelled) return;
              ytPlayerRef.current = ev.target;
              ytReadyRef.current = true;
              setYtReady(true);
              try {
                const dur = ev.target.getDuration?.();
                if (typeof dur === "number" && Number.isFinite(dur) && dur > 0) {
                  setVodDurationS(dur);
                }
              } catch {
                // Ignore duration lookup errors
              }
              const latest = latestRef.current;
              const syncState = pendingSyncRef.current ?? {
                roundN: latest.roundN,
                roundOffsetS: latest.roundOffsetS,
                t: latest.t,
                cal: latest.cal,
              };
              pendingSyncRef.current = null;
              if (latest.syncEnabled) {
                const syncRound = latest.rounds.find((r) => r.n === syncState.roundN);
                const target = mapReplayToVod(
                  latest.rounds,
                  syncState.roundN,
                  syncState.roundOffsetS,
                  syncState.t,
                  syncState.cal,
                  syncRound?.vod_start_s
                );
                driveVideo(target, latest.playing, latest.speed, syncState.roundN, syncState.cal, syncState.t, true);
              }
            },
            onStateChange: (ev) => {
              const latest = latestRef.current;
              if (cancelled || !latest.syncEnabled || Date.now() < suppressPlayStateUntilRef.current) return;
              if (ev.data === 1) {
                try {
                  const cur = ev.target.getCurrentTime?.();
                  if (typeof cur === "number" && Number.isFinite(cur) && !isSeekInFlight(cur, ev.data)) {
                    lastPolledYtTimeRef.current = cur;
                    latest.onVodTimeChange?.(cur);
                    const pos = resolveVodMoment(cur, latest.rounds, latest.cal);
                    if (pos) {
                      setLivePhase(pos.phase);
                      if (pos.roundN !== latest.roundN || Math.abs(pos.t - latest.t) > 0.35) {
                        pushReplayFromVod(pos.roundN, pos.t);
                      }
                    }
                  }
                } catch {
                  // Ignore YT player errors
                }
                latest.onPlayingChange(true);
              } else if (ev.data === 2) {
                latest.onPlayingChange(false);
              }
            },
            onError: () => {
              if (cancelled) return;
              ytReadyRef.current = false;
              setYtReady(false);
            },
          },
        });
      } catch {
        ytReadyRef.current = false;
        ytPlayerRef.current = null;
      }
    });
    return () => {
      cancelled = true;
      stopPlayRetry();
      ytReadyRef.current = false;
      setYtReady(false);
      pendingSyncRef.current = null;
      (ytPlayerRef.current ?? pendingPlayer)?.destroy?.();
      ytPlayerRef.current = null;
    };
    // Only re-create YT.Player when the video ID or resolved client origin changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [youtubeId, ytOriginParam]);

  const timingRound = useMemo(() => rounds.find((r) => r.n === roundN), [rounds, roundN]);

  // Replay -> VOD sync (handles explicit seekRequest atomically before passive prop-sync)
  useEffect(() => {
    if (!syncEnabled) {
      lastSyncEnabledRef.current = false;
      resetSyncTracking();
      return;
    }
    const hasNewSeekReq = Boolean(seekRequest && seekRequest.nonce !== lastSeekNonceRef.current);
    if (hasNewSeekReq && seekRequest) {
      lastSeekNonceRef.current = seekRequest.nonce;
      pendingRoundLockRef.current = { roundN: seekRequest.roundN, until: Date.now() + 3500 };
      pollSuppressUntilRef.current = Date.now() + 2500;
      lastPolledYtTimeRef.current = null;
      echoesRef.current = [];
      const reqRound = rounds.find((r) => r.n === seekRequest.roundN);
      const reqOffsetS = effectiveRoundOffsetS(seekRequest.roundN, rounds, roundOffsetS);
      const reqTarget = mapReplayToVod(
        rounds,
        seekRequest.roundN,
        reqOffsetS,
        seekRequest.t,
        cal,
        reqRound?.vod_start_s
      );
      const shouldPlay = seekRequest.autoPlay ?? playing;
      driveVideo(reqTarget, shouldPlay, speed, seekRequest.roundN, cal, seekRequest.t, true);
      if (seekRequest.autoPlay) {
        startPlayRetry();
      } else {
        stopPlayRetry();
      }
      return;
    }
    if (
      pendingEchoRoundRef.current &&
      roundN !== pendingEchoRoundRef.current.roundN &&
      Date.now() < pendingEchoRoundRef.current.until
    ) {
      return; // wait for controlled externalRound prop to commit before driving video
    }
    if (pendingEchoRoundRef.current?.roundN === roundN) {
      pendingEchoRoundRef.current = null;
    }
    const target = mapReplayToVod(rounds, roundN, roundOffsetS, t, cal, timingRound?.vod_start_s);
    const isEcho = echoesRef.current.some(
      (e) => e.roundN === roundN && Math.abs(e.t - t) < ECHO_MATCH_EPS_S
    );
    if (isEcho) {
      // The replay is following the video: never seek, only forward play/pause/rate changes.
      lastRoundNRef.current = roundN;
      lastCalRef.current = cal;
      prevDrivenTRef.current = t;
    } else {
      echoesRef.current = [];
    }
    driveVideo(target, playing, speed, roundN, cal, t);
  }, [
    syncEnabled,
    seekRequest,
    roundN,
    roundOffsetS,
    rounds,
    t,
    playing,
    speed,
    cal,
    timingRound?.vod_start_s,
    driveVideo,
    resetSyncTracking,
    startPlayRetry,
    stopPlayRetry,
  ]);

  const maybeReverseSync = useCallback(
    (cur: number, playerState?: number, isYouTube?: boolean) => {
      onVodTimeChange?.(cur);
      if (isYouTube && playerState === -1) return; // YT unstarted
      if (Date.now() < pollSuppressUntilRef.current) return;
      if (isSeekInFlight(cur, playerState)) return;
      let activeYtScrub = false;
      if (isYouTube) {
        const prevCur = lastPolledYtTimeRef.current;
        lastPolledYtTimeRef.current = cur;
        if (playerState === 3) {
          if (prevCur === null || Math.abs(cur - prevCur) < 0.3) return;
          activeYtScrub = true;
        } else if (playerState !== 1) {
          if (prevCur === null || Math.abs(cur - prevCur) < 0.25) return;
          activeYtScrub = true;
        }
      }
      if (!playing && !isCalibrationActive(cal) && !activeYtScrub && !(Boolean(localVideoUrl) && cur > 0)) return;
      const pos = resolveVodMoment(cur, rounds, cal);
      if (!pos) return;
      if (pendingRoundLockRef.current) {
        if (Date.now() > pendingRoundLockRef.current.until) {
          pendingRoundLockRef.current = null;
        } else if (pos.roundN !== pendingRoundLockRef.current.roundN) {
          return; // hold selected round until sought VOD position catches up
        } else {
          pendingRoundLockRef.current = null;
        }
      }
      setLivePhase(pos.phase);

      if (isYouTube || Boolean(localVideoUrl)) {
        if (pos.roundN !== roundN || Math.abs(pos.t - t) > 0.02) {
          pushReplayFromVod(pos.roundN, pos.t);
        }
        return;
      }

      const expected = mapReplayToVod(rounds, roundN, roundOffsetS, t, cal);
      if (Math.abs(cur - expected) > REVERSE_SYNC_THRESHOLD_S) {
        pushReplayFromVod(pos.roundN, pos.t);
      }
    },
    [cal, isCalibrationActive, isSeekInFlight, localVideoUrl, onVodTimeChange, playing, pushReplayFromVod, roundN, roundOffsetS, rounds, t]
  );

  // Poll YouTube player for user-initiated VOD scrubs & media clock alignment
  useEffect(() => {
    if (!syncEnabled || !youtubeId || localVideoUrl) return;
    const id = window.setInterval(() => {
      const yt = ytPlayerRef.current;
      if (!yt) return;
      try {
        const dur = yt.getDuration?.();
        if (typeof dur === "number" && Number.isFinite(dur) && dur > 0) {
          setVodDurationS((prev) => (prev === dur ? prev : dur));
        }
        const cur = yt.getCurrentTime();
        const state = typeof yt.getPlayerState === "function" ? yt.getPlayerState() : undefined;
        maybeReverseSync(cur, state, true);
      } catch {
        // Ignore unready player
      }
    }, YOUTUBE_POLL_MS);
    return () => window.clearInterval(id);
  }, [syncEnabled, youtubeId, localVideoUrl, maybeReverseSync]);

  const videoClockActive = syncEnabled && ((Boolean(youtubeId) && ytReady) || Boolean(localVideoUrl));
  useEffect(() => {
    onVideoClockChange?.(videoClockActive);
  }, [videoClockActive, onVideoClockChange]);
  useEffect(() => () => onVideoClockChange?.(false), [onVideoClockChange]);

  const handleApplyUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlDraft.trim();
    const parsedTime = parseYouTubeTimeParam(trimmed);
    if (localBlobUrlRef.current) {
      URL.revokeObjectURL(localBlobUrlRef.current);
      localBlobUrlRef.current = null;
    }
    setLocalVideoUrl(null);
    setLocalFileName(null);
    updateCal((prev) => ({
      ...prev,
      customUrl: trimmed || undefined,
      calibrated: parsedTime > 0 ? true : prev.calibrated,
      r1VodStartS: prev.r1VodStartS === 0 && parsedTime > 0 ? parsedTime : prev.r1VodStartS,
    }));
  };

  const handleLocalFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localBlobUrlRef.current) {
      URL.revokeObjectURL(localBlobUrlRef.current);
    }
    const blobUrl = URL.createObjectURL(file);
    localBlobUrlRef.current = blobUrl;
    setLocalVideoUrl(blobUrl);
    setLocalFileName(file.name);
  };

  const handleSyncWithReplay = () => {
    setSyncEnabled(true);
    if (!isCalibrationActive(cal)) {
      const cur = getVideoTime();
      if (cur != null && cur > 0) {
        const anchor = computeRound1Anchor(cur, effectiveRoundOffsetS(roundN, rounds, roundOffsetS), t, 0);
        echoesRef.current = [{ roundN, t }];
        updateCal((prev) => ({
          ...prev,
          calibrated: true,
          r1VodStartS: anchor,
        }));
        showSyncFeedback(`Anchored R1 at ${clock(anchor)}`);
        return;
      }
    }
    const target = mapReplayToVod(rounds, roundN, roundOffsetS, t, cal, timingRound?.vod_start_s);
    driveVideo(target, playing, speed, roundN, cal, t, true);
    showSyncFeedback(`Synced to R${roundN} (${clock(target)})`);
  };

  const handleDetectRounds = async () => {
    if (!activeUrl || !youtubeId || detectingRounds) return;
    setDetectingRounds(true);
    try {
      const res = await analyzeVodUrl({
        series_id: seriesId,
        map_name: mapName || "ascent",
        youtube_url: activeUrl,
        expected_rounds: rounds.length || 24,
      });
      const detectedTs = res.round_timestamps ?? [];
      const nextR1 =
        res.r1_start_s > 0 ? res.r1_start_s : (detectedTs[0]?.vod_start_s ?? cal.r1VodStartS);
      const nextCal: VodCalibration = {
        ...cal,
        calibrated: true,
        r1VodStartS: nextR1,
        ...(detectedTs.length > 0 ? { roundTimestamps: detectedTs } : {}),
      };
      updateCal(() => nextCal);
      setSyncEnabled(true);
      const target = mapReplayToVod(rounds, roundN, roundOffsetS, t, nextCal, timingRound?.vod_start_s);
      driveVideo(target, playing, speed, roundN, nextCal, t, true);
      showSyncFeedback(
        detectedTs.length > 0
          ? `Detected ${detectedTs.length} rounds`
          : `R1 anchored at ${clock(nextR1)}`
      );
    } catch (err) {
      showSyncFeedback(err instanceof Error ? err.message : "Round detection failed");
    } finally {
      setDetectingRounds(false);
    }
  };

  // vods.space-style round timestamps: mark where this round actually starts in the VOD. Rounds
  // after it that are not stamped are re-estimated from this anchor, so one stamp fixes the rest.
  const stampedRounds = useMemo(
    () => new Set((cal.roundTimestamps ?? []).map((rt) => rt.round_n)),
    [cal.roundTimestamps]
  );
  const handleStampRound = () => {
    const cur = getVideoTime();
    if (cur == null) {
      showSyncFeedback("Load the VOD first");
      return;
    }
    const start = Math.max(0, Number(cur.toFixed(2)));
    const duration = timingRound?.duration ?? 100;
    const roundTimestamps = [
      ...(cal.roundTimestamps ?? []).filter((rt) => rt.round_n !== roundN),
      { round_n: roundN, vod_start_s: start, vod_end_s: Number((start + duration).toFixed(2)) },
    ].sort((a, b) => a.round_n - b.round_n);
    const firstRoundN = rounds.length > 0 ? Math.min(...rounds.map((r) => r.n)) : 1;
    // The replay jumps to the start of the stamped round; mark it as an echo so the video stays put.
    echoesRef.current = [{ roundN, t: 0 }];
    updateCal((prev) => {
      const nextNudges = { ...prev.roundNudges };
      delete nextNudges[roundN];
      return {
        ...prev,
        calibrated: true,
        roundNudges: nextNudges,
        roundTimestamps,
        ...(roundN === firstRoundN ? { r1VodStartS: start } : {}),
      };
    });
    latestRef.current.onSeekReplay(roundN, 0);
    showSyncFeedback(`Stamped R${roundN} start at ${clock(cur)}`);
  };

  const handleNudge = useCallback(
    (deltaS: number) => {
      updateCal((prev) => ({
        ...prev,
        calibrated: true,
        roundNudges: {
          ...prev.roundNudges,
          [roundN]: Number((effectiveNudge(roundN, prev.roundNudges) + deltaS).toFixed(2)),
        },
      }));
    },
    [roundN, updateCal]
  );

  const handleReset = () => {
    const defaults = defaultVodCalibration(vodMeta);
    updateCal((prev) => ({
      ...defaults,
      ...(prev.customUrl ? { customUrl: prev.customUrl } : {}),
    }));
  };

  const activePauseS =
    typeof timingRound?.pause_s === "number" && Number.isFinite(timingRound.pause_s) ? timingRound.pause_s : 0;

  const autoFitNudges = useMemo(
    () => (vodDurationS != null ? reconcilePausesFromVodDuration(rounds, cal.r1VodStartS, vodDurationS) : null),
    [rounds, cal.r1VodStartS, vodDurationS]
  );

  const autoFitAlreadyApplied =
    autoFitNudges !== null &&
    Object.entries(autoFitNudges).every(([k, v]) => Math.abs((cal.roundNudges[Number(k)] ?? 0) - v) < 0.5);

  const handleAutoFitPauses = () => {
    if (!autoFitNudges) return;
    updateCal((prev) => ({
      ...prev,
      calibrated: true,
      roundNudges: { ...prev.roundNudges, ...autoFitNudges },
    }));
  };

  const formatSigned = (sec: number) => `${sec >= 0 ? "+" : ""}${sec.toFixed(1)}s`;

  const initialStartRef = useRef<{ id: string | null; start: number }>({ id: null, start: 0 });
  if (initialStartRef.current.id !== youtubeId) {
    initialStartRef.current = {
      id: youtubeId,
      start: cal.r1VodStartS > 0 ? Math.floor(cal.r1VodStartS) : Math.floor(parseYouTubeTimeParam(activeUrl)),
    };
  }
  const ytStartParam = initialStartRef.current.start > 0 ? `&start=${initialStartRef.current.start}` : "";

  return (
    <section
      data-testid="vod-sync-panel"
      aria-label="Synced VOD player"
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-sky-700/60 bg-sky-950/60 p-2 text-xs text-slate-200"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Film className="h-3.5 w-3.5 flex-shrink-0 text-sky-400" aria-hidden="true" />
          <span className="vlr-truncate font-bold text-slate-100">
            {localFileName || vodMeta?.title || "Match VOD"}
          </span>
        </div>
        <div className="flex flex-shrink-0 items-center gap-1.5">
          <span
            data-testid="vod-phase-badge"
            className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${PHASE_BADGE_CLASS[livePhase]}`}
          >
            {PHASE_LABEL[livePhase]}
          </span>
          <button
            type="button"
            aria-pressed={syncEnabled}
            onClick={() => setSyncEnabled((s) => !s)}
            className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
              syncEnabled ? "border-sky-500 bg-sky-500/20 text-sky-200" : "border-slate-700 bg-slate-950 text-slate-400"
            }`}
          >
            Sync VOD: {syncEnabled ? "ON" : "OFF"}
          </button>
        </div>
      </div>

      {/* Source input & local file picker */}
      <form onSubmit={handleApplyUrl} className="flex flex-wrap items-center gap-1.5">
        <div className="relative flex min-w-[120px] flex-1 items-center">
          <Link2 className="pointer-events-none absolute left-2 h-3 w-3 text-slate-500" aria-hidden="true" />
          <input
            type="text"
            aria-label="YouTube VOD URL"
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            placeholder="Paste YouTube VOD URL..."
            className="w-full rounded border border-slate-700 bg-slate-950 py-1 pl-6 pr-2 text-xs text-slate-100 placeholder:text-slate-500"
          />
        </div>
        <button
          type="submit"
          className="rounded border border-sky-600 bg-sky-600/20 px-2.5 py-1 text-xs font-bold text-sky-200 hover:bg-sky-600/30"
        >
          Apply
        </button>
        <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-semibold text-slate-300 hover:border-slate-500">
          <Upload className="h-3 w-3" aria-hidden="true" />
          <span>Local File</span>
          <input
            type="file"
            accept="video/*"
            aria-label="Local VOD file"
            onChange={handleLocalFileChange}
            className="sr-only"
          />
        </label>
      </form>

      {/* Media viewport */}
      <div
        ref={mediaContainerRef}
        data-testid="vod-media-container"
        style={{ colorScheme: "only dark" }}
        className="relative shrink-0 aspect-video w-full overflow-hidden rounded-lg border border-slate-800 bg-black"
      >
        {localVideoUrl ? (
          <video
            ref={videoRef}
            data-testid="vod-local-video"
            src={localVideoUrl}
            controls
            width={640}
            height={360}
            preload="metadata"
            onLoadedMetadata={() => {
              const dur = videoRef.current?.duration;
              if (typeof dur === "number" && Number.isFinite(dur) && dur > 0) {
                setVodDurationS(dur);
              }
            }}
            onTimeUpdate={() => {
              if (!syncEnabled || !videoRef.current) return;
              maybeReverseSync(videoRef.current.currentTime, undefined, false);
            }}
            onPlay={() => {
              if (syncEnabled && Date.now() >= suppressPlayStateUntilRef.current) onPlayingChange(true);
            }}
            onPause={() => {
              if (syncEnabled && Date.now() >= suppressPlayStateUntilRef.current) onPlayingChange(false);
            }}
            className="block h-full w-full bg-black"
          />
        ) : youtubeId ? (
          ytOriginParam !== null ? (
            <iframe
              key={`${youtubeId}:${ytOriginParam}`}
              id={iframeId}
              ref={iframeRef}
              data-testid="vod-youtube-iframe"
              title={vodMeta?.title || "Match VOD YouTube player"}
              width={640}
              height={360}
              style={{ width: "100%", height: "100%" }}
              src={`https://www.youtube.com/embed/${youtubeId}?enablejsapi=1&rel=0&playsinline=1${ytStartParam}${ytOriginParam}`}
              onLoad={handleIframeLoad}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              className="block h-full w-full border-0 bg-black"
            />
          ) : (
            <div className="h-full w-full bg-black" />
          )
        ) : (
          <div className="flex h-full w-full items-center justify-center px-4 text-center text-xs text-slate-400">
            Paste a YouTube VOD URL or load a local MP4/WebM file above to calibrate and scrub VOD rounds.
          </div>
        )}
        {mediaOverlay}
      </div>

      {/* Calibration bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-sky-800/70 bg-sky-950/80 px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="vod-sync-with-replay-btn"
            onClick={handleSyncWithReplay}
            className="rounded border border-sky-600/60 bg-sky-600/20 px-2 py-0.5 text-[11px] font-bold text-sky-200 hover:bg-sky-600/30"
          >
            Sync with Replay
          </button>
          <button
            type="button"
            data-testid="vod-stamp-round-btn"
            onClick={handleStampRound}
            title="Mark the current VOD time as the start of this round (re-estimates later rounds)"
            className="rounded border border-amber-500/60 bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25"
          >
            Stamp R{roundN} start
          </button>
          {youtubeId && (
            <button
              type="button"
              data-testid="vod-detect-rounds-btn"
              disabled={detectingRounds}
              onClick={handleDetectRounds}
              className="inline-flex items-center gap-1 rounded border border-emerald-600/60 bg-emerald-600/20 px-2 py-0.5 text-[11px] font-bold text-emerald-200 hover:bg-emerald-600/30 disabled:opacity-50"
            >
              <ScanSearch className="h-3 w-3" aria-hidden="true" />
              {detectingRounds ? "Detecting..." : "Detect Rounds"}
            </button>
          )}
          {([-5, -1, 1, 5] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => handleNudge(d)}
              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-slate-300 hover:text-white"
            >
              {d > 0 ? `+${d}s` : `${d}s`}
            </button>
          ))}
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] font-semibold text-slate-400 hover:text-white"
          >
            <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
            Reset
          </button>
          {activePauseS >= 30 && (
            <button
              type="button"
              data-testid="vod-exclude-pause-btn"
              onClick={() => handleNudge(-activePauseS)}
              className="rounded border border-amber-600/60 bg-amber-600/20 px-1.5 py-0.5 text-[11px] font-bold text-amber-200 hover:bg-amber-600/30"
              title={`Subtract ${Math.round(activePauseS)}s detected pause from Round ${roundN}`}
            >
              Skip Cut Pause
            </button>
          )}
          {autoFitNudges && !autoFitAlreadyApplied && (
            <button
              type="button"
              data-testid="vod-autofit-pauses-btn"
              onClick={handleAutoFitPauses}
              className="rounded border border-violet-500/60 bg-violet-500/20 px-1.5 py-0.5 text-[11px] font-bold text-violet-200 hover:bg-violet-500/30"
              title="Reconcile edited pauses from VOD duration"
            >
              Auto-Fit Pauses
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] tabular-nums text-slate-400">
          {syncFeedback && (
            <span
              data-testid="vod-sync-feedback"
              role="status"
              className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300"
            >
              {syncFeedback}
            </span>
          )}
          <span>
            R1:{" "}
            <strong data-testid="vod-r1-start-label" className="text-slate-200">
              {clock(cal.r1VodStartS)}
            </strong>
          </span>
          <span>
            Stamped:{" "}
            <strong data-testid="vod-stamped-count" className="text-slate-200">
              {stampedRounds.size}/{rounds.length}
            </strong>
            {stampedRounds.has(roundN) ? " (this round)" : ""}
          </span>
          <span>
            R{roundN}:{" "}
            <strong data-testid="vod-nudge-label" className="text-slate-200">
              {formatSigned(currentNudge)}
            </strong>
          </span>
        </div>
      </div>
    </section>
  );
}
