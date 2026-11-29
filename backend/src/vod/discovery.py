"""Live YouTube VOD discovery and disk caching via yt-dlp."""

import json
import logging
from pathlib import Path
import re
from typing import Any, Dict, Optional

import yt_dlp

from src.vod.catalog import VodEntry, normalize_team_text, text_matches_team
from src.vod.preprocessor import cache_dir

log = logging.getLogger(__name__)

_MIN_VOD_DURATION_S = 900.0
_MAX_VOD_DURATION_S = 10800.0


def yt_vod_cache_path(series_id: str, map_name: str) -> Path:
    """Return the disk cache path for a discovered YouTube VOD."""
    safe_series = re.sub(r"[^A-Za-z0-9_-]", "_", str(series_id).strip())
    safe_map = re.sub(r"[^A-Za-z0-9_-]", "_", (map_name or "").strip().lower())
    return cache_dir() / "yt_vods" / f"{safe_series}_{safe_map}.json"


def _load_cached_yt_vod(path: Path) -> Optional[VodEntry]:
    if not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or not raw.get("url"):
            return None
        return VodEntry(
            url=str(raw["url"]),
            title=str(raw.get("title") or ""),
            channel=str(raw.get("channel") or ""),
            r1_start_s=float(raw.get("r1_start_s", 0.0)),
        )
    except Exception as exc:
        log.warning("Corrupt YouTube VOD cache at %s: %s", path, exc)
        return None


def _save_cached_yt_vod(path: Path, entry: VodEntry) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "url": entry["url"],
        "title": entry["title"],
        "channel": entry["channel"],
        "r1_start_s": float(entry.get("r1_start_s", 0.0)),
    }
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def _resolve_entry_url(raw_entry: Dict[str, Any]) -> str:
    url = str(raw_entry.get("webpage_url") or raw_entry.get("url") or "").strip()
    if url.startswith("http://") or url.startswith("https://"):
        return url
    vid_id = str(raw_entry.get("id") or url).strip()
    if vid_id:
        return f"https://www.youtube.com/watch?v={vid_id}"
    return ""


def _score_candidate(
    raw_entry: Dict[str, Any],
    team1: str,
    team2: str,
    map_name: str,
    event_name: str,
) -> Optional[float]:
    url = _resolve_entry_url(raw_entry)
    if not url:
        return None

    duration = raw_entry.get("duration")
    if duration is not None:
        try:
            dur_s = float(duration)
        except (TypeError, ValueError):
            return None
        if dur_s < _MIN_VOD_DURATION_S or dur_s > _MAX_VOD_DURATION_S:
            return None

    title = str(raw_entry.get("title") or "")
    channel = str(raw_entry.get("channel") or raw_entry.get("uploader") or "")
    norm_title = normalize_team_text(title)
    norm_channel = normalize_team_text(channel)
    norm_map = normalize_team_text(map_name)

    t1_hit = text_matches_team(title, team1)
    t2_hit = text_matches_team(title, team2)
    if not (t1_hit or t2_hit):
        return None

    score = 0.0
    if t1_hit:
        score += 4.0
    if t2_hit:
        score += 4.0
    if t1_hit and t2_hit:
        score += 3.0
    if norm_map and re.search(rf"(?<!\w){re.escape(norm_map)}(?!\w)", norm_title):
        score += 4.0
    if "vct" in norm_channel or "valorant champions tour" in norm_channel:
        score += 3.0
    elif "vct" in norm_title or "valorant champions tour" in norm_title:
        score += 1.5
    if event_name and normalize_team_text(event_name) in norm_title:
        score += 1.0
    if "highlight" in norm_title or "shorts" in norm_title:
        score -= 3.0
    return score


def discover_youtube_vod(
    series_id: str,
    team1: str,
    team2: str,
    map_name: str,
    event_name: str = "",
) -> Optional[VodEntry]:
    """Discover and cache a full-match YouTube VOD for a series and map."""
    cache_path = yt_vod_cache_path(series_id, map_name)
    cached = _load_cached_yt_vod(cache_path)
    if cached is not None:
        return cached

    query = f"ytsearch4:{team1} vs {team2} {map_name} VCT VOD"
    ydl_opts = {"quiet": True, "no_warnings": True, "extract_flat": True}
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(query, download=False)
    except Exception as exc:
        log.info("YouTube VOD discovery failed for %s/%s: %s", series_id, map_name, exc)
        return None

    entries = (info or {}).get("entries") or []
    best_score = -1.0
    best_raw: Optional[Dict[str, Any]] = None
    for raw in entries:
        if not isinstance(raw, dict):
            continue
        score = _score_candidate(raw, team1, team2, map_name, event_name)
        if score is not None and score > best_score:
            best_score = score
            best_raw = raw

    if best_raw is None or best_score <= 0.0:
        return None

    entry = VodEntry(
        url=_resolve_entry_url(best_raw),
        title=str(best_raw.get("title") or f"{team1} vs {team2} - {map_name.title()}"),
        channel=str(best_raw.get("channel") or best_raw.get("uploader") or ""),
        r1_start_s=0.0,
    )
    _save_cached_yt_vod(cache_path, entry)
    return entry
