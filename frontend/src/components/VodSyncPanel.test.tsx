import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { VodSyncPanel } from "./VodSyncPanel";

const ROUNDS = [
  { n: 1, duration: 50, offset_s: 0 },
  { n: 2, duration: 40, offset_s: 95 },
];

describe("VodSyncPanel", () => {
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    window.localStorage.clear();
    URL.createObjectURL = jest.fn(() => "blob:mock-vod-1");
    URL.revokeObjectURL = jest.fn();
  });

  afterEach(() => {
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
    const ytWin = window as unknown as { onYouTubeIframeAPIReady?: () => void };
    ytWin.onYouTubeIframeAPIReady?.();
    delete ytWin.onYouTubeIframeAPIReady;
    document.querySelectorAll('script[src="https://www.youtube.com/iframe_api"]').forEach((el) => el.remove());
  });

  it("renders pre-seeded official YouTube VOD iframe with explicit dimensions and dark color-scheme", () => {
    render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={{
          url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
          title: "C9 vs. SEN - VCT Americas Stage 1 - Playoffs Day 1 - Map 1",
          channel: "VALORANT Champions Tour Americas",
        }}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    const frame = screen.getByTestId("vod-youtube-iframe");
    expect(frame).toHaveAttribute("src", expect.stringContaining("https://www.youtube.com/embed/m5MbUbRjjU0"));
    expect(frame).toHaveAttribute("width", "640");
    expect(frame).toHaveAttribute("height", "360");
    expect(screen.getByTestId("vod-media-container")).toHaveStyle({ colorScheme: "only dark" });
    expect(screen.getByText(/C9 vs\. SEN - VCT Americas Stage 1/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /set round 1 start/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sync this round/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("vod-sync-with-replay-btn")).toHaveTextContent("Sync with Replay");
  });

  it("loads a local video file with explicit width/height/preload and revokes previous blob URL on cleanup", () => {
    const onSeekReplay = jest.fn();
    const onPlayingChange = jest.fn();
    const { rerender, unmount } = render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={onSeekReplay}
        onPlayingChange={onPlayingChange}
      />
    );

    const fileInput = screen.getByLabelText(/local vod file/i);
    const file = new File(["video-bytes"], "c9-match.mp4", { type: "video/mp4" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const video = screen.getByTestId("vod-local-video") as HTMLVideoElement;
    expect(video).toHaveAttribute("src", "blob:mock-vod-1");
    expect(video).toHaveAttribute("width", "640");
    expect(video).toHaveAttribute("height", "360");
    expect(video).toHaveAttribute("preload", "metadata");

    // Sync with Replay anchors Round 1 start on uncalibrated VOD, and nudge/reset buttons adjust calibration
    Object.defineProperty(video, "currentTime", { value: 420, writable: true, configurable: true });
    fireEvent.click(screen.getByTestId("vod-sync-with-replay-btn"));
    expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("7:00");
    expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: ON");

    fireEvent.click(screen.getByRole("button", { name: "+5s" }));
    expect(screen.getByTestId("vod-nudge-label")).toHaveTextContent("+5.0s");

    fireEvent.click(screen.getByRole("button", { name: "-1s" }));
    expect(screen.getByTestId("vod-nudge-label")).toHaveTextContent("+4.0s");

    rerender(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={10}
        playing={false}
        speed={1}
        onSeekReplay={onSeekReplay}
        onPlayingChange={onPlayingChange}
      />
    );

    // Toggle sync OFF, wander video away, and verify Sync with Replay re-enables sync and seeks to 420 + 0 + 4 + 10 = 434
    fireEvent.click(screen.getByRole("button", { name: /sync vod:/i }));
    expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: OFF");
    Object.defineProperty(video, "currentTime", { value: 100, writable: true, configurable: true });
    fireEvent.click(screen.getByTestId("vod-sync-with-replay-btn"));
    expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: ON");
    expect(video.currentTime).toBe(434);

    fireEvent.click(screen.getByRole("button", { name: /^reset$/i }));
    expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("0:00");
    expect(screen.getByTestId("vod-nudge-label")).toHaveTextContent("+0.0s");

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock-vod-1");
  });

  it("applies custom YouTube URL with ?t= timestamp and syncs local video timeupdate back to replay", () => {
    const onSeekReplay = jest.fn();
    render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={onSeekReplay}
        onPlayingChange={jest.fn()}
      />
    );

    const urlInput = screen.getByLabelText(/youtube vod url/i);
    fireEvent.change(urlInput, { target: { value: "https://youtu.be/VJzLbxR-XSM?t=125" } });
    fireEvent.click(screen.getByRole("button", { name: /^apply$/i }));

    expect(screen.getByTestId("vod-youtube-iframe")).toHaveAttribute(
      "src",
      expect.stringContaining("https://www.youtube.com/embed/VJzLbxR-XSM")
    );
    expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("2:05");

    // Switch to local video and verify timeupdate triggers onSeekReplay
    const fileInput = screen.getByLabelText(/local vod file/i);
    fireEvent.change(fileInput, { target: { files: [new File(["v"], "m.mp4", { type: "video/mp4" })] } });
    const video = screen.getByTestId("vod-local-video") as HTMLVideoElement;
    // Initial mount seek settles at r1VodStartS=125 before user scrubs to 234s
    Object.defineProperty(video, "currentTime", { value: 125, writable: true, configurable: true });
    fireEvent.timeUpdate(video);
    // r1VodStartS=125, round 2 offset=95 -> round 2 starts at 220s; 234s -> Round 2, t=14s
    Object.defineProperty(video, "currentTime", { value: 234, writable: true, configurable: true });
    fireEvent.timeUpdate(video);
    expect(onSeekReplay).toHaveBeenCalledWith(2, 14);
  });

  it("renders optional mediaOverlay inside vod-media-container", () => {
    render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
        mediaOverlay={<div data-testid="mock-media-overlay">overlay</div>}
      />
    );

    const container = screen.getByTestId("vod-media-container");
    const overlay = screen.getByTestId("mock-media-overlay");
    expect(container).toContainElement(overlay);
  });

  it("avoids redundant play/pause/rate/seek calls during small 40ms replay ticks", () => {
    const playMock = jest.fn().mockResolvedValue(undefined);
    const pauseMock = jest.fn();

    const { rerender } = render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={10}
        playing={false}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    const fileInput = screen.getByLabelText(/local vod file/i);
    fireEvent.change(fileInput, { target: { files: [new File(["v"], "m.mp4", { type: "video/mp4" })] } });
    const video = screen.getByTestId("vod-local-video") as HTMLVideoElement;

    let currentTimeValue = 10;
    const currentTimeSetSpy = jest.fn((v: number) => {
      currentTimeValue = v;
    });
    let pausedValue = true;
    Object.defineProperty(video, "currentTime", {
      get: () => currentTimeValue,
      set: currentTimeSetSpy,
      configurable: true,
    });
    Object.defineProperty(video, "paused", {
      get: () => pausedValue,
      configurable: true,
    });
    video.play = jest.fn(() => {
      pausedValue = false;
      return playMock();
    });
    video.pause = pauseMock;

    // Transition to playing=true -> triggers play once
    rerender(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={10}
        playing={true}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );
    expect(playMock).toHaveBeenCalledTimes(1);

    playMock.mockClear();
    currentTimeSetSpy.mockClear();

    // Small 40ms tick within 1.5s drift threshold, same playing=true and speed=1
    rerender(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={10.04}
        playing={true}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    expect(currentTimeSetSpy).not.toHaveBeenCalled();
    expect(playMock).not.toHaveBeenCalled();

    // Large drift (> 1.5s) triggers seek
    rerender(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={15}
        playing={true}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    expect(currentTimeSetSpy).toHaveBeenCalledWith(15);
  });

  it("subtracts roundOffsetS + t when Sync with Replay is clicked on an uncalibrated VOD at Round > 1 with t > 0", () => {
    render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={2}
        roundOffsetS={95}
        rounds={ROUNDS}
        t={15}
        playing={false}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    const fileInput = screen.getByLabelText(/local vod file/i);
    fireEvent.change(fileInput, { target: { files: [new File(["v"], "m.mp4", { type: "video/mp4" })] } });
    const video = screen.getByTestId("vod-local-video") as HTMLVideoElement;

    // VOD is at 710s during Round 2 (offset 95s) at t=15s -> Round 1 started at 710 - 95 - 15 = 600s (10:00)
    fireEvent.click(screen.getByRole("button", { name: /sync vod:/i }));
    Object.defineProperty(video, "currentTime", { value: 710, writable: true, configurable: true });
    fireEvent.click(screen.getByTestId("vod-sync-with-replay-btn"));
    expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("10:00");
    expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: ON");
  });

  it("ignores stale reverse timeupdate events during the 450ms outbound echo guard after switching rounds", () => {
    const onSeekReplay = jest.fn();
    const { rerender } = render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={onSeekReplay}
        onPlayingChange={jest.fn()}
      />
    );

    const fileInput = screen.getByLabelText(/local vod file/i);
    fireEvent.change(fileInput, { target: { files: [new File(["v"], "m.mp4", { type: "video/mp4" })] } });
    const video = screen.getByTestId("vod-local-video") as HTMLVideoElement;

    let currentTimeValue = 10;
    Object.defineProperty(video, "currentTime", {
      get: () => currentTimeValue,
      set: (v: number) => {
        // Simulate a media element whose currentTime hasn't caught up yet right after seek
        void v;
      },
      configurable: true,
    });

    // Switch to Round 2 -> driveVideo issues seek to 95s and arms 450ms outbound echo guard
    rerender(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={null}
        roundN={2}
        roundOffsetS={95}
        rounds={ROUNDS}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={onSeekReplay}
        onPlayingChange={jest.fn()}
      />
    );

    // Media fires timeupdate still reporting old position 10s while seeking -> must NOT snap back to Round 1
    currentTimeValue = 10;
    fireEvent.timeUpdate(video);
    expect(onSeekReplay).not.toHaveBeenCalled();
  });

  it("does not snap back to Round 1 when YouTube player remains paused/unstarted at 0s after switching rounds", async () => {
    jest.useFakeTimers();
    const onSeekReplay = jest.fn();
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 0),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => -1),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as {
      YT?: {
        Player: jest.Mock;
      };
    };
    ytWin.YT = {
      Player: jest.fn((_el: unknown, opts?: { events?: { onReady?: (e: { target: typeof mockPlayer }) => void } }) => {
        opts?.events?.onReady?.({ target: mockPlayer });
        return mockPlayer;
      }),
    };

    try {
      const { rerender } = render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      fireEvent.click(screen.getByTestId("vod-sync-with-replay-btn"));

      rerender(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
          }}
          roundN={2}
          roundOffsetS={95}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        jest.advanceTimersByTime(3000);
      });

      expect(mockPlayer.seekTo).toHaveBeenCalledWith(95, true);
      expect(onSeekReplay).not.toHaveBeenCalled();
    } finally {
      delete ytWin.YT;
      jest.useRealTimers();
    }
  });

  it("initializes from vodMeta r1_start_s and round_nudges and restores them on Reset", () => {
    render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g2"
        vodMeta={{
          url: "https://www.youtube.com/watch?v=FX64WKVN5bI",
          title: "C9 vs. SEN - Map 2",
          channel: "VALORANT Champions Tour Americas",
          r1_start_s: 380,
          round_nudges: { "1": -2.5 },
        }}
        roundN={1}
        roundOffsetS={0}
        rounds={ROUNDS}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("6:20");
    expect(screen.getByTestId("vod-nudge-label")).toHaveTextContent("-2.5s");

    fireEvent.click(screen.getByRole("button", { name: "+5s" }));
    expect(screen.getByTestId("vod-nudge-label")).toHaveTextContent("+2.5s");

    fireEvent.click(screen.getByRole("button", { name: /^reset$/i }));
    expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("6:20");
    expect(screen.getByTestId("vod-nudge-label")).toHaveTextContent("-2.5s");
  });

  it("queues initial seek until YT.Player onReady fires and does not call pauseVideo when player is unstarted (-1)", async () => {
    let capturedOnReady: ((e: { target: typeof mockPlayer }) => void) | undefined;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 0),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => -1),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as { YT?: { Player: jest.Mock } };
    ytWin.YT = {
      Player: jest.fn((_el: unknown, opts?: { events?: { onReady?: (e: { target: typeof mockPlayer }) => void } }) => {
        capturedOnReady = opts?.events?.onReady;
        return mockPlayer;
      }),
    };

    try {
      render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={2}
          roundOffsetS={95}
          rounds={ROUNDS}
          t={12}
          playing={false}
          speed={1}
          onSeekReplay={jest.fn()}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      // Before onReady fires, seekTo must NOT have been called on an unready player
      expect(mockPlayer.seekTo).not.toHaveBeenCalled();
      expect(capturedOnReady).toBeDefined();

      // Once onReady fires, it seeks immediately to 380 + 95 + 12 = 487s and does NOT call pauseVideo on state -1
      act(() => {
        capturedOnReady?.({ target: mockPlayer });
      });
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(487, true);
      expect(mockPlayer.pauseVideo).not.toHaveBeenCalled();
    } finally {
      delete ytWin.YT;
    }
  });

  it("recovers if an existing youtube iframe_api script failed without defining window.YT.Player", async () => {
    const deadScript = document.createElement("script");
    deadScript.src = "https://www.youtube.com/iframe_api";
    deadScript.setAttribute("data-yt-failed", "1");
    document.head.appendChild(deadScript);

    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 380),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 5),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as {
      YT?: { Player: jest.Mock };
      onYouTubeIframeAPIReady?: () => void;
    };

    try {
      render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={1}
          onSeekReplay={jest.fn()}
          onPlayingChange={jest.fn()}
        />
      );

      const scripts = document.querySelectorAll('script[src="https://www.youtube.com/iframe_api"]');
      expect(scripts.length).toBe(1);
      expect(scripts[0]).not.toBe(deadScript);

      ytWin.YT = {
        Player: jest.fn((_el: unknown, opts?: { events?: { onReady?: (e: { target: typeof mockPlayer }) => void } }) => {
          opts?.events?.onReady?.({ target: mockPlayer });
          return mockPlayer;
        }),
      };
      await act(async () => {
        ytWin.onYouTubeIframeAPIReady?.();
        await Promise.resolve();
      });

      expect(mockPlayer.seekTo).toHaveBeenCalledWith(380, true);
    } finally {
      delete ytWin.YT;
      delete ytWin.onYouTubeIframeAPIReady;
      document.querySelectorAll('script[src="https://www.youtube.com/iframe_api"]').forEach((el) => el.remove());
    }
  });

  it("reverse-syncs when user actively scrubs a paused YouTube player (state 2) even across round boundaries", async () => {
    jest.useFakeTimers();
    const onSeekReplay = jest.fn();
    let curTime = 380;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => curTime),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 2),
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
      render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      // Settle outbound lock & baseline poll at 380s
      await act(async () => {
        jest.advanceTimersByTime(3000);
      });
      expect(onSeekReplay).not.toHaveBeenCalled();

      // User scrubs paused YouTube player to 489s -> 380 + 95 (Round 2) + 14s
      curTime = 489;
      await act(async () => {
        jest.advanceTimersByTime(350);
      });
      expect(onSeekReplay).toHaveBeenCalledWith(2, 14);
    } finally {
      delete ytWin.YT;
      jest.useRealTimers();
    }
  });

  it("treats a ready YouTube player as the master clock: echoes never re-seek, round clicks do", async () => {
    jest.useFakeTimers();
    let curTime = 390;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => curTime),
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
    const vodMeta = {
      url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
      title: "C9 vs. SEN - Map 1",
      channel: "VALORANT Champions Tour Americas",
      r1_start_s: 380,
    };
    const onVideoClockChange = jest.fn();
    // Host that mirrors the viewer: replay state is whatever the video pushes back.
    function Host({ forcedRound }: { forcedRound?: number }) {
      const [pos, setPos] = React.useState({ roundN: 1, t: 10 });
      React.useEffect(() => {
        if (forcedRound !== undefined) setPos({ roundN: forcedRound, t: 0 });
      }, [forcedRound]);
      return (
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={vodMeta}
          roundN={pos.roundN}
          roundOffsetS={ROUNDS.find((r) => r.n === pos.roundN)!.offset_s}
          rounds={ROUNDS}
          t={pos.t}
          playing={true}
          speed={1}
          onSeekReplay={(roundN, t) => setPos({ roundN, t })}
          onPlayingChange={jest.fn()}
          onVideoClockChange={onVideoClockChange}
        />
      );
    }

    try {
      const { rerender } = render(<Host />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(onVideoClockChange).toHaveBeenLastCalledWith(true);
      await act(async () => {
        jest.advanceTimersByTime(100);
      });
      mockPlayer.seekTo.mockClear();

      // Video plays forward through round 1 and into round 2; the replay follows without re-seeking.
      for (const next of [392, 395, 420, 429.9, 476, 480.5]) {
        curTime = next;
        await act(async () => {
          jest.advanceTimersByTime(40);
        });
      }
      expect(mockPlayer.seekTo).not.toHaveBeenCalled();

      // Clicking round 1 is a real user seek: the video must jump to R1 start (380s).
      await act(async () => {
        rerender(<Host forcedRound={1} />);
      });
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(380, true);
    } finally {
      delete ytWin.YT;
      jest.useRealTimers();
    }
  });

  it("does not seek YouTube back during passive 40ms replay ticks when user scrubbed YouTube while playing", async () => {
    jest.useFakeTimers();
    const onSeekReplay = jest.fn();
    let curTime = 390;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => curTime),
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
      const { rerender } = render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={10}
          playing={true}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      // Settle initial seek at 390s before user scrubs YouTube
      await act(async () => {
        jest.advanceTimersByTime(160);
      });
      mockPlayer.seekTo.mockClear();

      // User scrubs YouTube to 495s (Round 2, t=20) while passive 40ms replay ticks arrive (10 -> 10.04 -> 10.08)
      curTime = 495;
      rerender(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={10.04}
          playing={true}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );
      rerender(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={10.08}
          playing={true}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        jest.advanceTimersByTime(200);
      });

      expect(mockPlayer.seekTo).not.toHaveBeenCalled();
      expect(onSeekReplay).toHaveBeenCalledWith(2, 20);
    } finally {
      delete ytWin.YT;
      jest.useRealTimers();
    }
  });

  it("reverse-syncs immediately while YouTube is buffering (state 3) and on back-to-back scrubs within 500ms", async () => {
    jest.useFakeTimers();
    const onSeekReplay = jest.fn();
    let curTime = 380;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => curTime),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 3),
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
      const { rerender } = render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      // First poll at 150ms establishes baseline curTime=380
      await act(async () => {
        jest.advanceTimersByTime(160);
      });
      expect(onSeekReplay).not.toHaveBeenCalled();

      // Scrub #1 while BUFFERING (state 3): 380 -> 490 (Round 2, t=15)
      curTime = 490;
      await act(async () => {
        jest.advanceTimersByTime(160);
      });
      expect(onSeekReplay).toHaveBeenCalledWith(2, 15);

      onSeekReplay.mockClear();
      rerender(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={2}
          roundOffsetS={95}
          rounds={ROUNDS}
          t={15}
          playing={false}
          speed={1}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
        />
      );

      // Scrub #2 back-to-back within 500ms while BUFFERING: 490 -> 480 (Round 2, t=5)
      curTime = 480;
      await act(async () => {
        jest.advanceTimersByTime(200);
      });
      expect(onSeekReplay).toHaveBeenCalledWith(2, 5);
    } finally {
      delete ytWin.YT;
      jest.useRealTimers();
    }
  });

  it("seeks local video to replayTimeToVodTime and turns Sync VOD ON when Sync with Replay is clicked on a calibrated VOD", () => {
    render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={{
          url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
          title: "C9 vs. SEN - Map 1",
          channel: "VALORANT Champions Tour Americas",
          r1_start_s: 380,
          round_nudges: { "2": -5 },
        }}
        roundN={2}
        roundOffsetS={95}
        rounds={ROUNDS}
        t={10}
        playing={false}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    const fileInput = screen.getByLabelText(/local vod file/i);
    fireEvent.change(fileInput, { target: { files: [new File(["v"], "m.mp4", { type: "video/mp4" })] } });
    const video = screen.getByTestId("vod-local-video") as HTMLVideoElement;

    fireEvent.click(screen.getByRole("button", { name: /sync vod:/i }));
    expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: OFF");

    // Video wandered to 120s while sync was OFF; clicking Sync with Replay seeks to 380 + 95 - 5 + 10 = 480s
    Object.defineProperty(video, "currentTime", { value: 120, writable: true, configurable: true });
    fireEvent.click(screen.getByTestId("vod-sync-with-replay-btn"));
    expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: ON");
    expect(video.currentTime).toBe(480);
    expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("6:20");
  });

  it("seeks YouTube player to replayTimeToVodTime and turns Sync VOD ON when Sync with Replay is clicked on a calibrated VOD", async () => {
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 100),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 2),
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
      render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={2}
          roundOffsetS={95}
          rounds={ROUNDS}
          t={12}
          playing={false}
          speed={1}
          onSeekReplay={jest.fn()}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      fireEvent.click(screen.getByRole("button", { name: /sync vod:/i }));
      expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: OFF");
      mockPlayer.seekTo.mockClear();

      fireEvent.click(screen.getByTestId("vod-sync-with-replay-btn"));
      expect(screen.getByRole("button", { name: /sync vod:/i })).toHaveTextContent("Sync VOD: ON");
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(487, true);
    } finally {
      delete ytWin.YT;
    }
  });

  it("renders Skip Cut Pause button for rounds with pause_s >= 30 and shifts round nudge by -pause_s", () => {
    const roundsWithPause = [
      { n: 1, duration: 50, offset_s: 0 },
      { n: 2, duration: 40, offset_s: 395, pause_s: 300, delay_kind: "tech_pause" },
    ];
    render(
      <VodSyncPanel
        seriesId="2775984"
        gameId="g1"
        vodMeta={{
          url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
          title: "C9 vs. SEN - Map 1",
          channel: "VALORANT Champions Tour Americas",
          r1_start_s: 380,
        }}
        roundN={2}
        roundOffsetS={395}
        rounds={roundsWithPause}
        t={0}
        playing={false}
        speed={1}
        onSeekReplay={jest.fn()}
        onPlayingChange={jest.fn()}
      />
    );

    const skipBtn = screen.getByTestId("vod-exclude-pause-btn");
    fireEvent.click(skipBtn);
    expect(screen.getByTestId("vod-nudge-label")).toHaveTextContent("-300.0s");
  });

  it("mounts YouTube iframe with &origin= on initial creation without mutating src after mount", () => {
    const srcAssignments: string[] = [];
    const origSetAttr = HTMLIFrameElement.prototype.setAttribute;
    const setAttrSpy = jest
      .spyOn(HTMLIFrameElement.prototype, "setAttribute")
      .mockImplementation(function (this: HTMLIFrameElement, name: string, value: string) {
        if (name.toLowerCase() === "src") {
          srcAssignments.push(value);
        }
        return origSetAttr.call(this, name, value);
      });

    try {
      render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={1}
          onSeekReplay={jest.fn()}
          onPlayingChange={jest.fn()}
        />
      );

      const frame = screen.getByTestId("vod-youtube-iframe");
      expect(frame).toHaveAttribute("src", expect.stringContaining("&origin="));
      expect(srcAssignments).toHaveLength(1);
      expect(srcAssignments[0]).toContain("&origin=");
    } finally {
      setAttrSpy.mockRestore();
    }
  });

  it("posts seekTo command via iframe contentWindow.postMessage and shows sync feedback when Sync with Replay is clicked before onReady", async () => {
    let capturedOnReady: ((e: { target: typeof mockPlayer }) => void) | undefined;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 0),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => -1),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as { YT?: { Player: jest.Mock } };
    ytWin.YT = {
      Player: jest.fn((_el: unknown, opts?: { events?: { onReady?: (e: { target: typeof mockPlayer }) => void } }) => {
        capturedOnReady = opts?.events?.onReady;
        return mockPlayer;
      }),
    };

    try {
      render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN - Map 1",
            channel: "VALORANT Champions Tour Americas",
            r1_start_s: 380,
          }}
          roundN={2}
          roundOffsetS={95}
          rounds={ROUNDS}
          t={12}
          playing={false}
          speed={1}
          onSeekReplay={jest.fn()}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      const frame = screen.getByTestId("vod-youtube-iframe") as HTMLIFrameElement;
      const postMessageSpy = jest.fn();
      Object.defineProperty(frame, "contentWindow", {
        value: { postMessage: postMessageSpy },
        configurable: true,
      });

      fireEvent.click(screen.getByTestId("vod-sync-with-replay-btn"));

      expect(postMessageSpy).toHaveBeenCalledWith(
        JSON.stringify({ event: "command", func: "seekTo", args: [487, true] }),
        "*"
      );
      expect(screen.getByTestId("vod-sync-feedback")).toHaveTextContent("Synced to R2 (8:07)");

      act(() => {
        capturedOnReady?.({ target: mockPlayer });
      });
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(487, true);
    } finally {
      delete ytWin.YT;
    }
  });

  it("renders Detect Rounds button when YouTube URL is set, calls analyze-url API, updates timestamps, and seeks", async () => {
    const origFetch = global.fetch;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 0),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 2),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as { YT?: { Player: jest.Mock } };
    ytWin.YT = {
      Player: jest.fn((_el: unknown, opts?: { events?: { onReady?: (e: { target: typeof mockPlayer }) => void } }) => {
        opts?.events?.onReady?.({ target: mockPlayer });
        return mockPlayer;
      }),
    };

    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            r1_start_s: 145,
            round_nudges: {},
            minimap_windows: [],
            round_timestamps: [
              { round_n: 1, vod_start_s: 145, vod_buy_end_s: 145, vod_end_s: 205 },
              { round_n: 2, vod_start_s: 260, vod_buy_end_s: 260, vod_end_s: 315 },
            ],
          }),
      })
    ) as unknown as typeof fetch;

    try {
      render(
        <VodSyncPanel
          seriesId="530911"
          gameId="1"
          mapName="haven"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs LOUD - Haven",
            channel: "VCT Americas",
          }}
          roundN={2}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={10}
          playing={false}
          speed={1}
          onSeekReplay={jest.fn()}
          onPlayingChange={jest.fn()}
        />
      );

      await act(async () => {
        await Promise.resolve();
      });

      const detectBtn = screen.getByTestId("vod-detect-rounds-btn");
      expect(detectBtn).toHaveTextContent(/Detect Rounds/i);

      await act(async () => {
        fireEvent.click(detectBtn);
      });

      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/v1/vod-analysis/analyze-url"),
        expect.objectContaining({
          method: "POST",
        })
      );
      expect(screen.getByTestId("vod-r1-start-label")).toHaveTextContent("2:25");
      // Round 2 detected start = 260, t = 10 -> seeks to 270
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(270, true);
    } finally {
      global.fetch = origFetch;
      delete ytWin.YT;
    }
  });

  it("activates videoClockActive for local video files and suppresses round snap-back during round seek lock", async () => {
    jest.useFakeTimers();
    const onVideoClockChange = jest.fn();
    const onSeekReplay = jest.fn();
    let curTime = 380;
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => curTime),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 2),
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
      const { rerender } = render(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN",
            channel: "VCT",
            r1_start_s: 380,
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={4}
          seekRequest={null}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
          onVideoClockChange={onVideoClockChange}
        />
      );
      await act(async () => {
        await Promise.resolve();
      });
      // Playback rate caps at 2x for YouTube API compatibility
      expect(mockPlayer.setPlaybackRate).toHaveBeenCalledWith(2);

      // Explicit round seek to Round 2 with autoPlay=true -> seeks to 475, locks R2, retries playVideo while state != 1
      rerender(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN",
            channel: "VCT",
            r1_start_s: 380,
          }}
          roundN={2}
          roundOffsetS={95}
          rounds={ROUNDS}
          t={0}
          playing={true}
          speed={1}
          seekRequest={{ roundN: 2, t: 0, nonce: 1, autoPlay: true }}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
          onVideoClockChange={onVideoClockChange}
        />
      );
      expect(mockPlayer.seekTo).toHaveBeenCalledWith(475, true);

      // Stale curTime=380 (R1) reported within 1000ms lock window must NOT snap back to R1
      await act(async () => {
        jest.advanceTimersByTime(250);
      });
      expect(onSeekReplay).not.toHaveBeenCalledWith(1, expect.anything());
      expect(mockPlayer.playVideo.mock.calls.length).toBeGreaterThanOrEqual(2);

      // Paused event seek whose keyframe lands 0.6s away must NOT trigger activeYtScrub after pollSuppress expires
      curTime = 475;
      await act(async () => {
        jest.advanceTimersByTime(1100);
      });
      onSeekReplay.mockClear();
      rerender(
        <VodSyncPanel
          seriesId="2775984"
          gameId="g1"
          vodMeta={{
            url: "https://www.youtube.com/watch?v=m5MbUbRjjU0",
            title: "C9 vs. SEN",
            channel: "VCT",
            r1_start_s: 380,
          }}
          roundN={2}
          roundOffsetS={95}
          rounds={ROUNDS}
          t={15}
          playing={false}
          speed={1}
          seekRequest={{ roundN: 2, t: 15, nonce: 2, autoPlay: false }}
          onSeekReplay={onSeekReplay}
          onPlayingChange={jest.fn()}
          onVideoClockChange={onVideoClockChange}
        />
      );
      curTime = 489.4; // paused keyframe offset after seek (pre-seek curTime was 475)
      await act(async () => {
        jest.advanceTimersByTime(1150);
      });
      expect(onSeekReplay).not.toHaveBeenCalled();

      // Local video file also enables videoClockActive=true
      const fileInput = screen.getByLabelText(/local vod file/i);
      fireEvent.change(fileInput, { target: { files: [new File(["v"], "m.mp4", { type: "video/mp4" })] } });
      expect(onVideoClockChange).toHaveBeenLastCalledWith(true);
    } finally {
      delete ytWin.YT;
      jest.useRealTimers();
    }
  });

  it("does not destroy and re-attach YT.Player after 800ms when iframe onLoad finishes before YT API onReady", async () => {
    jest.useFakeTimers();
    const mockPlayer = {
      seekTo: jest.fn(),
      playVideo: jest.fn(),
      pauseVideo: jest.fn(),
      getCurrentTime: jest.fn(() => 262),
      setPlaybackRate: jest.fn(),
      getPlayerState: jest.fn(() => 2),
      destroy: jest.fn(),
    };
    const ytWin = window as unknown as { YT?: { Player: jest.Mock } };
    ytWin.YT = {
      Player: jest.fn(() => mockPlayer), // onReady delayed past 800ms
    };

    try {
      render(
        <VodSyncPanel
          seriesId="729749"
          gameId="1"
          vodMeta={{
            url: "https://youtu.be/LN73fH5Keyg?t=262",
            title: "EG vs C9",
            channel: "VCT",
          }}
          roundN={1}
          roundOffsetS={0}
          rounds={ROUNDS}
          t={0}
          playing={false}
          speed={1}
          onSeekReplay={jest.fn()}
          onPlayingChange={jest.fn()}
        />
      );
      await act(async () => {
        await Promise.resolve();
      });

      const iframe = screen.getByTestId("vod-youtube-iframe");
      expect(iframe).toHaveAttribute("src", expect.stringContaining("&start=262"));
      fireEvent.load(iframe);
      await act(async () => {
        jest.advanceTimersByTime(1200);
      });
      expect(mockPlayer.destroy).not.toHaveBeenCalled();
    } finally {
      delete ytWin.YT;
      jest.useRealTimers();
    }
  });
});
