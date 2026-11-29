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
    "sunset",
)

class VlrVodLink(TypedDict):
    """One YouTube VOD link extracted from a VLR.gg match page."""

    game_index: int
    map_name: Optional[str]
    url: str
    label: str


class _VlrMatchHtmlParser(HTMLParser):
    """Collect map names from games nav and YouTube anchor tags."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.nav_maps: List[str] = []
        self.anchors: List[tuple[str, str]] = []

        self._nav_depth = 0
        self._nav_text: List[str] = []
        self._in_anchor = False
        self._anchor_href = ""
        self._anchor_text: List[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        attr_map = dict(attrs)
        classes = set((attr_map.get("class") or "").split())

        if tag == "div" and "vm-stats-gamesnav-item" in classes:
            self._nav_depth = 1
            self._nav_text = []
        elif self._nav_depth > 0 and tag == "div":
            self._nav_depth += 1

        if tag == "a":
            href = (attr_map.get("href") or "").strip()
            if _YOUTUBE_RE.match(href):
                self._in_anchor = True
                self._anchor_href = href
                self._anchor_text = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "div" and self._nav_depth > 0:
            self._nav_depth -= 1
            if self._nav_depth == 0:
                text = " ".join("".join(self._nav_text).split())
                map_name = _extract_map_name(text)
                if map_name:
                    self.nav_maps.append(map_name)

        if tag == "a" and self._in_anchor:
            label = " ".join("".join(self._anchor_text).split()) or "YouTube VOD"
            self.anchors.append((self._anchor_href, label))
            self._in_anchor = False
            self._anchor_href = ""
            self._anchor_text = []

    def handle_data(self, data: str) -> None:
        if self._nav_depth > 0:
            self._nav_text.append(data)
        if self._in_anchor:
            self._anchor_text.append(data)


def _extract_map_name(text: str) -> Optional[str]:
    lowered = text.lower()
    for name in _KNOWN_MAPS:
        if re.search(rf"\b{name}\b", lowered):
            return name
    return None


def _canonical_youtube_key(url: str) -> str:
    """Return a deduplication key for a YouTube watch or youtu.be URL."""
    match_v = re.search(r"[?&]v=([A-Za-z0-9_-]+)", url)
    if match_v:
        return match_v.group(1)
    match_short = re.search(r"youtu\.be/([A-Za-z0-9_-]+)", url)
    if match_short:
        return match_short.group(1)
    return url


def parse_vlr_match_vods(html: str) -> List[VlrVodLink]:
    """Parse YouTube VOD links and associated map names from VLR.gg match HTML."""
    if not html:
        return []

    parser = _VlrMatchHtmlParser()
    parser.feed(html)
    parser.close()

    results: List[VlrVodLink] = []
    seen_keys: set[str] = set()

    for href, label in parser.anchors:
        key = _canonical_youtube_key(href)
        if key in seen_keys:
            continue
        seen_keys.add(key)

        idx = len(results) + 1
        map_name = _extract_map_name(label)
        if map_name is None and idx - 1 < len(parser.nav_maps):
            map_name = parser.nav_maps[idx - 1]

        results.append(
            VlrVodLink(
                game_index=idx,
                map_name=map_name,
                url=href,
                label=label,
            )
        )

    return results


def vlr_vods_cache_path(match_id: str) -> Path:
    """Return the disk cache path for a VLR match's scraped VOD links."""
    safe_id = re.sub(r"[^A-Za-z0-9_-]", "_", str(match_id).strip())
    return cache_dir() / "vlr_vods" / f"{safe_id}.json"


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
