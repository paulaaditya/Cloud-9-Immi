"""Offline VOD pre-processing: frame sampling, minimap detection, alignment, cache I/O."""

import json
import logging
from pathlib import Path
from typing import Any, Dict, Generator, List, NotRequired, Optional, Tuple, TypedDict

import numpy as np
import torch
import torch.nn.functional as F

log = logging.getLogger(__name__)

VOD_PREPROCESSOR_VERSION = "v1"


def cache_dir() -> Path:
    """Return the local directory used for caching VOD analysis artifacts."""
    return Path(".vod-cache")


class VodAnalysis(TypedDict):
    """Cached result of one VOD pre-processing run."""
    r1_start_s: float
    round_nudges: Dict[int, float]
    minimap_windows: List[Tuple[float, float]]  # [(start_s, end_s), ...]
    round_timestamps: NotRequired[List[Dict[str, Any]]]
    youtube_url: NotRequired[str]


def analysis_cache_path(series_id: str, map_name: str) -> Path:
    """Return the path where this VOD's analysis JSON is cached."""
    return cache_dir() / "vod_analysis" / f"{series_id}_{map_name}.json"


def _parse_round_timestamps(raw_list: Any) -> List[Dict[str, Any]]:
    parsed: List[Dict[str, Any]] = []
    if not isinstance(raw_list, list):
        return parsed
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        parsed.append(
            {
                "round_n": int(item["round_n"]),
                "vod_start_s": float(item["vod_start_s"]),
                "vod_buy_end_s": float(item["vod_buy_end_s"]) if item.get("vod_buy_end_s") is not None else None,
                "vod_end_s": float(item["vod_end_s"]),
            }
        )
    return parsed


def load_vod_analysis(series_id: str, map_name: str) -> Optional[VodAnalysis]:
    """Load cached VOD analysis. Returns None if missing or corrupt."""
    path = analysis_cache_path(series_id, map_name)
    if not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        out: VodAnalysis = VodAnalysis(
            r1_start_s=float(raw["r1_start_s"]),
            round_nudges={int(k): float(v) for k, v in raw.get("round_nudges", {}).items()},
            minimap_windows=[(float(w[0]), float(w[1])) for w in raw.get("minimap_windows", [])],
        )
        if "round_timestamps" in raw:
            out["round_timestamps"] = _parse_round_timestamps(raw.get("round_timestamps"))
        if isinstance(raw.get("youtube_url"), str) and raw["youtube_url"].strip():
            out["youtube_url"] = raw["youtube_url"].strip()
        return out
    except Exception as exc:
        log.warning("Corrupt VOD analysis cache at %s: %s", path, exc)
        return None


def save_vod_analysis(series_id: str, map_name: str, analysis: VodAnalysis) -> None:
    """Write VOD analysis to cache as JSON."""
    path = analysis_cache_path(series_id, map_name)
    path.parent.mkdir(parents=True, exist_ok=True)
    data: Dict[str, Any] = {
        "version": VOD_PREPROCESSOR_VERSION,
        "series_id": series_id,
        "map_name": map_name,
        "r1_start_s": analysis["r1_start_s"],
        "round_nudges": {str(k): v for k, v in analysis.get("round_nudges", {}).items()},
        "minimap_windows": [list(w) for w in analysis.get("minimap_windows", [])],
    }
    if "round_timestamps" in analysis:
        data["round_timestamps"] = [dict(rt) for rt in analysis.get("round_timestamps", [])]
    if analysis.get("youtube_url"):
        data["youtube_url"] = analysis["youtube_url"]
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


_MINIMAP_PROMPTS = [
    "VALORANT top-down tactical minimap showing player positions on a map",
]
_NONMAP_PROMPTS = [
    "esports broadcast analyst desk interview",
    "player camera face close-up",
    "highlight replay cinematic camera",
    "black screen loading screen",
]
_ALL_PROMPTS = _MINIMAP_PROMPTS + _NONMAP_PROMPTS


def build_synthetic_minimap_crop(dark: bool = True) -> np.ndarray:
    """Return a synthetic 224x224 RGB crop for unit testing (dark=minimap-like)."""
    base = 30 if dark else 200
    arr = np.full((224, 224, 3), base, dtype=np.uint8)
    if dark:
        for cx, cy, col in [(50, 50, (255, 100, 100)), (100, 80, (100, 100, 255))]:
            arr[cy - 5 : cy + 5, cx - 5 : cx + 5] = col
    return arr


def score_minimap_crop(
    crop_rgb: np.ndarray,
    model,
    processor,
) -> float:
    """Return probability in [0,1] that crop_rgb shows a VALORANT minimap.

    Uses CLIP cosine similarity between the image and each text prompt.
    The minimap score is softmax weight of the minimap prompt(s) among all prompts.
    """
    inputs = processor(
        text=_ALL_PROMPTS,
        images=crop_rgb,
        return_tensors="pt",
        padding=True,
    )
    with torch.no_grad():
        text_feats = model.get_text_features(
            input_ids=inputs["input_ids"],
            attention_mask=inputs["attention_mask"],
        )
        image_feats = model.get_image_features(pixel_values=inputs["pixel_values"])

    text_feats = F.normalize(text_feats, dim=-1)
    image_feats = F.normalize(image_feats, dim=-1)

    logits = (image_feats @ text_feats.T).squeeze(0)
    probs = logits.softmax(dim=-1).cpu().numpy()
    n_minimap = len(_MINIMAP_PROMPTS)
    return float(probs[:n_minimap].sum())


def load_clip_model():
    """Load openai/clip-vit-base-patch32 from transformers. Returns (model, processor)."""
    from transformers import CLIPModel, CLIPProcessor
    model = CLIPModel.from_pretrained("openai/clip-vit-base-patch32")
    processor = CLIPProcessor.from_pretrained("openai/clip-vit-base-patch32")
    model.eval()
    return model, processor


def _iter_frames_av(container, sample_fps: float) -> Generator[tuple[float, np.ndarray], None, None]:
    """Yield (timestamp_s, full_frame_rgb) at sample_fps from an open av container."""
    video_stream = container.streams.video[0]
    video_fps = float(video_stream.average_rate)
    step = max(1, round(video_fps / sample_fps))
    frame_idx = 0
    tb = float(video_stream.time_base)

    for frame in container.decode(video_stream):
        if frame_idx % step == 0:
            ts = float(frame.pts) * tb if frame.pts is not None else frame_idx / video_fps
            rgb = frame.to_ndarray(format="rgb24")
            yield ts, rgb
        frame_idx += 1


def _crop_top_left(frame_rgb: np.ndarray, fraction: float) -> np.ndarray:
    h, w = frame_rgb.shape[:2]
    h_crop = max(1, int(h * fraction))
    w_crop = max(1, int(w * fraction))
    return frame_rgb[:h_crop, :w_crop, :].copy()


def _crop_top_center(frame_rgb: np.ndarray) -> np.ndarray:
    """Crop top 12% height, middle 30% width for scoreboard/timer HUD."""
    h, w = frame_rgb.shape[:2]
    h_crop = max(1, int(h * 0.12))
    w_crop = max(1, int(w * 0.30))
    x0 = max(0, (w - w_crop) // 2)
    return frame_rgb[:h_crop, x0 : x0 + w_crop, :].copy()


def _crop_frame(
    frame_rgb: np.ndarray,
    crop_region: str = "top_left",
    top_left_fraction: float = 0.15,
) -> np.ndarray:
    if crop_region == "top_center":
        return _crop_top_center(frame_rgb)
    if crop_region == "top_left":
        return _crop_top_left(frame_rgb, top_left_fraction)
    raise ValueError(f"Unsupported crop_region: {crop_region!r}")


def extract_frames_from_file(
    video_path: str,
    sample_fps: float = 1.0,
    top_left_fraction: float = 0.15,
    crop_region: str = "top_left",
) -> list[tuple[float, np.ndarray]]:
    """Extract HUD crops from a local video file at sample_fps."""
    import av
    results: list[tuple[float, np.ndarray]] = []
    with av.open(video_path) as container:
        for ts, rgb in _iter_frames_av(container, sample_fps):
            results.append((ts, _crop_frame(rgb, crop_region, top_left_fraction)))
    return results


class _HttpRangeReader:
    """Seekable read-only file over HTTP range requests, for PyAV.

    ffmpeg's own HTTPS client gets its connection reset by googlevideo on some networks
    (WinError 10054) while Python's urllib works, so we fetch bytes ourselves in small cached
    blocks. Only the blocks PyAV touches are downloaded, so keyframe sampling stays cheap.
    """

    BLOCK = 256 * 1024
    MAX_CACHED_BLOCKS = 64

    def __init__(self, resolve, size: int):
        self._resolve = resolve  # (refresh: bool) -> (url, headers); refresh=True re-signs the URL
        self._url, self._headers = resolve(False)
        self._size = size
        self._pos = 0
        self._blocks: "dict[int, bytes]" = {}

    def _fetch(self, idx: int) -> bytes:
        import urllib.request

        if idx in self._blocks:
            return self._blocks[idx]
        lo = idx * self.BLOCK
        hi = min(self._size, lo + self.BLOCK) - 1
        last_exc: Optional[Exception] = None
        for attempt in range(4):
            try:
                req = urllib.request.Request(self._url, headers={**self._headers, "Range": f"bytes={lo}-{hi}"})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    data = resp.read()
                if len(self._blocks) >= self.MAX_CACHED_BLOCKS:
                    self._blocks.pop(next(iter(self._blocks)))
                self._blocks[idx] = data
                return data
            except Exception as exc:  # transient reset / expired URL: back off, refresh, retry
                last_exc = exc
                if attempt >= 1:
                    self._url, self._headers = self._resolve(True)
        raise IOError(f"range fetch failed at byte {lo}: {last_exc}")

    def read(self, n: int = -1) -> bytes:
        if self._pos >= self._size:
            return b""
        if n is None or n < 0:
            n = self._size - self._pos
        n = min(n, self._size - self._pos)
        out = bytearray()
        while len(out) < n:
            idx, off = divmod(self._pos, self.BLOCK)
            chunk = self._fetch(idx)[off : off + (n - len(out))]
            if not chunk:
                break
            out += chunk
            self._pos += len(chunk)
        return bytes(out)

    def seek(self, offset: int, whence: int = 0) -> int:
        if whence == 0:
            self._pos = offset
        elif whence == 1:
            self._pos += offset
        elif whence == 2:
            self._pos = self._size + offset
        elif whence == 65536:  # AVSEEK_SIZE
            return self._size
        self._pos = max(0, min(self._pos, self._size))
        return self._pos

    def tell(self) -> int:
        return self._pos

    def seekable(self) -> bool:
        return True

    def readable(self) -> bool:
        return True

    def close(self) -> None:
        self._blocks.clear()


def _resolve_youtube_format(youtube_url: str) -> dict:
    import yt_dlp

    ydl_opts = {
        "format": "bestvideo[height<=720][ext=mp4]/bestvideo[height<=720]/bestvideo",
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        return ydl.extract_info(youtube_url, download=False)


def extract_frames_from_youtube(
    youtube_url: str,
    sample_fps: float = 1.0,
    top_left_fraction: float = 0.15,
    crop_region: str = "top_left",
    workers: int = 6,
    start_s: float = 0.0,
    end_s: Optional[float] = None,
) -> list[tuple[float, np.ndarray]]:
    """Extract HUD crops from a YouTube VOD at sample_fps without downloading the whole video.

    yt-dlp resolves the video-only stream; bytes are fetched with Python HTTP range requests
    (see _HttpRangeReader) and each sample is a keyframe seek, so a 50-minute 720p VOD sampled
    every few seconds only pulls a small fraction of the file.
    """
    import av

    info = _resolve_youtube_format(youtube_url)
    size = int(info.get("filesize") or info.get("filesize_approx") or 0)
    duration_s = float(info.get("duration") or 0.0)

    def resolve(refresh: bool = False):
        fresh = _resolve_youtube_format(youtube_url) if refresh else info
        return fresh["url"], dict(fresh.get("http_headers") or {})

    step_s = 1.0 / max(sample_fps, 1e-6)
    hi_s = min(duration_s, end_s) if end_s is not None and duration_s > 0 else (end_s if end_s is not None else duration_s)
    lo_s = max(0.0, float(start_s))
    targets: list[float] = []
    cur_t = lo_s
    while hi_s > lo_s and cur_t <= hi_s + 1e-6:
        targets.append(round(cur_t, 3))
        cur_t += step_s

    def sample_range(chunk: list[float]) -> list[tuple[float, np.ndarray]]:
        # One reader + container per worker: PyAV containers are not thread-safe, and network waits
        # dominate, so a few parallel workers cut a full-map scan from ~25 min to a few minutes.
        out: list[tuple[float, np.ndarray]] = []
        reader = _HttpRangeReader(resolve, size)
        with av.open(reader, mode="r") as container:
            vs = container.streams.video[0]
            tb = float(vs.time_base)
            for ts in chunk:
                try:
                    container.seek(int(ts / tb), stream=vs, backward=True, any_frame=False)
                    frame = next(container.decode(vs), None)
                except Exception:
                    frame = None  # skip an undecodable sample rather than failing the whole VOD
                if frame is not None:
                    frame_ts = float(frame.pts) * tb if frame.pts is not None else ts
                    out.append((frame_ts, _crop_frame(frame.to_ndarray(format="rgb24"), crop_region, top_left_fraction)))
        return out

    if not targets:
        return []
    n_workers = max(1, min(workers, len(targets)))
    per = -(-len(targets) // n_workers)
    chunks = [targets[i : i + per] for i in range(0, len(targets), per)]
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=n_workers) as pool:
        parts = list(pool.map(sample_range, chunks))
    # Keyframe seeks can land on the same frame twice; keep one sample per timestamp.
    seen: dict[float, np.ndarray] = {}
    for part in parts:
        for ts, crop in part:
            seen.setdefault(round(ts, 2), crop)
    return sorted(seen.items(), key=lambda item: item[0])


def frames_to_scored_sequence(
    frames: list[tuple[float, np.ndarray]],
    model,
    processor,
) -> list[tuple[float, float]]:
    """Score each frame crop with CLIP. Returns list of (timestamp_s, minimap_score)."""
    return [(ts, score_minimap_crop(crop, model, processor)) for ts, crop in frames]


def detect_minimap_windows(
    scored: list[tuple[float, float]],
    threshold: float = 0.35,
    min_window_s: float = 20.0,
    merge_gap_s: float = 5.0,
) -> list[tuple[float, float]]:
    """Convert scored sequence to minimap-visible windows.

    Args:
        scored: (timestamp_s, score) pairs, ordered by timestamp.
        threshold: CLIP score above which a frame is considered minimap-visible.
        min_window_s: Windows shorter than this (seconds) are discarded.
        merge_gap_s: Adjacent windows separated by less than this gap are merged.

    Returns:
        List of (start_s, end_s) tuples representing minimap-visible spans.
    """
    if not scored:
        return []

    spans: list[tuple[float, float]] = []
    in_span = False
    span_start = 0.0
    last_above_ts = 0.0

    for ts, score in scored:
        if score >= threshold:
            if not in_span:
                span_start = ts
                in_span = True
            last_above_ts = ts
        else:
            if in_span:
                spans.append((span_start, last_above_ts))
                in_span = False

    if in_span:
        spans.append((span_start, last_above_ts))

    merged: list[tuple[float, float]] = []
    for start, end in spans:
        if merged and (start - merged[-1][1]) < merge_gap_s:
            merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))

    return [(s, e) for s, e in merged if (e - s) >= min_window_s]


def _round_live_start_s(r1_start_s: float, rounds: list[dict], round_idx: int) -> float:
    """Estimate when round round_idx's live phase starts in VOD time."""
    t = r1_start_s
    for i, r in enumerate(rounds):
        if i == round_idx:
            return t
        t += float(r.get("offset_s") or r.get("duration", 112.0))
    return t


def _in_any_window(t: float, windows: list[tuple[float, float]]) -> bool:
    for start, end in windows:
        if start <= t <= end:
            return True
    return False


def align_r1_start_from_windows(
    minimap_windows: list[tuple[float, float]],
    rounds: list[dict],
    search_range_s: float = 60.0,
    step_s: float = 1.0,
) -> float:
    """Find r1_start_s that maximises the number of rounds whose live-play start falls in a minimap window.

    Args:
        minimap_windows: [(start_s, end_s), ...] where minimap is visible.
        rounds: Replay rounds, each with 'offset_s' and 'duration'.
        search_range_s: Search +/- this many seconds around the first window start.
        step_s: Grid search resolution in seconds.

    Returns:
        Best r1_start_s estimate.
    """
    if not minimap_windows:
        return 0.0
    if not rounds:
        return minimap_windows[0][0]

    anchor = minimap_windows[0][0]
    candidates = np.arange(
        anchor - search_range_s,
        anchor + search_range_s + step_s,
        step_s,
    )
    best_score = -1
    best_r1 = anchor

    for r1 in candidates:
        score = sum(
            1 for i in range(len(rounds))
            if _in_any_window(_round_live_start_s(float(r1), rounds, i), minimap_windows)
        )
        if score > best_score:
            best_score = score
            best_r1 = float(r1)

    return best_r1


def run_vod_preprocessing(
    series_id: str,
    map_name: str,
    youtube_url: str,
    rounds: list[dict],
    force: bool = False,
) -> VodAnalysis:
    """Full pipeline: frame extract -> CLIP score -> window detect -> align -> cache.

    If a cache entry exists and force is False, returns cached result immediately.
    """
    if not force:
        cached = load_vod_analysis(series_id, map_name)
        if cached is not None:
            log.info("VOD analysis cache hit for %s/%s", series_id, map_name)
            return cached

    log.info("Running VOD pre-processing for %s/%s via %s", series_id, map_name, youtube_url)
    model, processor = load_clip_model()
    frames = extract_frames_from_youtube(youtube_url, sample_fps=1.0, top_left_fraction=0.15)
    scored = frames_to_scored_sequence(frames, model, processor)
    windows = detect_minimap_windows(scored, threshold=0.35, min_window_s=20.0, merge_gap_s=5.0)
    r1_start_s = align_r1_start_from_windows(windows, rounds, search_range_s=90.0)

    analysis: VodAnalysis = {
        "r1_start_s": r1_start_s,
        "round_nudges": {},
        "minimap_windows": windows,
    }
    save_vod_analysis(series_id, map_name, analysis)
    log.info("VOD pre-processing complete: %d windows, r1_start_s=%.1f", len(windows), r1_start_s)
    return analysis
