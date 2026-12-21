"""Real VCT data straight from vlr.gg: events, matches, match pages and event stats.

Everything the coach shows comes from these pages (no bundled or generated match data):

- ``/vct-{year}``                      the VCT hub: every event of the season with its status.
- ``/event/matches/{id}/?series_id=all``  an event's matches (teams, series score, date, bracket round).
- ``/{match_id}``                      a match: teams, maps, per-map scoreboards, VOD links.
- ``/event/stats/{id}``                event player stats (ACS, K:D, KAST, ADR, HS%, FK/FD ...).
- ``/event/agents/{id}``               event map counts, attack/defence win rates and agent pick rates.

Which events count is decided from the hub's own titles: the regional leagues (2023 "League";
2024+ "Kickoff", "Stage 1", "Stage 2") and Riot's internationals (LOCK//IN, Masters, Champions).
Qualifiers, LCQs, Ascension, Challengers and Game Changers are left out. Seasons run from 2023 (the
first partnered season, opened by LOCK//IN) up to the current year.

Pages are cached on disk under ``.vlr-cache/pages``: finished matches/events forever, live listings
briefly. Requests are spaced out so a cold catalog build stays polite to vlr.gg.
"""

from __future__ import annotations

import asyncio
import hashlib
import html as html_lib
import json
import logging
import re
import time
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from src.vlr.logs_scraper import parse_overview_stats

log = logging.getLogger(__name__)

VLR_BASE = "https://www.vlr.gg"
FIRST_SEASON = 2023
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}
MIN_INTERVAL_S = 0.6
FOREVER = None
LIVE_TTL_S = 30 * 60
HUB_TTL_S = 12 * 3600

_REGIONS = ("Americas", "EMEA", "Pacific", "China")
_INCLUDE = re.compile(r"lock//in|\bleague\b|kickoff|stage\s*[12]\b|masters|valorant champions|champions\s+\d{4}\s*$", re.I)
_EXCLUDE = re.compile(r"qualifier|last chance|ascension|challengers|game changers|showmatch", re.I)


def pages_root() -> Path:
    return Path(".vlr-cache") / "pages"


# ---------------------------------------------------------------------------------------------
# Fetching
# ---------------------------------------------------------------------------------------------

_lock = asyncio.Lock()
_last_request = 0.0


class VlrSiteError(Exception):
    """vlr.gg could not be reached and nothing usable is cached."""


def _cache_file(url: str) -> Path:
    return pages_root() / f"{hashlib.sha1(url.encode()).hexdigest()}.html"


async def fetch_page(url: str, ttl_s: Optional[float] = FOREVER, client: Optional[httpx.AsyncClient] = None) -> str:
    """GET a vlr.gg page through the disk cache. ``ttl_s=None`` keeps it forever."""
    global _last_request
    path = _cache_file(url)
    if path.is_file() and (ttl_s is None or time.time() - path.stat().st_mtime < ttl_s):
        return path.read_text(encoding="utf-8")
    async with _lock:
        wait = MIN_INTERVAL_S - (time.monotonic() - _last_request)
        if wait > 0:
            await asyncio.sleep(wait)
        try:
            if client is not None:
                resp = await client.get(url, headers=HEADERS)
            else:
                async with httpx.AsyncClient(timeout=25.0, follow_redirects=True) as own:
                    resp = await own.get(url, headers=HEADERS)
            resp.raise_for_status()
        except httpx.HTTPError as exc:
            if path.is_file():  # stale is better than nothing
                log.info("vlr.gg fetch failed for %s, using stale cache: %s", url, exc)
                return path.read_text(encoding="utf-8")
            raise VlrSiteError(f"{url}: {exc}") from exc
        finally:
            _last_request = time.monotonic()
    path.parent.mkdir(parents=True, exist_ok=True)
    text = resp.content.decode("utf-8", errors="replace")
    path.write_text(text, encoding="utf-8")
    return text


# ---------------------------------------------------------------------------------------------
# Parsing helpers
# ---------------------------------------------------------------------------------------------


def _text(fragment: str) -> str:
    return re.sub(r"\s+", " ", html_lib.unescape(re.sub(r"<[^>]+>", " ", fragment or ""))).strip()


def _blocks(page: str, marker: str) -> List[str]:
    idx = [m.start() for m in re.finditer(re.escape(marker), page)]
    return [page[a : (idx[i + 1] if i + 1 < len(idx) else len(page))] for i, a in enumerate(idx)]


def classify_event(title: str) -> Optional[Dict[str, str]]:
    """{region, stage} for a VCT league/international title, or None if the event isn't included."""
    if _EXCLUDE.search(title) or not _INCLUDE.search(title):
        return None
    region = next((r for r in _REGIONS if re.search(rf"\b{r}\b", title, re.I)), "International")
    t = title.lower()
    if "lock//in" in t:
        stage = "LOCK//IN"
    elif "kickoff" in t:
        stage = "Kickoff"
    elif re.search(r"stage\s*1\b", t):
        stage = "Stage 1"
    elif re.search(r"stage\s*2\b", t):
        stage = "Stage 2"
    elif re.search(r"\bleague\b", t):
        stage = "League"  # 2023 partnered leagues ("Champions Tour 2023: Americas League")
    elif "masters" in t:
        m = re.search(r"masters\s+([a-zà-ÿ ]+?)(?:\s+\d{4})?$", title, re.I)
        stage = f"Masters {m.group(1).strip().title()}" if m else "Masters"
    elif re.search(r"valorant champions|champions\s+\d{4}\s*$", t):
        stage = "Champions"
    else:
        stage = title
    if region != "International" and stage in ("Masters", "Champions"):
        return None
    return {"region": region, "stage": stage}


def _normalize_logo_url(src: Optional[str]) -> Optional[str]:
    """Normalize a VLR event logo src attribute to an absolute URL."""
    cleaned = html_lib.unescape((src or "").strip())
    if not cleaned:
        return None
    if cleaned.startswith("//"):
        return f"https:{cleaned}"
    if cleaned.startswith("/"):
        return f"{VLR_BASE}{cleaned}"
    if cleaned.startswith(("https://", "http://")):
        return cleaned
    return None


def parse_vct_hub(page: str, year: int) -> List[Dict[str, Any]]:
    """Included events on a /vct-{year} hub page."""
    out: List[Dict[str, Any]] = []
    seen = set()
    for block in _blocks(page, 'class="wf-card mod-flex event-item"'):
        href = re.search(r'href="/event/(\d+)/([^"]+)"', block[:400])
        title = re.search(r'class="event-item-title">(.*?)</div>', block, re.S)
        if not href or not title or href.group(1) in seen:
            continue
        name = _text(title.group(1))
        kind = classify_event(name)
        if not kind:
            continue
        status = re.search(r"event-item-desc-item-status mod-(\w+)", block)
        dates = re.search(r'class="event-item-desc-item mod-dates">\s*(.*?)<div', block, re.S)
        thumb_div = re.search(r'class="event-item-thumb"[^>]*>(.*?)</div>', block, re.S)
        thumb_img = re.search(r'<img[^>]+src=["\']([^"\']*)["\']', thumb_div.group(1), re.S) if thumb_div else None
        logo_url = _normalize_logo_url(thumb_img.group(1)) if thumb_img else None
        seen.add(href.group(1))
        out.append(
            {
                "event_id": href.group(1),
                "slug": href.group(2),
                "name": name,
                "year": year,
                "region": kind["region"],
                "stage": kind["stage"],
                "status": status.group(1) if status else "unknown",
                "dates": _text(dates.group(1)) if dates else "",
                "logo_url": logo_url,
            }
        )
    return out


def _parse_day(label: str) -> Optional[str]:
    label = re.sub(r"\s+", " ", label).strip()
    for fmt in ("%a, %B %d, %Y", "%A, %B %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(label, fmt).date().isoformat()
        except ValueError:
            continue
    m = re.search(r"([A-Z][a-z]+ \d{1,2}, \d{4})", label)
    if m:
        try:
            return datetime.strptime(m.group(1), "%B %d, %Y").date().isoformat()
        except ValueError:
            return None
    return None


def parse_event_matches(page: str) -> List[Dict[str, Any]]:
    """Matches on /event/matches/{id}: id, teams, series score, winner, status, date, bracket round."""
    out: List[Dict[str, Any]] = []
    day: Optional[str] = None
    pos = 0
    tokens = list(re.finditer(r'<div class="wf-label mod-large">(.*?)</div>|<a href="/(\d+)/[^"]*" class="wf-module-item match-item', page, re.S))
    for i, tok in enumerate(tokens):
        if tok.group(1) is not None:
            day = _parse_day(_text(tok.group(1))) or day
            continue
        end = tokens[i + 1].start() if i + 1 < len(tokens) else len(page)
        block = page[tok.start() : end]
        teams = [_text(n) for n in re.findall(r'class="match-item-vs-team-name">.*?<div class="text-of">(.*?)</div>', block, re.S)]
        scores = [_text(s) for s in re.findall(r'class="match-item-vs-team-score[^"]*">(.*?)</div>', block, re.S)]
        winners = [
            "mod-winner" in w for w in re.findall(r'<div class="match-item-vs-team(?:\s[^"]*)?"', block)
        ]
        status = re.search(r'class="ml-status">([^<]*)<', block)
        series = re.search(r'class="match-item-event-series text-of">(.*?)</div>', block, re.S)
        phase = re.search(r'class="match-item-event text-of">.*?</div>\s*(.*?)</div>', block, re.S)
        if len(teams) < 2:
            continue
        s1 = int(scores[0]) if len(scores) > 0 and scores[0].isdigit() else None
        s2 = int(scores[1]) if len(scores) > 1 and scores[1].isdigit() else None
        winner = None
        if len(winners) >= 2 and any(winners[:2]):
            winner = teams[0] if winners[0] else teams[1]
        out.append(
            {
                "match_id": tok.group(2),
                "date": day,
                "team1": teams[0],
                "team2": teams[1],
                "team1_score": s1,
                "team2_score": s2,
                "winner": winner,
                "status": (status.group(1).strip().lower() if status else "unknown"),
                "round": _text(series.group(1)) if series else "",
                "phase": _text(phase.group(1)) if phase else "",
            }
        )
        pos = end
    return out


def parse_match_page(page: str) -> Dict[str, Any]:
    """Header + maps of a match page: teams, series score, event, date, maps with scoreboards."""
    names = [_text(n) for n in re.findall(r'class="wf-title-med[^"]*"\s*>(.*?)</div>', page, re.S)][:2]
    score = re.search(
        r'class="match-header-vs-score".*?<span class="match-header-vs-score-(?:winner|loser)">\s*(\d+)\s*</span>.*?'
        r'<span class="match-header-vs-score-(?:winner|loser)">\s*(\d+)\s*</span>',
        page,
        re.S,
    )
    ev = re.search(r'class="match-header-event"[^>]*>(.*?)</a>', page, re.S)
    event_name, series = "", ""
    if ev:
        parts = [p for p in (_text(x) for x in re.split(r"<div[^>]*>", ev.group(1))) if p]
        event_name = parts[0] if parts else ""
        series = parts[1] if len(parts) > 1 else ""
    ev_id = re.search(r'<a[^>]*href="/event/(\d+)/[^"]*"[^>]*class="match-header-event"', page)
    ts = re.search(r'class="moment-tz-convert"[^>]*data-utc-ts="([^"]+)"', page)
    maps = []
    for idx, (map_name, entry) in enumerate(parse_overview_stats(page).items(), start=1):
        maps.append({"index": idx, "map": map_name, **entry})
    return {
        "teams": names,
        "team1_score": int(score.group(1)) if score else None,
        "team2_score": int(score.group(2)) if score else None,
        "event": event_name,
        "event_id": ev_id.group(1) if ev_id else None,
        "series": re.sub(r"\s*:\s*", ": ", series),
        "date": ts.group(1).replace(" ", "T") + "Z" if ts else None,
        "maps": maps,
    }


def _cell(row: str, col: str) -> Optional[str]:
    m = re.search(rf'data-col="{col}"[^>]*>(.*?)</td>', row, re.S)
    return _text(m.group(1)) if m else None


def _num(s: Optional[str]) -> Optional[float]:
    m = re.search(r"-?\d+(?:\.\d+)?", s or "")
    return float(m.group()) if m else None


def parse_event_player_stats(page: str) -> List[Dict[str, Any]]:
    """Player rows of /event/stats/{id}."""
    out = []
    tbody = page.split("<tbody", 1)[1] if "<tbody" in page else ""
    for row in tbody.split("<tr")[1:]:
        name = re.search(r'class="st-pl-name text-of">([^<]+)<', row)
        if not name:
            continue
        team = re.search(r'class="st-pl-country">([^<]*)<', row)
        agents = re.findall(r"/agents/(\w+)\.png", row)
        k, d = _num(_cell(row, "k")), _num(_cell(row, "d"))
        out.append(
            {
                "player": html_lib.unescape(name.group(1)).strip(),
                "team": html_lib.unescape(team.group(1)).strip() if team else "",
                "agents": [a.title() if a != "kayo" else "KAY/O" for a in agents],
                "maps": int(_num(_cell(row, "maps")) or 0),
                "rounds": int(_num(_cell(row, "rnd")) or 0),
                "rating": _num(_cell(row, "rating")),
                "acs": _num(_cell(row, "acs")),
                "kd": _num(_cell(row, "kd")),
                "kast": _num(_cell(row, "kast")),
                "adr": _num(_cell(row, "adr")),
                "hs": _num(_cell(row, "hsp")),
                "k": int(k or 0),
                "d": int(d or 0),
                "a": int(_num(_cell(row, "a")) or 0),
                "fk": int(_num(_cell(row, "fk")) or 0),
                "fd": int(_num(_cell(row, "fd")) or 0),
            }
        )
    return out


def parse_event_agents(page: str) -> Dict[str, Any]:
    """Map counts, side win rates and agent pick rates from /event/agents/{id}."""
    i = page.find("mod-pr-global")
    if i < 0:
        return {"maps": [], "agents": [], "maps_played": 0}
    table = page[i : page.find("</table>", i)]
    rows = table.split("<tr")[1:]
    if not rows:
        return {"maps": [], "agents": [], "maps_played": 0}
    agent_names = re.findall(r"/agents/(\w+)\.png", rows[0])
    maps, agents, total = [], [], 0
    for row in rows[1:]:
        cells = [_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S)]
        if len(cells) < 4:
            continue
        label = re.sub(r"^[A-Z]\s+", "", cells[0]).strip()
        played = int(_num(cells[1]) or 0)
        picks = [_num(c) for c in cells[4 : 4 + len(agent_names)]]
        if not label:  # the "all maps" row
            total = played
            agents = [
                {"agent": a.title() if a != "kayo" else "KAY/O", "pick_rate": p}
                for a, p in zip(agent_names, picks)
                if p is not None
            ]
            continue
        maps.append({"map_name": label, "played": played, "atk_win": _num(cells[2]), "def_win": _num(cells[3])})
    return {"maps": maps, "agents": agents, "maps_played": total}


# ---------------------------------------------------------------------------------------------
# High-level accessors
# ---------------------------------------------------------------------------------------------


def seasons(today: Optional[date] = None) -> List[int]:
    return list(range(FIRST_SEASON, (today or datetime.now(timezone.utc).date()).year + 1))


async def get_vct_events() -> List[Dict[str, Any]]:
    events: List[Dict[str, Any]] = []
    for year in reversed(seasons()):  # newest season first (each hub lists newest events first)
        try:
            page = await fetch_page(f"{VLR_BASE}/vct-{year}", ttl_s=HUB_TTL_S if year >= seasons()[-1] - 1 else FOREVER)
        except VlrSiteError as exc:
            log.info("VCT %s hub unavailable: %s", year, exc)
            continue
        events.extend(parse_vct_hub(page, year))
    return events


async def get_event_matches(event: Dict[str, Any]) -> List[Dict[str, Any]]:
    ttl = FOREVER if event.get("status") == "completed" else LIVE_TTL_S
    page = await fetch_page(f"{VLR_BASE}/event/matches/{event['event_id']}/?series_id=all&group=all", ttl_s=ttl)
    rows = parse_event_matches(page)
    for r in rows:
        r.update(
            {
                "event_id": event["event_id"],
                "event": event["name"],
                "year": event["year"],
                "region": event["region"],
                "stage": event["stage"],
            }
        )
    return rows


_catalog_cache: Dict[str, Any] = {"at": 0.0, "rows": None}


async def get_catalog(max_age_s: float = LIVE_TTL_S) -> List[Dict[str, Any]]:
    """Every completed VCT league/international match since LOCK//IN 2023, newest first."""
    if _catalog_cache["rows"] is not None and time.time() - _catalog_cache["at"] < max_age_s:
        return _catalog_cache["rows"]
    rows: List[Dict[str, Any]] = []
    for ev in await get_vct_events():
        if ev.get("status") == "upcoming":
            continue
        try:
            rows.extend(m for m in await get_event_matches(ev) if m["status"] == "completed")
        except VlrSiteError as exc:
            log.info("matches unavailable for event %s: %s", ev["event_id"], exc)
    rows.sort(key=lambda r: (r.get("date") or "", int(r["match_id"])), reverse=True)
    _catalog_cache.update(at=time.time(), rows=rows)
    return rows


async def get_match(match_id: str) -> Dict[str, Any]:
    page = await fetch_page(f"{VLR_BASE}/{match_id}")
    parsed = parse_match_page(page)
    parsed["match_id"] = str(match_id)
    return parsed


async def get_event_stats(event_id: str, completed: bool = True) -> Dict[str, Any]:
    ttl = FOREVER if completed else LIVE_TTL_S
    players = parse_event_player_stats(await fetch_page(f"{VLR_BASE}/event/stats/{event_id}", ttl_s=ttl))
    agents = parse_event_agents(await fetch_page(f"{VLR_BASE}/event/agents/{event_id}", ttl_s=ttl))
    return {"players": players, **agents}


def to_json(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False)


_ICON_PATH = re.compile(r"^/img/vlr/game/(?:weapons/trim|weapons|abilities|causes)/[a-z0-9_\-]+\.(?:png|webp)$")


def icons_root() -> Path:
    return Path(".vlr-cache") / "img"


async def get_icon(path: str) -> Optional[bytes]:
    """A vlr.gg kill-feed icon (weapon / ability / cause), cached on disk; None for any other path."""
    if not _ICON_PATH.match(path or ""):
        return None
    local = icons_root() / path.lstrip("/").replace("/", "_")
    if local.is_file():
        return local.read_bytes()
    try:
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            resp = await client.get(VLR_BASE + path, headers={"User-Agent": HEADERS["User-Agent"]})
        resp.raise_for_status()
    except httpx.HTTPError as exc:
        log.info("vlr.gg icon unavailable %s: %s", path, exc)
        return None
    local.parent.mkdir(parents=True, exist_ok=True)
    local.write_bytes(resp.content)
    return resp.content
