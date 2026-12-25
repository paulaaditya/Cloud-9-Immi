"""HUD vision round-tracker for extracting per-round VOD timestamps."""

import re
import statistics
from typing import List, Optional, Tuple, TypedDict

import numpy as np
import torch
import torch.nn.functional as F

from src.vlr.vod_scraper import parse_youtube_time_s
from src.vod.preprocessor import (
    VodAnalysis,
    cache_dir,
    extract_frames_from_youtube,
    load_clip_model,
    save_vod_analysis,
)


class RoundTimestamp(TypedDict):
    """VOD timestamp bounds for one round."""

    round_n: int
    vod_start_s: float
    vod_buy_end_s: Optional[float]
    vod_end_s: float


_HUD_PHASES: Tuple[Tuple[str, str], ...] = (
    ("buy_phase", "VALORANT top HUD scoreboard showing buy phase countdown and team credits"),
    ("live_round", "VALORANT top HUD scoreboard showing active round timer and agent portraits"),
    ("round_end", "VALORANT HUD banner showing round won or round lost victory screen"),
    ("break", "esports broadcast analyst desk, player cam, or tactical timeout overlay"),
)
_PHASE_LABELS = [label for label, _ in _HUD_PHASES]
_PHASE_PROMPTS = [prompt for _, prompt in _HUD_PHASES]


def score_hud_phase(crop_rgb: np.ndarray, model, processor) -> str:
    """Classify a top-center HUD crop into buy_phase, live_round, round_end, or break."""
    inputs = processor(
        text=_PHASE_PROMPTS,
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
    best_idx = int(logits.argmax(dim=-1).item())
    return _PHASE_LABELS[best_idx]


def _coalesce_runs(
    phase_sequence: List[Tuple[float, str]],
) -> List[Tuple[str, float, float]]:
    """Group consecutive identical phases into (phase, start_s, end_s) runs."""
    if not phase_sequence:
        return []
    ordered = sorted(phase_sequence, key=lambda item: item[0])
    runs: List[Tuple[str, float, float]] = []
    cur_phase, cur_start = ordered[0][1], float(ordered[0][0])
    cur_end = cur_start

    for ts, phase in ordered[1:]:
        fts = float(ts)
        if phase == cur_phase:
            cur_end = fts
        else:
            runs.append((cur_phase, cur_start, cur_end))
            cur_phase, cur_start, cur_end = phase, fts, fts
    runs.append((cur_phase, cur_start, cur_end))
    return runs


def _smooth_glitches(
    runs: List[Tuple[str, float, float]],
    min_glitch_s: float = 3.0,
) -> List[Tuple[str, float, float]]:
    """Merge short (< min_glitch_s) glitches sandwiched by the same phase."""
    if len(runs) < 3:
        return runs

    cleaned = list(runs)
    changed = True
    while changed and len(cleaned) >= 3:
        changed = False
        next_runs: List[Tuple[str, float, float]] = []
        i = 0
        while i < len(cleaned):
            if (
                0 < i < len(cleaned) - 1
                and cleaned[i - 1][0] == cleaned[i + 1][0]
                and (cleaned[i][2] - cleaned[i][1]) < min_glitch_s
            ):
                prev_phase, prev_start, _ = next_runs.pop()
                _, _, next_end = cleaned[i + 1]
                next_runs.append((prev_phase, prev_start, next_end))
                i += 2
                changed = True
            else:
                next_runs.append(cleaned[i])
                i += 1
        cleaned = next_runs
    return cleaned


def detect_round_boundaries(
    phase_sequence: List[Tuple[float, str]],
    expected_rounds: int,
    min_glitch_s: float = 3.0,
) -> List[RoundTimestamp]:
    """Convert a (timestamp_s, phase) sequence into ordered RoundTimestamp windows."""
    if not phase_sequence or expected_rounds <= 0:
        return []

    runs = _smooth_glitches(_coalesce_runs(phase_sequence), min_glitch_s=min_glitch_s)
    rounds: List[RoundTimestamp] = []

    vod_start_s: Optional[float] = None
    vod_buy_end_s: Optional[float] = None
    vod_end_s: Optional[float] = None
    has_live = False

    def _flush() -> None:
        nonlocal vod_start_s, vod_buy_end_s, vod_end_s, has_live
        if vod_start_s is not None and has_live and vod_end_s is not None:
            rounds.append(
                RoundTimestamp(
                    round_n=len(rounds) + 1,
                    vod_start_s=vod_start_s,
                    vod_buy_end_s=vod_buy_end_s,
                    vod_end_s=vod_end_s,
                )
            )
        vod_start_s = None
        vod_buy_end_s = None
        vod_end_s = None
        has_live = False

    for phase, start_s, end_s in runs:
        if phase == "buy_phase":
            if has_live or vod_start_s is not None:
                _flush()
            vod_start_s = start_s
            vod_buy_end_s = None
            vod_end_s = end_s
            has_live = False
        elif phase == "live_round":
            if vod_start_s is None:
                vod_start_s = start_s
            if vod_buy_end_s is None and vod_start_s < start_s:
                vod_buy_end_s = start_s
            vod_end_s = end_s
            has_live = True
        elif phase == "round_end":
            if vod_start_s is not None and has_live:
                vod_end_s = end_s
                _flush()
        elif phase == "break":
            _flush()

    _flush()
    return rounds[:expected_rounds]


_TIMER_RE = re.compile(r"(?<!\d)(\d{1,2})\s*[:.;]\s*(\d{2})(?!\d)")
_MAX_ROUND_TIMER_S = 100.0
_CLUSTER_TOLERANCE_S = 6.0
# The same HUD slot also shows the 0:30 buy-phase countdown and, after a plant, the 0:45 spike
# countdown. Readings <= 45s are therefore ambiguous; only 0:46-1:40 can be the live round timer
# (verified on a real VOD: 0:31-0:45 spike readings created fake rounds and shifted numbering).
_MIN_LIVE_TIMER_S = 45.0
# Two rounds can't start closer than ~50s apart (30s buy + live time + 7s end phase); closer
# clusters come from misread digits, so keep the one backed by more timer readings.
_MIN_ROUND_GAP_S = 50.0


def parse_timer_text(raw: str) -> Optional[float]:
    """Parse a VALORANT round timer string such as '1:37' into seconds in [0, 100]."""
    match = _TIMER_RE.search(raw or "")
    if not match:
        return None
    mins = int(match.group(1))
    secs = int(match.group(2))
    if secs >= 60:
        return None
    total = float(mins * 60 + secs)
    if total < 0.0 or total > _MAX_ROUND_TIMER_S:
        return None
    return total


def infer_round_starts_from_timers(
    observations: List[Tuple[float, str]],
    round_duration_s: float = 100.0,
) -> List[RoundTimestamp]:
    """Infer per-round VOD bounds by clustering candidate round-start timestamps."""
    candidates: List[Tuple[float, float]] = []
    for obs_s, raw_text in observations:
        rem_s = parse_timer_text(raw_text)
        if rem_s is None or rem_s <= _MIN_LIVE_TIMER_S:
            continue
        candidate_start = float(obs_s) - (round_duration_s - rem_s)
        candidates.append((float(obs_s), candidate_start))

    if not candidates:
        return []

    candidates.sort(key=lambda item: item[0])
    clusters: List[List[Tuple[float, float]]] = [[candidates[0]]]

    for obs_s, cand_start in candidates[1:]:
        cur_cluster = clusters[-1]
        med = statistics.median(c for _, c in cur_cluster)
        if abs(cand_start - med) <= _CLUSTER_TOLERANCE_S:
            cur_cluster.append((obs_s, cand_start))
        else:
            clusters.append([(obs_s, cand_start)])

    scored: List[Tuple[float, float, int]] = []
    for cluster in clusters:
        median_start = max(0.0, round(statistics.median(c for _, c in cluster), 2))
        max_obs = round(max(obs for obs, _ in cluster) + 5.0, 2)
        scored.append((median_start, max_obs, len(cluster)))

    scored.sort(key=lambda item: item[0])
    kept: List[Tuple[float, float, int]] = []
    for item in scored:
        if kept and item[0] - kept[-1][0] < _MIN_ROUND_GAP_S:
            if item[2] > kept[-1][2]:
                kept[-1] = item
            continue
        kept.append(item)
    summarized: List[Tuple[float, float]] = [(start, end) for start, end, _ in kept]
    return [
        RoundTimestamp(
            round_n=idx + 1,
            vod_start_s=start_s,
            vod_buy_end_s=start_s,
            vod_end_s=end_s,
        )
        for idx, (start_s, end_s) in enumerate(summarized)
    ]


_MIN_LABELLED_FRAMES = 20


def _map_segment(
    labelled: List[Tuple[float, int]],
    target_start_s: Optional[float] = None,
) -> List[Tuple[float, int]]:
    """Keep the map segment matching target_start_s (or the longest segment when unspecified)."""
    if not labelled:
        return []
    # A single misread ("ROUND 1" for "ROUND 18") must not split the map: only start a new
    # segment when the next 3 readings all stay 5+ below the current round.
    segments: List[List[Tuple[float, int]]] = [[labelled[0]]]
    current = labelled[0][1]
    for i, cur in enumerate(labelled[1:], start=1):
        n = cur[1]
        ahead = [m for _, m in labelled[i : i + 3]]
        if n <= current - 5 and len(ahead) == 3 and all(m <= current - 5 for m in ahead):
            segments.append([])
            current = n
        elif current < n <= current + 3:
            current = n  # normal round progression (ignores wild misreads like 1 -> 38)
        segments[-1].append(cur)
    if target_start_s is not None and target_start_s > 0.0:
        overlapping = [s for s in segments if s[0][0] - 120.0 <= target_start_s <= s[-1][0]]
        if overlapping:
            return max(overlapping, key=len)
        after = [s for s in segments if s[-1][0] >= target_start_s - 120.0]
        if after:
            return min(after, key=lambda s: abs(s[0][0] - target_start_s))
    return max(segments, key=len)


def infer_round_starts_from_labels(
    observations: List[Tuple[float, Optional[str], Optional[int]]],
    round_duration_s: float = 100.0,
    target_start_s: Optional[float] = None,
) -> List[RoundTimestamp]:
    """Round starts keyed by the HUD's own "ROUND N" label (no ordinal drift).

    observations: (vod_s, timer_text, round_label). Each frame with a live-timer reading gives a
    start candidate (vod_s - elapsed) for its labelled round; the round's start is the median of
    its candidates, so a broadcast replay (1-2 frames of an old timer) can't move it, and short
    rounds keep their own number instead of shifting every later round.
    """
    labelled = sorted((ts, n) for ts, _, n in observations if n is not None)
    if len(labelled) < _MIN_LABELLED_FRAMES:
        return []
    seg = _map_segment(labelled, target_start_s=target_start_s)
    lo, hi = seg[0][0], seg[-1][0]
    in_seg = {ts for ts, _ in seg}
    candidates: dict = {}
    last_seen: dict = {}
    for ts, raw, n in observations:
        if n is None or ts not in in_seg:
            continue
        last_seen[n] = max(last_seen.get(n, ts), ts)
        rem = parse_timer_text(raw or "")
        if rem is None or rem <= _MIN_LIVE_TIMER_S:
            continue
        candidates.setdefault(n, []).append(ts - (round_duration_s - rem))
    # Accept rounds best-supported first, skipping any whose start contradicts the order of rounds
    # already accepted: a one-frame misread label loses to rounds backed by many readings.
    accepted: dict = {}
    for n in sorted(candidates, key=lambda k: -len(candidates[k])):
        start = round(max(0.0, statistics.median(candidates[n])), 2)
        if not (lo - round_duration_s <= start <= hi):
            continue
        if all((m < n) == (s_m < start) for m, s_m in accepted.items()):
            accepted[n] = start
    # Fill rounds whose label was never readable (often short rounds) from the timer-only
    # clusters, but only when a gap holds exactly as many clusters as it is missing rounds.
    if accepted:
        timer_obs = [(ts, raw) for ts, raw, _ in observations if ts >= lo - round_duration_s and ts <= hi and raw]
        clusters = [rt["vod_start_s"] for rt in infer_round_starts_from_timers(timer_obs, round_duration_s)]
        known = sorted(accepted.items())
        for (n_a, s_a), (n_b, s_b) in zip(known, known[1:]):
            missing = n_b - n_a - 1
            if missing <= 0:
                continue
            inside = [c for c in clusters if s_a + _MIN_ROUND_GAP_S <= c <= s_b - _MIN_ROUND_GAP_S]
            if len(inside) == missing:
                for k, c in enumerate(inside, start=1):
                    accepted[n_a + k] = c

    out: List[RoundTimestamp] = []
    ordered = sorted(accepted.items())
    for i, (n, start) in enumerate(ordered):
        end = last_seen.get(n, start) + 5.0
        if i + 1 < len(ordered):
            end = min(end, ordered[i + 1][1])  # a stray late label can't overlap later rounds
        out.append(
            RoundTimestamp(
                round_n=n,
                vod_start_s=start,
                vod_buy_end_s=start,
                vod_end_s=round(max(end, start), 2),
            )
        )
    return out


def load_trocr_model():
    """Load microsoft/trocr-small-printed model and processor."""
    from transformers import TrOCRProcessor, VisionEncoderDecoderModel

    model = VisionEncoderDecoderModel.from_pretrained("microsoft/trocr-small-printed")
    processor = TrOCRProcessor.from_pretrained("microsoft/trocr-small-printed")
    model.eval()
    return model, processor


# Within the top-center HUD strip (team tags, scores, "ROUND n", timer), the round timer sits in
# the middle ~24% of the width and the middle rows. TrOCR misreads the whole strip once it is
# squashed to 384x384 ('***', ':'), but reads the isolated timer correctly (e.g. '1:02').
_TIMER_SUBCROP = (0.38, 0.62, 0.20, 0.70)  # x0, x1, y0, y1 as fractions of the HUD crop


def timer_subcrop(crop_rgb: np.ndarray) -> np.ndarray:
    """Isolate the round timer digits from a top-center HUD crop (falls back to the full crop)."""
    h, w = crop_rgb.shape[:2]
    x0, x1, y0, y1 = _TIMER_SUBCROP
    sub = crop_rgb[int(h * y0) : int(h * y1), int(w * x0) : int(w * x1)]
    return sub if sub.shape[0] >= 4 and sub.shape[1] >= 8 else crop_rgb


def ocr_hud_timer(crop_rgb: np.ndarray, model=None, processor=None) -> Optional[str]:
    """Run TrOCR on the round timer inside a top-center HUD RGB numpy array."""
    if crop_rgb is None or crop_rgb.size == 0:
        return None
    return _run_trocr(timer_subcrop(crop_rgb), model, processor)


# "ROUND N" label above the timer. TrOCR misreads it in predictable ways ("GROUND 18",
# "PEROUND SIDE", "CHANGE ROUND 1 DATE"), so two framings are tried with a tolerant pattern.
_ROUND_LABEL_CROPS = ((0.40, 0.60, 0.02, 0.26), (0.33, 0.67, 0.0, 0.32))
_ROUND_LABEL_RE = re.compile(r"[O0Q]U[NM][DO0]\s*(\d{1,2})(?!\d)", re.IGNORECASE)


def parse_round_label(raw: object) -> Optional[int]:
    """Parse the HUD round number from OCR text like 'ROUND 10' / 'GROUND 18' (1..40)."""
    if not isinstance(raw, str):
        return None
    m = _ROUND_LABEL_RE.search(raw)
    if not m:
        return None
    n = int(m.group(1))
    return n if 1 <= n <= 40 else None


def ocr_hud_round(crop_rgb: np.ndarray, model=None, processor=None) -> Optional[int]:
    """Read the 'ROUND N' label from a top-center HUD crop; None when unreadable."""
    if crop_rgb is None or crop_rgb.size == 0:
        return None
    h, w = crop_rgb.shape[:2]
    for x0, x1, y0, y1 in _ROUND_LABEL_CROPS:
        sub = crop_rgb[int(h * y0) : int(h * y1), int(w * x0) : int(w * x1)]
        if sub.shape[0] < 4 or sub.shape[1] < 8:
            continue
        n = parse_round_label(_run_trocr(sub, model, processor))
        if n is not None:
            return n
    return None


def _run_trocr(crop_rgb: np.ndarray, model=None, processor=None) -> Optional[str]:
    """TrOCR on an RGB numpy crop with pure-tensor preprocessing (no PIL in the hot path)."""
    if model is None or processor is None:
        model, processor = load_trocr_model()

    tensor = (
        torch.from_numpy(np.ascontiguousarray(crop_rgb))
        .permute(2, 0, 1)
        .unsqueeze(0)
        .to(dtype=torch.float32)
    )
    pixel_values = F.interpolate(tensor, size=(384, 384), mode="bilinear", align_corners=False)
    pixel_values = (pixel_values / 255.0 - 0.5) / 0.5

    try:
        device = next(model.parameters()).device
        pixel_values = pixel_values.to(device)
    except (AttributeError, StopIteration):
        pass

    with torch.no_grad():
        generated_ids = model.generate(pixel_values, max_new_tokens=16)
    decoded = processor.batch_decode(generated_ids, skip_special_tokens=True)
    if not decoded:
        return None
    first = decoded[0]
    if not isinstance(first, str):
        return None
    text = first.strip()
    return text or None


def analyze_youtube_vod_rounds(
    series_id: str,
    map_name: str,
    youtube_url: str,
    expected_rounds: int = 24,
    start_s: Optional[float] = None,
    end_s: Optional[float] = None,
) -> VodAnalysis:
    """Extract top-center HUD crops from a YouTube VOD, detect round bounds, and cache."""
    effective_start = float(start_s) if start_s is not None else parse_youtube_time_s(youtube_url)
    extract_kwargs: dict = {"sample_fps": 0.2, "crop_region": "top_center"}
    if effective_start > 0.0:
        extract_kwargs["start_s"] = effective_start
    if end_s is not None:
        extract_kwargs["end_s"] = float(end_s)
    frames = extract_frames_from_youtube(youtube_url, **extract_kwargs)
    trocr_model, trocr_processor = load_trocr_model()

    observations: List[Tuple[float, str]] = []
    labelled: List[Tuple[float, Optional[str], Optional[int]]] = []
    for ts, crop in frames:
        text = ocr_hud_timer(crop, model=trocr_model, processor=trocr_processor)
        label = ocr_hud_round(crop, model=trocr_model, processor=trocr_processor)
        labelled.append((ts, text, label))
        if text:
            observations.append((ts, text))

    timer_hits = [(ts, txt) for ts, txt in observations if parse_timer_text(txt) is not None]
    by_label = infer_round_starts_from_labels(
        labelled,
        target_start_s=effective_start if effective_start > 0.0 else None,
    )
    if by_label:
        round_timestamps = by_label
    elif len(timer_hits) >= 2:
        round_timestamps = infer_round_starts_from_timers(timer_hits)[:expected_rounds]
    else:
        clip_model, clip_processor = load_clip_model()
        phase_seq = [(ts, score_hud_phase(crop, clip_model, clip_processor)) for ts, crop in frames]
        round_timestamps = detect_round_boundaries(phase_seq, expected_rounds=expected_rounds)

    r1_start_s = float(round_timestamps[0]["vod_start_s"]) if round_timestamps else effective_start
    analysis: VodAnalysis = {
        "youtube_url": youtube_url,
        "r1_start_s": r1_start_s,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": [dict(rt) for rt in round_timestamps],
    }
    save_vod_analysis(series_id, map_name, analysis)
    return analysis
