from unittest.mock import MagicMock, patch

import numpy as np
import torch

from src.vod.preprocessor import extract_frames_from_file
from src.vod.round_tracker import (
    RoundTimestamp,
    analyze_youtube_vod_rounds,
    detect_round_boundaries,
    infer_round_starts_from_timers,
    ocr_hud_timer,
    parse_timer_text,
    score_hud_phase,
)


def test_extract_frames_top_center_crop_dimensions():
    fake_frame = MagicMock()
    full = np.zeros((1000, 2000, 3), dtype=np.uint8)
    fake_frame.to_ndarray.return_value = full
    fake_frame.pts = 0
    fake_frame.time_base = MagicMock()
    fake_frame.time_base.__float__ = lambda s: 1 / 1000

    fake_stream = MagicMock()
    fake_stream.average_rate = MagicMock()
    fake_stream.average_rate.__float__ = lambda s: 1.0
    fake_stream.time_base = fake_frame.time_base

    fake_container = MagicMock()
    fake_container.__enter__.return_value = fake_container
    fake_container.streams.video = [fake_stream]
    fake_container.decode.return_value = iter([fake_frame])

    with patch("av.open", return_value=fake_container):
        frames = extract_frames_from_file("fake.mp4", sample_fps=1.0, crop_region="top_center")

    assert len(frames) == 1
    _, crop = frames[0]
    assert crop.shape == (120, 600, 3)


def test_score_hud_phase_returns_deterministic_phase():
    crop = np.zeros((120, 600, 3), dtype=np.uint8)

    class MockProcessor:
        def __call__(self, text=None, images=None, return_tensors=None, padding=None):
            n = len(text)
            return {
                "input_ids": torch.zeros(n, 5, dtype=torch.long),
                "attention_mask": torch.ones(n, 5, dtype=torch.long),
                "pixel_values": torch.zeros(1, 3, 224, 224),
            }

    class MockModel:
        def get_text_features(self, input_ids=None, **kw):
            n = input_ids.shape[0]
            feats = torch.zeros(n, 8)
            for i in range(n):
                feats[i, i % 8] = 1.0
            return feats

        def get_image_features(self, **kw):
            # Align with index 1 -> "live_round"
            feat = torch.zeros(1, 8)
            feat[0, 1] = 1.0
            return feat

    phase = score_hud_phase(crop, MockModel(), MockProcessor())
    assert phase in ("buy_phase", "live_round", "round_end", "break")
    assert phase == "live_round"


def test_detect_round_boundaries_handles_buy_live_end_and_glitches():
    seq: list[tuple[float, str]] = []
    # Pre-match break
    for t in range(0, 10):
        seq.append((float(t), "break"))
    # Round 1: buy (10..25), 1s glitch at 15, live (25..75), round_end (75..82)
    for t in range(10, 25):
        seq.append((float(t), "break" if t == 15 else "buy_phase"))
    for t in range(25, 75):
        seq.append((float(t), "round_end" if t == 40 else "live_round"))
    for t in range(75, 82):
        seq.append((float(t), "round_end"))
    # Tactical timeout / break
    for t in range(82, 110):
        seq.append((float(t), "break"))
    # Round 2: buy (110..125), live (125..165), round_end (165..170)
    for t in range(110, 125):
        seq.append((float(t), "buy_phase"))
    for t in range(125, 165):
        seq.append((float(t), "live_round"))
    for t in range(165, 170):
        seq.append((float(t), "round_end"))

    rounds = detect_round_boundaries(seq, expected_rounds=2)
    assert len(rounds) == 2

    r1: RoundTimestamp = rounds[0]
    assert r1["round_n"] == 1
    assert 9.0 <= r1["vod_start_s"] <= 11.0
    assert r1["vod_buy_end_s"] is not None and 24.0 <= r1["vod_buy_end_s"] <= 26.0
    assert 74.0 <= r1["vod_end_s"] <= 82.0

    r2: RoundTimestamp = rounds[1]
    assert r2["round_n"] == 2
    assert 109.0 <= r2["vod_start_s"] <= 111.0
    assert r2["vod_buy_end_s"] is not None and 124.0 <= r2["vod_buy_end_s"] <= 126.0
    assert 164.0 <= r2["vod_end_s"] <= 170.0


def test_detect_round_boundaries_empty_and_truncates_to_expected():
    assert detect_round_boundaries([], expected_rounds=5) == []

    seq = []
    t = 0.0
    for _ in range(4):
        for _ in range(10):
            seq.append((t, "buy_phase"))
            t += 1.0
        for _ in range(30):
            seq.append((t, "live_round"))
            t += 1.0
        for _ in range(5):
            seq.append((t, "round_end"))
            t += 1.0

    rounds = detect_round_boundaries(seq, expected_rounds=3)
    assert len(rounds) == 3
    assert [r["round_n"] for r in rounds] == [1, 2, 3]


def test_parse_timer_text_handles_standard_and_ocr_separators():
    assert parse_timer_text("1:37") == 97.0
    assert parse_timer_text("0:45") == 45.0
    assert parse_timer_text("1.37") == 97.0
    assert parse_timer_text("1;37") == 97.0
    assert parse_timer_text("0:00") == 0.0
    assert parse_timer_text("1:40") == 100.0
    assert parse_timer_text("1:45") is None
    assert parse_timer_text("1:75") is None
    assert parse_timer_text("garbage") is None


def test_infer_round_starts_from_timers_clusters_rounds():
    # Round 1 starts at 380.0s: obs 385 -> 1:35 (95s), obs 390 -> 1:30 (90s), obs 400 -> 1:20 (80s)
    # Round 2 starts at 495.0s: obs 505 -> 1:30 (90s), obs 515 -> 1:20 (80s)
    observations = [
        (385.0, "1:35"),
        (390.0, "1.30"),
        (400.0, "1:20"),
        (420.0, "not a timer"),
        (505.0, "1:30"),
        (515.0, "1;20"),
    ]
    rounds = infer_round_starts_from_timers(observations, round_duration_s=100.0)
    assert len(rounds) == 2
    assert rounds[0]["round_n"] == 1
    assert rounds[0]["vod_start_s"] == 380.0
    assert rounds[0]["vod_buy_end_s"] == 380.0
    assert rounds[0]["vod_end_s"] == 405.0
    assert rounds[1]["round_n"] == 2
    assert rounds[1]["vod_start_s"] == 495.0
    assert rounds[1]["vod_end_s"] == 520.0


def test_ocr_hud_timer_uses_pure_tensor_preprocessing():
    crop = np.full((80, 320, 3), 128, dtype=np.uint8)
    captured_shape = None

    class MockTrOcrModel:
        def generate(self, pixel_values, **kwargs):
            nonlocal captured_shape
            captured_shape = tuple(pixel_values.shape)
            assert pixel_values.dtype == torch.float32
            assert float(pixel_values.min()) >= -1.01 and float(pixel_values.max()) <= 1.01
            return torch.tensor([[1, 2, 3]])

    class MockTrOcrProcessor:
        def batch_decode(self, ids, skip_special_tokens=True):
            return ["1:32"]

    text = ocr_hud_timer(crop, model=MockTrOcrModel(), processor=MockTrOcrProcessor())
    assert text == "1:32"
    assert captured_shape == (1, 3, 384, 384)


def test_analyze_youtube_vod_rounds_uses_ocr_and_caches(tmp_path):
    fake_crop = np.zeros((108, 576, 3), dtype=np.uint8)
    frames = [(105.0, fake_crop), (110.0, fake_crop), (220.0, fake_crop), (225.0, fake_crop)]
    ocr_outputs = iter(["1:35", "1:30", "1:30", "1:25"])

    with patch("src.vod.round_tracker.cache_dir", return_value=tmp_path), \
         patch("src.vod.preprocessor.cache_dir", return_value=tmp_path), \
         patch("src.vod.round_tracker.extract_frames_from_youtube", return_value=frames) as mock_extract, \
         patch("src.vod.round_tracker.load_trocr_model", return_value=(MagicMock(), MagicMock())), \
         patch("src.vod.round_tracker.ocr_hud_round", return_value=None), \
         patch("src.vod.round_tracker.ocr_hud_timer", side_effect=lambda *a, **kw: next(ocr_outputs)):
        analysis = analyze_youtube_vod_rounds("s1", "ascent", "https://youtu.be/abc123", expected_rounds=24)

    mock_extract.assert_called_once_with("https://youtu.be/abc123", sample_fps=0.2, crop_region="top_center")
    assert analysis["r1_start_s"] == 100.0
    assert len(analysis["round_timestamps"]) == 2
    assert analysis["round_timestamps"][0]["vod_start_s"] == 100.0
    assert analysis["round_timestamps"][1]["vod_start_s"] == 210.0


def test_analyze_youtube_vod_rounds_falls_back_to_clip_when_few_timer_hits(tmp_path):
    fake_crop = np.zeros((108, 576, 3), dtype=np.uint8)
    frames = [(10.0, fake_crop), (15.0, fake_crop), (20.0, fake_crop), (25.0, fake_crop)]
    phases = iter(["buy_phase", "live_round", "live_round", "round_end"])

    with patch("src.vod.round_tracker.cache_dir", return_value=tmp_path), \
         patch("src.vod.preprocessor.cache_dir", return_value=tmp_path), \
         patch("src.vod.round_tracker.extract_frames_from_youtube", return_value=frames), \
         patch("src.vod.round_tracker.load_trocr_model", return_value=(MagicMock(), MagicMock())), \
         patch("src.vod.round_tracker.ocr_hud_round", return_value=None), \
         patch("src.vod.round_tracker.ocr_hud_timer", return_value=None), \
         patch("src.vod.round_tracker.load_clip_model", return_value=(MagicMock(), MagicMock())), \
         patch("src.vod.round_tracker.score_hud_phase", side_effect=lambda *a, **kw: next(phases)):
        analysis = analyze_youtube_vod_rounds("s2", "haven", "https://youtu.be/xyz789", expected_rounds=24)

    assert len(analysis["round_timestamps"]) == 1
    assert analysis["r1_start_s"] == 10.0


def test_infer_round_starts_drops_misread_clusters_too_close_to_a_real_round():
    from src.vod.round_tracker import infer_round_starts_from_timers

    # Real round starting at 100s (timer 1:40 counts down) read 4 times; one misread ("1:16" read
    # as "1:46"-ish) produces a fake start 24s later, which no real round can do.
    obs = [(110.0, "1:30"), (120.0, "1:20"), (130.0, "1:10"), (140.0, "1:00"), (150.0, "1:14"),
           (300.0, "1:30"), (310.0, "1:20")]
    starts = [rt["vod_start_s"] for rt in infer_round_starts_from_timers(obs)]
    assert starts == [100.0, 290.0]


def test_parse_round_label_tolerates_trocr_misreads():
    from src.vod.round_tracker import parse_round_label

    assert parse_round_label("CHANGE ROUND 1 DATE") == 1
    assert parse_round_label("GROUND 18") == 18
    assert parse_round_label("AMOUNT ROUND 10 WEEK AM") == 10
    assert parse_round_label("DISCOUNT ID:") is None
    assert parse_round_label(None) is None


def test_infer_round_starts_from_labels_ignores_replays_and_keeps_short_rounds():
    from src.vod.round_tracker import infer_round_starts_from_labels

    obs = []
    # Round 1 starts at 100 (timer 1:40 at t=100), 6 samples
    obs += [(100.0 + 5 * i, f"1:{40 - 5 * i:02d}", 1) for i in range(6)]
    # Short round 2 at 200: only one live-timer reading, but correctly labelled
    obs += [(205.0, "1:35", 2), (230.0, "0:20", 2)]
    # Round 3 at 300 with a broadcast replay frame showing round 3's old timer later on
    obs += [(300.0 + 5 * i, f"1:{40 - 5 * i:02d}", 3) for i in range(6)] + [(400.0, "1:30", 3)]
    # Next map in the same VOD restarts at ROUND 1 (fewer frames, so it is dropped)
    obs += [(900.0 + 5 * i, "1:30", 1) for i in range(3)]
    obs += [(250.0 + i, "BUY PHASE", 2) for i in range(10)]  # extra labelled frames, no timer
    starts = {rt["round_n"]: rt["vod_start_s"] for rt in infer_round_starts_from_labels(obs)}
    assert starts == {1: 100.0, 2: 200.0, 3: 300.0}


def test_label_misread_does_not_split_the_map():
    from src.vod.round_tracker import infer_round_starts_from_labels

    obs = []
    for n, start in ((17, 1000.0), (18, 1200.0), (19, 1400.0)):
        obs += [(start + 5 * i, f"1:{40 - 5 * i:02d}", n) for i in range(8)]
    obs.insert(10, (1212.0, "1:28", 1))  # one "ROUND 18" misread as "ROUND 1"
    starts = {rt["round_n"]: rt["vod_start_s"] for rt in infer_round_starts_from_labels(obs)}
    assert starts == {17: 1000.0, 18: 1200.0, 19: 1400.0}


def test_label_inference_fills_unlabelled_rounds_and_caps_end_times():
    from src.vod.round_tracker import infer_round_starts_from_labels

    obs = []
    for n, start in ((1, 100.0), (2, 300.0), (4, 700.0)):
        obs += [(start + 5 * i, f"1:{40 - 5 * i:02d}", n) for i in range(8)]
    obs += [(505.0, "1:35", None), (510.0, "1:30", None), (515.0, "1:25", None)]  # round 3, label unreadable
    obs.append((690.0, "BUY", 1))  # stray late "ROUND 1" label
    rounds = infer_round_starts_from_labels(obs)
    starts = {rt["round_n"]: rt["vod_start_s"] for rt in rounds}
    assert starts == {1: 100.0, 2: 300.0, 3: 500.0, 4: 700.0}
    assert rounds[0]["vod_end_s"] <= 300.0


def test_map_segment_selects_segment_matching_target_start_time():
    from src.vod.round_tracker import _map_segment

    # Map 1 (10 rounds, t=262..1400) vs longer Map 3 (15 rounds, t=5148..7000)
    obs = [(262.0 + r * 60.0 + i * 5.0, r) for r in range(1, 11) for i in range(2)]
    obs += [(5148.0 + r * 60.0 + i * 5.0, r) for r in range(1, 16) for i in range(2)]

    picked_map1 = _map_segment(obs, target_start_s=262.0)
    assert all(ts < 2000.0 for ts, _ in picked_map1)

    picked_map3 = _map_segment(obs, target_start_s=5148.0)
    assert all(ts >= 5000.0 for ts, _ in picked_map3)


def test_analyze_youtube_vod_rounds_passes_window_for_t_param_and_records_url(tmp_path):
    fake_crop = np.zeros((108, 576, 3), dtype=np.uint8)
    frames = [(2685.0, fake_crop), (2690.0, fake_crop)]
    ocr_outputs = iter(["1:35", "1:30"])

    with patch("src.vod.round_tracker.cache_dir", return_value=tmp_path), \
         patch("src.vod.preprocessor.cache_dir", return_value=tmp_path), \
         patch("src.vod.round_tracker.extract_frames_from_youtube", return_value=frames) as mock_extract, \
         patch("src.vod.round_tracker.load_trocr_model", return_value=(MagicMock(), MagicMock())), \
         patch("src.vod.round_tracker.ocr_hud_round", return_value=None), \
         patch("src.vod.round_tracker.ocr_hud_timer", side_effect=lambda *a, **kw: next(ocr_outputs)):
        analysis = analyze_youtube_vod_rounds(
            "729749",
            "haven",
            "https://youtu.be/LN73fH5Keyg?t=2681",
            expected_rounds=24,
            end_s=5148.0,
        )

    mock_extract.assert_called_once_with(
        "https://youtu.be/LN73fH5Keyg?t=2681",
        sample_fps=0.2,
        crop_region="top_center",
        start_s=2681.0,
        end_s=5148.0,
    )
    assert analysis["youtube_url"] == "https://youtu.be/LN73fH5Keyg?t=2681"
