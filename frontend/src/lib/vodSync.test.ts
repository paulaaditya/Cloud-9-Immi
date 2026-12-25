import {
  computeRound1Anchor,
  defaultVodCalibration,
  describeVideoRegion,
  effectiveNudge,
  estimateDynamicInterRoundGapS,
  loadSavedVodCalibration,
  parseYouTubeId,
  parseYouTubeTimeParam,
  reconcilePausesFromVodDuration,
  replayTimeToVodTime,
  resolveVodMoment,
  roundVodBounds,
  saveVodCalibration,
  vodCalibrationStorageKey,
  vodTimeForReplay,
  DEFAULT_INTER_ROUND_GAP_S,
  type ReplayRoundTimingLike,
  type VodCalibration,
} from "./vodSync";

describe("vodSync", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("extracts YouTube video IDs from watch, youtu.be, live, embed, shorts, and bare IDs", () => {
    expect(parseYouTubeId("https://www.youtube.com/watch?v=m5MbUbRjjU0")).toBe("m5MbUbRjjU0");
    expect(parseYouTubeId("https://youtu.be/FX64WKVN5bI?t=120")).toBe("FX64WKVN5bI");
    expect(parseYouTubeId("https://www.youtube.com/live/fnxo4dIUVZs?feature=share")).toBe("fnxo4dIUVZs");
    expect(parseYouTubeId("https://www.youtube.com/embed/oqxeSPuLf84")).toBe("oqxeSPuLf84");
    expect(parseYouTubeId("https://www.youtube.com/shorts/ovs74RK3cjE")).toBe("ovs74RK3cjE");
    expect(parseYouTubeId("VJzLbxR-XSM")).toBe("VJzLbxR-XSM");
    expect(parseYouTubeId("https://vimeo.com/123456")).toBeNull();
    expect(parseYouTubeId("")).toBeNull();
  });

  it("parses YouTube t and start query parameters in seconds or h/m/s format", () => {
    expect(parseYouTubeTimeParam("https://www.youtube.com/watch?v=m5MbUbRjjU0&t=95s")).toBe(95);
    expect(parseYouTubeTimeParam("https://youtu.be/m5MbUbRjjU0?t=2m15s")).toBe(135);
    expect(parseYouTubeTimeParam("https://www.youtube.com/watch?v=m5MbUbRjjU0&t=1h02m03s")).toBe(3723);
    expect(parseYouTubeTimeParam("https://www.youtube.com/watch?v=m5MbUbRjjU0&start=42")).toBe(42);
    expect(parseYouTubeTimeParam("https://www.youtube.com/watch?v=m5MbUbRjjU0")).toBe(0);
  });

  it("maps replay (round, offset_s, t) to VOD time using r1VodStartS and per-round nudges", () => {
    const cal: VodCalibration = { r1VodStartS: 600, roundNudges: { 2: -3.5 } };
    expect(replayTimeToVodTime(1, 0, 12.4, cal)).toBeCloseTo(612.4, 2);
    expect(replayTimeToVodTime(2, 110, 15, cal)).toBeCloseTo(721.5, 2);
    expect(replayTimeToVodTime(1, 0, 0, { r1VodStartS: 0, roundNudges: { 1: -10 } })).toBe(0);
  });

  it("maps a VOD timestamp back to the matching round and clamped in-round time", () => {
    const rounds = [
      { n: 1, duration: 50, offset_s: 0 },
      { n: 2, duration: 40, offset_s: 95 },
      { n: 3, duration: 45, offset_s: 180 },
    ];
    const cal: VodCalibration = { r1VodStartS: 300, roundNudges: { 2: 5, 3: 0 } };

    expect(resolveVodMoment(280, rounds, cal)).toEqual({
      roundN: 1,
      t: 0,
      phase: "prematch",
      inRoundOrInterRound: false,
    });
    expect(resolveVodMoment(325.5, rounds, cal)).toEqual({
      roundN: 1,
      t: 25.5,
      phase: "live",
      inRoundOrInterRound: true,
    });
    // Freeze-time gap after round 1 (350..400) clamps to end of round 1
    expect(resolveVodMoment(370, rounds, cal)).toEqual({
      roundN: 1,
      t: 50,
      phase: "post",
      inRoundOrInterRound: true,
    });
    // Round 2 starts at 300 + 95 + 5 = 400
    expect(resolveVodMoment(412, rounds, cal)).toEqual({
      roundN: 2,
      t: 12,
      phase: "live",
      inRoundOrInterRound: true,
    });
    expect(resolveVodMoment(500, rounds, cal)).toEqual({
      roundN: 3,
      t: 20,
      phase: "live",
      inRoundOrInterRound: true,
    });
    expect(resolveVodMoment(100, [], cal)).toBeNull();
  });

  it("persists and loads calibration in localStorage safely", () => {
    const cal: VodCalibration = {
      r1VodStartS: 412.5,
      roundNudges: { 3: 2.5, 7: -1 },
      customUrl: "https://youtu.be/m5MbUbRjjU0",
    };
    saveVodCalibration("2775984", "g1", cal);
    expect(window.localStorage.getItem(vodCalibrationStorageKey("2775984", "g1"))).not.toBeNull();
    expect(loadSavedVodCalibration("2775984", "g1")).toEqual(cal);

    window.localStorage.setItem(vodCalibrationStorageKey("2775984", "g2"), "{bad json");
    expect(loadSavedVodCalibration("2775984", "g2")).toEqual({ r1VodStartS: 0, roundNudges: {} });
  });

  it("cascades round anchor nudges forward until overridden by a later round", () => {
    const cal: VodCalibration = { r1VodStartS: 600, roundNudges: { 1: 0, 5: -180, 9: -120 } };
    expect(effectiveNudge(3, cal.roundNudges)).toBe(0);
    expect(effectiveNudge(5, cal.roundNudges)).toBe(-180);
    expect(effectiveNudge(7, cal.roundNudges)).toBe(-180);
    expect(effectiveNudge(9, cal.roundNudges)).toBe(-120);

    expect(replayTimeToVodTime(7, 700, 10, cal)).toBeCloseTo(1130, 2);
    const rounds = [
      { n: 1, duration: 50, offset_s: 0 },
      { n: 5, duration: 40, offset_s: 450 },
      { n: 6, duration: 45, offset_s: 540 },
    ];
    // Round 5 starts at 600 + 450 - 180 = 870; Round 6 inherits -180 -> 600 + 540 - 180 = 960
    expect(resolveVodMoment(975, rounds, cal)).toEqual({
      roundN: 6,
      t: 15,
      phase: "live",
      inRoundOrInterRound: true,
    });
  });

  it("classifies normalized video coordinates into VALORANT broadcast HUD regions", () => {
    expect(describeVideoRegion(0.12, 0.15)).toBe("Top-left minimap");
    expect(describeVideoRegion(0.88, 0.15)).toBe("Top-right kill feed");
    expect(describeVideoRegion(0.08, 0.55)).toBe("Left Attacker HUD");
    expect(describeVideoRegion(0.92, 0.55)).toBe("Right Defender HUD");
    expect(describeVideoRegion(0.5, 0.9)).toBe("Bottom player bar");
    expect(describeVideoRegion(0.5, 0.5)).toBe("Center gameplay/crosshair");
  });

  it("seeds defaultVodCalibration from vodMeta and falls back safely when localStorage holds legacy uncalibrated 0:00", () => {
    const meta = {
      url: "https://www.youtube.com/watch?v=FX64WKVN5bI",
      title: "C9 vs. SEN - Map 2",
      channel: "VALORANT Champions Tour Americas",
      r1_start_s: 163,
      round_nudges: { "6": -42 },
    };

    expect(defaultVodCalibration(meta)).toEqual({
      r1VodStartS: 163,
      roundNudges: { 6: -42 },
      calibrated: true,
    });
    expect(defaultVodCalibration(null)).toEqual({ r1VodStartS: 0, roundNudges: {} });

    // No saved storage -> uses vodMeta
    expect(loadSavedVodCalibration("2775984", "g2", meta)).toEqual({
      r1VodStartS: 163,
      roundNudges: { 6: -42 },
      calibrated: true,
    });

    // Legacy uncalibrated 0:00 placeholder in localStorage -> upgrades to vodMeta
    saveVodCalibration("2775984", "g2", { r1VodStartS: 0, roundNudges: {} });
    expect(loadSavedVodCalibration("2775984", "g2", meta)).toEqual({
      r1VodStartS: 163,
      roundNudges: { 6: -42 },
      calibrated: true,
    });

    // Explicit user override (calibrated: true) -> preserved over vodMeta
    saveVodCalibration("2775984", "g2", { r1VodStartS: 200, roundNudges: {}, calibrated: true });
    expect(loadSavedVodCalibration("2775984", "g2", meta)).toEqual({
      r1VodStartS: 200,
      roundNudges: {},
      calibrated: true,
    });
  });

  it("estimates inter-round spacing dynamically from observed offset_s, buy_duration_s, and expected_buy_s", () => {
    // Derived from observed offset_s gaps (ignores 300s outlier tech pause via median)
    const withOffsets: ReplayRoundTimingLike[] = [
      { n: 1, duration: 40, offset_s: 0 },
      { n: 2, duration: 40, offset_s: 82 }, // gap = 42
      { n: 3, duration: 40, offset_s: 422, pause_s: 300, delay_kind: "tech_pause" }, // outlier gap = 342
      { n: 4, duration: 40, offset_s: 506 }, // gap = 44
    ];
    expect(estimateDynamicInterRoundGapS(withOffsets)).toBe(43);

    // Falls back to buy_duration_s (normal rounds) when offset_s gaps are absent
    const withBuyDurations: ReplayRoundTimingLike[] = [
      { n: 1, duration: 35, buy_duration_s: 45, expected_buy_s: 45, delay_kind: "normal" },
      { n: 2, duration: 35, buy_duration_s: 105, expected_buy_s: 30, timeout_s: 75, delay_kind: "tactical_timeout" },
      { n: 3, duration: 35, buy_duration_s: 47, expected_buy_s: 45, delay_kind: "normal" },
    ];
    expect(estimateDynamicInterRoundGapS(withBuyDurations)).toBe(46);

    // Falls back to expected_buy_s when neither offset_s gaps nor buy_duration_s exist
    const withExpectedOnly: ReplayRoundTimingLike[] = [
      { n: 1, duration: 35, expected_buy_s: 28 },
      { n: 2, duration: 35, expected_buy_s: 32 },
    ];
    expect(estimateDynamicInterRoundGapS(withExpectedOnly)).toBe(30);

    expect(estimateDynamicInterRoundGapS([])).toBe(0);
  });

  it("resolves prematch, buy, timeout, pause, live, and post phases and handles non-monotonic nudges", () => {
    const rounds: ReplayRoundTimingLike[] = [
      {
        n: 1,
        duration: 20,
        buy_start_offset_s: -30,
        offset_s: 0,
        end_offset_s: 20,
        buy_duration_s: 30,
        expected_buy_s: 30,
        delay_kind: "normal",
      },
      {
        n: 2,
        duration: 25,
        buy_start_offset_s: 25,
        offset_s: 115,
        end_offset_s: 140,
        buy_duration_s: 90,
        expected_buy_s: 30,
        timeout_s: 60,
        delay_kind: "tactical_timeout",
      },
      {
        n: 3,
        duration: 30,
        buy_start_offset_s: 145,
        offset_s: 475,
        end_offset_s: 505,
        buy_duration_s: 330,
        expected_buy_s: 30,
        pause_s: 300,
        delay_kind: "tech_pause",
      },
    ];
    const cal: VodCalibration = { r1VodStartS: 100, roundNudges: {} };

    // Before R1 buy_start (100 - 30 = 70)
    expect(resolveVodMoment(50, rounds, cal)).toEqual({
      roundN: 1,
      t: 0,
      phase: "prematch",
      delayKind: "normal",
      inRoundOrInterRound: false,
    });
    // Inside R1 buy (70..100)
    expect(resolveVodMoment(85, rounds, cal)).toEqual({
      roundN: 1,
      t: 0,
      phase: "buy",
      delayKind: "normal",
      inRoundOrInterRound: true,
    });
    // Inside R1 live (100..120)
    expect(resolveVodMoment(112.5, rounds, cal)).toEqual({
      roundN: 1,
      t: 12.5,
      phase: "live",
      delayKind: "normal",
      inRoundOrInterRound: true,
    });
    // Post-round gap between R1 end (120) and R2 buy_start (125)
    expect(resolveVodMoment(122, rounds, cal)).toEqual({
      roundN: 1,
      t: 20,
      phase: "post",
      delayKind: "normal",
      inRoundOrInterRound: true,
    });
    // Inside R2 tactical timeout (125..215)
    expect(resolveVodMoment(180, rounds, cal)).toEqual({
      roundN: 2,
      t: 0,
      phase: "timeout",
      delayKind: "tactical_timeout",
      inRoundOrInterRound: true,
    });
    // Inside R3 tech pause (245..575)
    expect(resolveVodMoment(400, rounds, cal)).toEqual({
      roundN: 3,
      t: 0,
      phase: "pause",
      delayKind: "tech_pause",
      inRoundOrInterRound: true,
    });
    // After R3 live end (605)
    expect(resolveVodMoment(650, rounds, cal)).toEqual({
      roundN: 3,
      t: 30,
      phase: "post",
      delayKind: "tech_pause",
      inRoundOrInterRound: false,
    });

    // Non-monotonic manual nudges: R2 pushed forward +250, R3 back to 0
    // R1 live: 100..120, R2 live: 465..490, R3 live: 575..605 -> wait: R2 +450 puts R2 at 665..690 > R3 (575..605)
    const nonMonotonicCal: VodCalibration = { r1VodStartS: 100, roundNudges: { 2: 450, 3: 0 } };
    expect(resolveVodMoment(590, rounds, nonMonotonicCal)).toEqual({
      roundN: 3,
      t: 15,
      phase: "live",
      delayKind: "tech_pause",
      inRoundOrInterRound: true,
    });
  });

  it("reconciles cut tech pauses from actual VOD duration into cascading negative roundNudges", () => {
    const rounds: ReplayRoundTimingLike[] = [
      { n: 1, duration: 40, offset_s: 0, end_offset_s: 40 },
      { n: 2, duration: 40, offset_s: 75, end_offset_s: 115 },
      { n: 3, duration: 40, offset_s: 270, end_offset_s: 310, pause_s: 120, delay_kind: "tech_pause" },
      { n: 4, duration: 40, offset_s: 345, end_offset_s: 385 },
      { n: 5, duration: 40, offset_s: 720, end_offset_s: 760, pause_s: 300, delay_kind: "tech_pause" },
      { n: 6, duration: 40, offset_s: 795, end_offset_s: 835 },
    ];
    const r1VodStartS = 100;
    // Full GRID span ends at 100 + 835 = 935.
    // Case 1: VOD is 950s (no pauses cut) -> null
    expect(reconcilePausesFromVodDuration(rounds, r1VodStartS, 950)).toBeNull();

    // Case 2: Both pauses (120 + 300 = 420s) cut out, with 15s post-match outro -> vodDurationS = 935 - 420 + 15 = 530
    expect(reconcilePausesFromVodDuration(rounds, r1VodStartS, 530)).toEqual({
      3: -120,
      5: -420,
    });

    // Case 3: Only the 300s pause in R5 was cut out -> vodDurationS = 935 - 300 + 5 = 640
    expect(reconcilePausesFromVodDuration(rounds, r1VodStartS, 640)).toEqual({
      5: -300,
    });
  });

  it("computes Round 1 anchor by subtracting active round nudge to avoid double-counting", () => {
    // R5 at offset 400, t = 10, active nudge = -120 -> VOD time is 100 + 400 - 120 + 10 = 390
    expect(computeRound1Anchor(390, 400, 10, -120)).toBe(100);
    // Clamps to 0 when anchor falls before video start
    expect(computeRound1Anchor(50, 200, 10, 0)).toBe(0);
  });

  it("uses round.vod_start_s directly when present in replayTimeToVodTime and resolveVodMoment", () => {
    const cal: VodCalibration = { r1VodStartS: 0, roundNudges: { 2: 3 } };
    expect(replayTimeToVodTime(1, 0, 12.5, cal, 180)).toBe(192.5);
    expect(replayTimeToVodTime(2, 95, 10, cal, 300)).toBe(313);

    const rounds: ReplayRoundTimingLike[] = [
      { n: 1, duration: 50, vod_start_s: 180, vod_end_s: 230, buy_duration_s: 20 },
      { n: 2, duration: 40, vod_start_s: 300, vod_end_s: 340, buy_duration_s: 20 },
    ];
    expect(resolveVodMoment(195, rounds, { r1VodStartS: 0, roundNudges: {} })).toEqual({
      roundN: 1,
      t: 15,
      phase: "live",
      inRoundOrInterRound: true,
    });
    expect(resolveVodMoment(313, rounds, cal)).toEqual({
      roundN: 2,
      t: 10,
      phase: "live",
      inRoundOrInterRound: true,
    });
  });

  it("uses vodMeta.round_timestamps in defaultVodCalibration, replayTimeToVodTime, and resolveVodMoment", () => {
    const meta = {
      url: "https://www.youtube.com/watch?v=test1234567",
      title: "Match VOD",
      channel: "VCT",
      r1_start_s: 120,
      round_timestamps: [
        { round_n: 1, vod_start_s: 120, vod_buy_end_s: 120, vod_end_s: 170 },
        { round_n: 2, vod_start_s: 230, vod_buy_end_s: 230, vod_end_s: 280 },
      ],
    };
    const cal = defaultVodCalibration(meta);
    expect(cal.roundTimestamps).toHaveLength(2);
    expect(replayTimeToVodTime(2, 0, 15, cal)).toBe(245);

    const rounds: ReplayRoundTimingLike[] = [
      { n: 1, duration: 50 },
      { n: 2, duration: 50 },
    ];
    expect(resolveVodMoment(245, rounds, cal)).toEqual({
      roundN: 2,
      t: 15,
      phase: "live",
      inRoundOrInterRound: true,
    });
  });

  describe("vods.space-style round timestamps", () => {
    // Demo replays carry durations only: no offset_s, no per-round VOD starts.
    const bare: ReplayRoundTimingLike[] = [
      { n: 1, duration: 70 },
      { n: 2, duration: 50 },
      { n: 3, duration: 80 },
      { n: 4, duration: 60 },
    ];

    it("pads unstamped rounds with a realistic buy/round-end gap instead of 0s", () => {
      const cal: VodCalibration = { r1VodStartS: 100, roundNudges: {} };
      expect(vodTimeForReplay(1, 0, bare, cal)).toBe(100);
      expect(vodTimeForReplay(2, 0, bare, cal)).toBe(100 + 70 + DEFAULT_INTER_ROUND_GAP_S);
    });

    it("re-anchors every later unstamped round from the nearest stamped round", () => {
      const cal: VodCalibration = {
        r1VodStartS: 100,
        roundNudges: {},
        roundTimestamps: [{ round_n: 3, vod_start_s: 500, vod_end_s: 580 }],
      };
      expect(vodTimeForReplay(3, 0, bare, cal)).toBe(500);
      expect(vodTimeForReplay(4, 0, bare, cal)).toBe(500 + 80 + DEFAULT_INTER_ROUND_GAP_S);
      // Video time maps back like vods.space: last round whose start <= t.
      expect(resolveVodMoment(505, bare, cal)).toMatchObject({ roundN: 3, t: 5, phase: "live" });
    });

    it("learns the inter-round gap from stamped rounds", () => {
      const cal: VodCalibration = {
        r1VodStartS: 100,
        roundNudges: {},
        roundTimestamps: [
          { round_n: 1, vod_start_s: 100, vod_end_s: 170 },
          { round_n: 2, vod_start_s: 230, vod_end_s: 280 }, // 60s gap after R1
        ],
      };
      expect(vodTimeForReplay(3, 0, bare, cal)).toBe(230 + 50 + 60);
    });
  });

  it("extracts ?t= start parameter in defaultVodCalibration and upgrades legacy 0:00 storage", () => {
    const meta = {
      url: "https://youtu.be/LN73fH5Keyg?t=262",
      title: "EG vs C9 - Breeze",
      channel: "VCT Americas",
      r1_start_s: 0,
      round_timestamps: [],
    };
    expect(defaultVodCalibration(meta)).toEqual({
      r1VodStartS: 262,
      roundNudges: {},
      calibrated: true,
    });

    saveVodCalibration("729749", "1", { r1VodStartS: 0, roundNudges: {} });
    expect(loadSavedVodCalibration("729749", "1", meta)).toEqual({
      r1VodStartS: 262,
      roundNudges: {},
      calibrated: true,
    });
  });

  it("offsets map-relative round_timestamps and r1_start_s by ?t=N when ?t=N - start > 120s (vods.space rule)", () => {
    const meta = {
      url: "https://youtu.be/LN73fH5Keyg?t=2681",
      title: "Map 2 Haven",
      channel: "VCT Americas",
      r1_start_s: 30,
      round_timestamps: [
        { round_n: 1, vod_start_s: 30, vod_buy_end_s: 30, vod_end_s: 90 },
        { round_n: 2, vod_start_s: 130, vod_buy_end_s: 130, vod_end_s: 195 },
      ],
    };
    const cal = defaultVodCalibration(meta);
    expect(cal.r1VodStartS).toBe(2711);
    expect(cal.roundTimestamps?.[0].vod_start_s).toBe(2711);
    expect(cal.roundTimestamps?.[1].vod_start_s).toBe(2811);

    saveVodCalibration("729749", "2", {
      r1VodStartS: 0,
      roundNudges: {},
      customUrl: "https://youtu.be/LN73fH5Keyg?t=2681",
      roundTimestamps: [{ round_n: 1, vod_start_s: 40, vod_end_s: 95 }],
      calibrated: true,
    });
    const saved = loadSavedVodCalibration("729749", "2", meta);
    expect(saved.roundTimestamps?.[0].vod_start_s).toBe(2721);
  });

  it("computes round-scoped VOD scrubber bounds clamped before the next round", () => {
    const rounds: ReplayRoundTimingLike[] = [
      { n: 1, duration: 80, vod_start_s: 380, vod_end_s: 460 },
      { n: 2, duration: 50, vod_start_s: 495, vod_end_s: 545 },
    ];
    const cal: VodCalibration = { r1VodStartS: 380, roundNudges: {} };
    expect(roundVodBounds(1, rounds, cal)).toEqual({
      roundN: 1,
      buyStartVodS: 355,
      liveStartVodS: 380,
      liveEndVodS: 460,
      scrubberEndVodS: 460,
      nextLiveStartVodS: 495,
    });
    // At 475s (within 25s pre-R2 buy window), resolves to R2 buy phase (t=0) instead of R1 post
    expect(resolveVodMoment(475, rounds, cal)).toMatchObject({ roundN: 2, t: 0, phase: "buy" });
  });
});
