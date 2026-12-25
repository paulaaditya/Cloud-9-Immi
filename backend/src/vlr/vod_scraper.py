"""Scrape and cache per-game YouTube VOD links from VLR.gg match pages."""

from html.parser import HTMLParser
import json
import logging
from pathlib import Path
import re
from typing import List, Optional, TypedDict


from src.vod.preprocessor import cache_dir

log = logging.getLogger(__name__)

_YOUTUBE_RE = re.compile(
    r"^https?://(?:www\.|m\.)?(?:youtube\.com/watch\?[^\s\"']+|youtu\.be/[^\s\"']+)",
    re.IGNORECASE,
)

_KNOWN_MAPS = (
    "abyss",
    "ascent",
    "bind",
    "breeze",
    "corrode",
    "fracture",
    "haven",
    "icebox",
    "lotus",
    "pearl",
    "split",
    "summit",
    "sunset",
)


def parse_youtube_time_s(url: str) -> float:
    """Parse ?t=, &t=, #t=, or &start= seconds from a YouTube URL (0.0 if absent)."""
    if not url:
        return 0.0
    m = re.search(r"[?&#](?:t|start)=([0-9hmsHMS]+)", url)
    if not m:
        return 0.0
    raw = m.group(1).strip()
    if raw.isdigit():
        return float(int(raw))
    hms = re.fullmatch(r"(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?", raw, re.IGNORECASE)
    if not hms:
        return 0.0
    h = int(hms.group(1) or 0)
    mins = int(hms.group(2) or 0)
    secs = int(hms.group(3) or 0)
    return float(h * 3600 + mins * 60 + secs)

class VlrVodLink(TypedDict):
    """One YouTube VOD link extracted from a VLR.gg match page."""

    game_index: int
    map_name: Optional[str]
    url: str
    label: str


class _VlrMatchHtmlParser(HTMLParser):
    """Collect map names from games nav, .sm-vod blocks, and YouTube anchor tags."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.nav_maps: List[str] = []
        self.anchors: List[tuple[str, str, Optional[str], float]] = []

        self._nav_tag: Optional[str] = None
        self._nav_depth = 0
        self._nav_text: List[str] = []

        self._sm_vod_depth = 0
        self._sm_vod_text: List[str] = []
        self._sm_vod_start = 0.0

        self._in_anchor = False
        self._anchor_href = ""
        self._anchor_text: List[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        attr_map = dict(attrs)
        classes = set((attr_map.get("class") or "").split())

        if self._nav_depth == 0 and "vm-stats-gamesnav-item" in classes and "mod-all" not in classes:
            self._nav_tag = tag
            self._nav_depth = 1
            self._nav_text = []
        elif self._nav_depth > 0 and tag == self._nav_tag:
            self._nav_depth += 1

        if self._sm_vod_depth == 0 and tag == "div" and "sm-vod" in classes:
            self._sm_vod_depth = 1
            self._sm_vod_text = []
            self._sm_vod_start = 0.0
        elif self._sm_vod_depth > 0:
            if tag == "div":
                self._sm_vod_depth += 1
            raw_start = (attr_map.get("data-embed-start") or "").strip()
            if raw_start.isdigit():
                self._sm_vod_start = float(int(raw_start))

        if tag == "a":
            href = (attr_map.get("href") or "").strip()
            if _YOUTUBE_RE.match(href):
                self._in_anchor = True
                self._anchor_href = href
                self._anchor_text = []

    def handle_endtag(self, tag: str) -> None:
        if self._nav_depth > 0 and tag == self._nav_tag:
            self._nav_depth -= 1
            if self._nav_depth == 0:
                text = " ".join("".join(self._nav_text).split())
                map_name = _extract_map_name(text)
                if map_name:
                    self.nav_maps.append(map_name)
                self._nav_tag = None

        if tag == "a" and self._in_anchor:
            anchor_label = " ".join("".join(self._anchor_text).split())
            ctx_text = " ".join("".join(self._sm_vod_text).split()) if self._sm_vod_depth > 0 else ""
            ctx_map = _extract_map_name(ctx_text)
            ctx_start = self._sm_vod_start if self._sm_vod_depth > 0 else 0.0
            label = anchor_label or (f"{ctx_map.title()} VOD" if ctx_map else "YouTube VOD")
            self.anchors.append((self._anchor_href, label, ctx_map, ctx_start))
            self._in_anchor = False
            self._anchor_href = ""
            self._anchor_text = []

        if self._sm_vod_depth > 0 and tag == "div":
            self._sm_vod_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._nav_depth > 0:
            self._nav_text.append(data)
        if self._sm_vod_depth > 0 and not self._in_anchor:
            self._sm_vod_text.append(data)
        if self._in_anchor:
            self._anchor_text.append(data)


def _extract_map_name(text: str) -> Optional[str]:
    lowered = text.lower()
    for name in _KNOWN_MAPS:
        if re.search(rf"\b{name}\b", lowered):
            return name
    return None


def _canonical_youtube_key(url: str) -> str:
    """Return a deduplication key preserving start timestamp so multi-map VODs stay distinct."""
    match_v = re.search(r"[?&]v=([A-Za-z0-9_-]+)", url)
    vid = match_v.group(1) if match_v else None
    if not vid:
        match_short = re.search(r"youtu\.be/([A-Za-z0-9_-]+)", url)
        vid = match_short.group(1) if match_short else url
    t_s = int(round(parse_youtube_time_s(url)))
    return f"{vid}@{t_s}"


def parse_vlr_match_vods(html: str) -> List[VlrVodLink]:
    """Parse YouTube VOD links and associated map names from VLR.gg match HTML."""
    if not html:
        return []

    parser = _VlrMatchHtmlParser()
    parser.feed(html)
    parser.close()

    results: List[VlrVodLink] = []
    seen_keys: set[str] = set()

    for href, label, ctx_map, ctx_start in parser.anchors:
        eff_url = href
        if parse_youtube_time_s(eff_url) == 0.0 and ctx_start > 0.0:
            sep = "&" if "?" in eff_url else "?"
            eff_url = f"{eff_url}{sep}t={int(round(ctx_start))}"

        key = _canonical_youtube_key(eff_url)
        if key in seen_keys:
            continue
        seen_keys.add(key)

        idx = len(results) + 1
        map_name = _extract_map_name(label) or ctx_map
        if map_name is None and idx - 1 < len(parser.nav_maps):
            map_name = parser.nav_maps[idx - 1]

        results.append(
            VlrVodLink(
                game_index=idx,
                map_name=map_name,
                url=eff_url,
                label=label,
            )
        )

    return results


def vlr_vods_cache_path(match_id: str) -> Path:
    """Return the disk cache path for a VLR match's scraped VOD links."""
    safe_id = re.sub(r"[^A-Za-z0-9_-]", "_", str(match_id).strip())
    return cache_dir() / "vlr_vods_v2" / f"{safe_id}.json"


def _load_cached_vods(path: Path) -> Optional[List[VlrVodLink]]:
    if not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return None
        return [
            VlrVodLink(
                game_index=int(item["game_index"]),
                map_name=item.get("map_name"),
                url=str(item["url"]),
                label=str(item.get("label") or "YouTube VOD"),
            )
            for item in raw
        ]
    except Exception as exc:
        log.warning("Corrupt VLR VOD cache at %s: %s", path, exc)
        return None


async def fetch_vlr_match_vods(match_id: str) -> List[VlrVodLink]:
    """Fetch and cache YouTube VOD links from https://www.vlr.gg/{match_id}.

    Returns [] on HTTP errors, timeouts, or non-numeric/missing pages.
    """
    cache_path = vlr_vods_cache_path(match_id)
    cached = _load_cached_vods(cache_path)
    if cached is not None:
        return cached

    from src.vlr.site import VLR_BASE, VlrSiteError, fetch_page

    mid = str(match_id).strip()
    if not mid.isdigit():
        return []
    try:
        page = await fetch_page(f"{VLR_BASE}/{mid}")
    except VlrSiteError as exc:
        log.info("VLR VOD scrape skipped for %s: %s", match_id, exc)
        return []

    vods = parse_vlr_match_vods(page)
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(vods, indent=2), encoding="utf-8")
    return vods
