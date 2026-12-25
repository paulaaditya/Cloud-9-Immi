import json
import pytest
from pathlib import Path
from unittest.mock import patch

from src.vod.preprocessor import (
    VodAnalysis,
    analysis_cache_path,
    load_vod_analysis,
    save_vod_analysis,
)


def test_analysis_cache_path_returns_path_under_cache_dir(tmp_path):
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        p = analysis_cache_path("2775984", "pearl")
    assert p == tmp_path / "vod_analysis" / "2775984_pearl.json"


def test_load_vod_analysis_returns_none_when_missing(tmp_path):
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        result = load_vod_analysis("9999999", "ascent")
    assert result is None


def test_save_and_load_vod_analysis_roundtrip(tmp_path):
    analysis: VodAnalysis = {
        "r1_start_s": 380.0,
        "round_nudges": {3: 1.08, 5: -884.26},
        "minimap_windows": [(380.0, 2100.0), (2200.0, 3800.0)],
    }
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        save_vod_analysis("2775984", "ascent", analysis)
        loaded = load_vod_analysis("2775984", "ascent")
    assert loaded is not None
    assert loaded["r1_start_s"] == 380.0
    assert loaded["round_nudges"] == {3: 1.08, 5: -884.26}
    assert loaded["minimap_windows"] == [(380.0, 2100.0), (2200.0, 3800.0)]


def test_load_vod_analysis_returns_none_on_corrupt_json(tmp_path):
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        p = analysis_cache_path("bad", "map")
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("not valid json")
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        result = load_vod_analysis("bad", "map")
    assert result is None


import numpy as np

from src.vod.preprocessor import score_minimap_crop, build_synthetic_minimap_crop


def test_score_minimap_crop_returns_float_in_range():
    """score_minimap_crop must return a float in [0, 1] without crashing."""
    crop = build_synthetic_minimap_crop(dark=True)

    class MockProcessor:
        def __call__(self, text=None, images=None, return_tensors=None, padding=None):
            import torch
            return {
                "input_ids": torch.zeros(2, 5, dtype=torch.long),
                "attention_mask": torch.ones(2, 5, dtype=torch.long),
                "pixel_values": torch.zeros(1, 3, 224, 224),
            }

    class MockModel:
        def get_text_features(self, **kw):
            import torch
            return torch.randn(2, 512)

        def get_image_features(self, **kw):
            import torch
            return torch.randn(1, 512)

    score = score_minimap_crop(crop, MockModel(), MockProcessor())
    assert 0.0 <= score <= 1.0


def test_build_synthetic_minimap_crop_dark_vs_bright():
    dark = build_synthetic_minimap_crop(dark=True)
    bright = build_synthetic_minimap_crop(dark=False)
    assert dark.shape == (224, 224, 3)
    assert bright.shape == (224, 224, 3)
    assert dark.mean() < bright.mean()


from unittest.mock import MagicMock
from src.vod.preprocessor import extract_frames_from_file


def test_extract_frames_from_file_returns_crops(tmp_path):
    """extract_frames_from_file must return (timestamp, crop) tuples without error.
    Uses a mock av container to avoid needing a real video file."""
    fake_frame = MagicMock()
    fake_array = np.zeros((720, 1280, 3), dtype=np.uint8)
    fake_frame.to_ndarray.return_value = fake_array
    fake_frame.pts = 1000
    fake_frame.time_base = MagicMock()
    fake_frame.time_base.__float__ = lambda s: 1 / 1000

    fake_stream = MagicMock()
    fake_stream.average_rate = MagicMock()
    fake_stream.average_rate.__float__ = lambda s: 30.0
    fake_stream.time_base = fake_frame.time_base
    fake_stream.type = "video"

    fake_container = MagicMock()
    fake_container.streams.video = [fake_stream]
    fake_container.decode.return_value = iter([fake_frame])

    with patch("av.open", return_value=fake_container):
        frames = extract_frames_from_file("fake.mp4", sample_fps=1.0, top_left_fraction=0.15)

    assert isinstance(frames, list)
    for ts, crop in frames:
        assert isinstance(ts, float)
        assert isinstance(crop, np.ndarray)
        assert crop.ndim == 3
        assert crop.shape[2] == 3


def test_extract_frames_top_left_crop_is_15_percent(tmp_path):
    """Crops must be the top-left 15% x 15% of the full frame."""
    fake_frame = MagicMock()
    full = np.arange(720 * 1280 * 3, dtype=np.uint8).reshape(720, 1280, 3)
    fake_frame.to_ndarray.return_value = full
    fake_frame.pts = 0
    fake_frame.time_base = MagicMock()
    fake_frame.time_base.__float__ = lambda s: 1 / 1000

    fake_stream = MagicMock()
    fake_stream.average_rate = MagicMock()
    fake_stream.average_rate.__float__ = lambda s: 1.0
    fake_stream.time_base = fake_frame.time_base
    fake_stream.type = "video"

    fake_container = MagicMock()
    fake_container.streams.video = [fake_stream]
    fake_container.decode.return_value = iter([fake_frame])

    with patch("av.open", return_value=fake_container):
        frames = extract_frames_from_file("fake.mp4", sample_fps=1.0, top_left_fraction=0.15)

    if frames:
        _, crop = frames[0]
        assert crop.shape[0] == int(720 * 0.15)
        assert crop.shape[1] == int(1280 * 0.15)


from src.vod.preprocessor import detect_minimap_windows, frames_to_scored_sequence


def test_detect_minimap_windows_basic():
    """Windows must merge nearby high-score regions and filter short ones."""
    scored = [
        (10.0, 0.9), (11.0, 0.9), (12.0, 0.8),
        (13.0, 0.1),
        (20.0, 0.9), (21.0, 0.9), (22.0, 0.9), (23.0, 0.9),
        (24.0, 0.9), (25.0, 0.9), (26.0, 0.9), (27.0, 0.9),
        (28.0, 0.9), (29.0, 0.9), (30.0, 0.9), (31.0, 0.9),
        (32.0, 0.9), (33.0, 0.9), (34.0, 0.9), (35.0, 0.9),
        (36.0, 0.9), (37.0, 0.9), (38.0, 0.9), (39.0, 0.9),
        (40.0, 0.9), (41.0, 0.9),
        (60.0, 0.1),
    ]
    windows = detect_minimap_windows(scored, threshold=0.35, min_window_s=20.0, merge_gap_s=5.0)
    assert len(windows) == 1
    start, end = windows[0]
    assert 19.0 <= start <= 21.0
    assert 40.0 <= end <= 42.0


def test_detect_minimap_windows_merges_gap():
    """A gap shorter than merge_gap_s must be merged into one window."""
    scored = []
    for t in range(0, 50):
        scored.append((float(t), 0.9 if t < 20 or t >= 23 else 0.1))
    windows = detect_minimap_windows(scored, threshold=0.35, min_window_s=5.0, merge_gap_s=5.0)
    assert len(windows) == 1
    start, end = windows[0]
    assert start < 5.0
    assert end > 44.0


def test_detect_minimap_windows_empty_scored():
    assert detect_minimap_windows([], threshold=0.35, min_window_s=20.0) == []


def test_frames_to_scored_sequence_calls_score_per_frame():
    frames = [(1.0, build_synthetic_minimap_crop(dark=True)), (2.0, build_synthetic_minimap_crop(dark=False))]

    class MockProcessor:
        def __call__(self, text=None, images=None, return_tensors=None, padding=None):
            import torch
            return {
                "input_ids": torch.zeros(5, 5, dtype=torch.long),
                "attention_mask": torch.ones(5, 5, dtype=torch.long),
                "pixel_values": torch.zeros(1, 3, 224, 224),
            }

    class MockModel:
        def get_text_features(self, **kw):
            import torch
            return torch.randn(5, 512)

        def get_image_features(self, **kw):
            import torch
            return torch.randn(1, 512)

    scored = frames_to_scored_sequence(frames, MockModel(), MockProcessor())
    assert len(scored) == 2
    for ts, score in scored:
        assert isinstance(ts, float)
        assert 0.0 <= score <= 1.0


from src.vod.preprocessor import align_r1_start_from_windows


def _make_rounds(n: int, offset_s: float = 112.0, duration: float = 100.0):
    """Make n rounds all with offset_s inter-round gap and duration seconds of live play."""
    rounds = []
    for i in range(n):
        rounds.append({
            "n": i + 1,
            "offset_s": offset_s,
            "duration": duration,
        })
    return rounds


def test_align_r1_start_finds_correct_anchor():
    """Given windows that exactly match simulated round positions, alignment must recover r1_start_s."""
    true_r1 = 380.0
    rounds = _make_rounds(5, offset_s=112.0, duration=85.0)

    windows = []
    cur = true_r1
    for r in rounds:
        windows.append((cur, cur + r["duration"]))
        cur += r["offset_s"]

    result = align_r1_start_from_windows(windows, rounds, search_range_s=60.0)
    assert abs(result - true_r1) <= 2.0


def test_align_r1_start_returns_first_window_start_on_no_rounds():
    windows = [(100.0, 200.0)]
    result = align_r1_start_from_windows(windows, rounds=[], search_range_s=60.0)
    assert result == 100.0


def test_align_r1_start_returns_first_window_start_on_no_windows():
    rounds = _make_rounds(3)
    result = align_r1_start_from_windows([], rounds, search_range_s=60.0)
    assert result == 0.0


from src.vod.preprocessor import run_vod_preprocessing


def test_run_vod_preprocessing_returns_cached_on_hit(tmp_path):
    """If cache exists, run_vod_preprocessing returns it without calling extract_frames."""
    cached: VodAnalysis = {
        "r1_start_s": 380.0,
        "round_nudges": {},
        "minimap_windows": [(380.0, 2100.0)],
    }
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        save_vod_analysis("2775984", "ascent", cached)
        result = run_vod_preprocessing(
            series_id="2775984",
            map_name="ascent",
            youtube_url="https://www.youtube.com/watch?v=FAKE",
            rounds=[],
            force=False,
        )
    assert result["r1_start_s"] == 380.0
    assert result["minimap_windows"][0][0] == 380.0


def test_run_vod_preprocessing_force_ignores_cache(tmp_path):
    """force=True must bypass cache and call the full pipeline."""
    cached: VodAnalysis = {
        "r1_start_s": 380.0,
        "round_nudges": {},
        "minimap_windows": [(380.0, 2100.0)],
    }
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        save_vod_analysis("2775984", "ascent", cached)

        with patch("src.vod.preprocessor.extract_frames_from_youtube", return_value=[]) as mock_extract, \
             patch("src.vod.preprocessor.load_clip_model", return_value=(MagicMock(), MagicMock())):
            result = run_vod_preprocessing(
                series_id="2775984",
                map_name="ascent",
                youtube_url="https://www.youtube.com/watch?v=FAKE",
                rounds=[],
                force=True,
            )
        mock_extract.assert_called_once()
    assert result["minimap_windows"] == []


def test_save_and_load_vod_analysis_preserves_youtube_url(tmp_path):
    analysis: VodAnalysis = {
        "youtube_url": "https://youtu.be/LN73fH5Keyg?t=2681",
        "r1_start_s": 2681.0,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": [{"round_n": 1, "vod_start_s": 2681.0, "vod_buy_end_s": 2681.0, "vod_end_s": 2740.0}],
    }
    with patch("src.vod.preprocessor.cache_dir", return_value=tmp_path):
        save_vod_analysis("729749", "haven", analysis)
        loaded = load_vod_analysis("729749", "haven")
    assert loaded is not None
    assert loaded.get("youtube_url") == "https://youtu.be/LN73fH5Keyg?t=2681"


def test_extract_frames_from_youtube_respects_start_end_window():
    from src.vod.preprocessor import extract_frames_from_youtube

    seen_seeks: list[float] = []

    class FakeStream:
        time_base = 1.0

    class FakeFrame:
        def __init__(self, ts: float):
            self.pts = ts

        def to_ndarray(self, format: str = "rgb24"):
            return np.zeros((720, 1280, 3), dtype=np.uint8)

    class FakeContainer:
        def __init__(self):
            self._last_ts = 0.0
            self.streams = type("S", (), {"video": [FakeStream()]})()

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def seek(self, offset: int, stream=None, backward=True, any_frame=False):
            self._last_ts = float(offset)
            seen_seeks.append(self._last_ts)

        def decode(self, vs):
            yield FakeFrame(self._last_ts)

    fake_info = {"url": "https://cdn.example/video.mp4", "filesize": 1000, "duration": 9000.0, "http_headers": {}}
    with patch("src.vod.preprocessor._resolve_youtube_format", return_value=fake_info), \
         patch("src.vod.preprocessor._HttpRangeReader", return_value=object()), \
         patch("av.open", side_effect=lambda *a, **kw: FakeContainer()):
        out = extract_frames_from_youtube(
            "https://youtu.be/LN73fH5Keyg?t=2681",
            sample_fps=0.2,
            crop_region="top_center",
            workers=1,
            start_s=2680.0,
            end_s=2695.0,
        )

    assert seen_seeks == [2680.0, 2685.0, 2690.0, 2695.0]
    assert [ts for ts, _ in out] == [2680.0, 2685.0, 2690.0, 2695.0]
