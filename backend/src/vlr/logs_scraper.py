"""Scrape vlr.gg's "2D Replay" tab (?tab=logs) and turn it into ReplayData.

vlr.gg embeds, for every round of a map, a JSON blob on ``.lg-map[data-map]``::

    {"atk": 1,                                   # team index (1|2) attacking this round
     "players": {"<pid>": [team, "agent", "name"], ...},
     "events": [{"t": "0:43", "type": "kill"|"plant"|"defuse", "by": pid, "team": 1|2,
                 "pos": [x, y],                  # victim / plant / defuse position
                 "from": [x, y],                 # killer position (kills only)
                 "vid": pid, "victim": "name",   # kills only
                 "locs": [[pid, x, y, facing_deg], ...]}],   # every living player at that moment
     "boom": ...}

Coordinates are pixels on vlr.gg's 1024x1024 minimap art, which shares its frame with the radar
images in frontend/public/maps, so the replay uses ``coord_space: "minimap"`` (bounds 0..1024 and
no GRID calibration). The round strip gives winners, win types and score; loadout rows give
credits, armour and the primary weapon. Pages are cached by src.vlr.site.
"""

from __future__ import annotations

import html as html_lib
import json
import logging
import math
import re
from typing import Any, Dict, List, Optional

from src.analytics.map_callouts import annotate_replay_callouts


log = logging.getLogger(__name__)

VLR_BASE = "https://www.vlr.gg"
MINIMAP_SIZE = 1024.0
_KNOWN_MAPS = (
    "abyss", "ascent", "bind", "breeze", "corrode", "fracture", "haven",
    "icebox", "lotus", "pearl", "split", "summit", "sunset",
)
_WIN_TYPE = {"elim": "elimination", "boom": "detonation", "defuse": "defuse", "time": "time"}
_ARMOR = {"heavy": 50, "light": 25, "regen": 25}


# ---------------------------------------------------------------------------------------------
# HTML parsing (regex over vlr.gg's stable class names; no bs4 dependency)
# ---------------------------------------------------------------------------------------------


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", html_lib.unescape(s or "").lower())


def _clock_s(t: str) -> float:
    m = re.match(r"^\s*(\d+):(\d{1,2})\s*$", t or "")
    return float(int(m.group(1)) * 60 + int(m.group(2))) if m else 0.0


def _int_text(s: str) -> Optional[int]:
    digits = re.sub(r"[^\d]", "", s or "")
    return int(digits) if digits else None


def parse_games_nav(page: str) -> List[Dict[str, str]]:
    """[{game_id, map}] in map order, from the per-map tabs (skips "All Maps")."""
    games: List[Dict[str, str]] = []
    for m in re.finditer(r'class="vm-stats-gamesnav-item[^"]*"[^>]*data-game-id="(\d+)"[^>]*>(.*?)</a>', page, re.S):
        text = re.sub(r"<[^>]+>", " ", m.group(2)).lower()
        name = next((k for k in _KNOWN_MAPS if re.search(rf"\b{k}\b", text)), None)
        if name:
            games.append({"game_id": m.group(1), "map": name})
    return games


def _split_blocks(page: str, marker: str) -> List[str]:
    idxs = [m.start() for m in re.finditer(re.escape(marker), page)]
    return [page[a : (idxs[i + 1] if i + 1 < len(idxs) else len(page))] for i, a in enumerate(idxs)]


def parse_round_strip(game_html: str) -> Dict[int, Dict[str, Any]]:
    """round_n -> {winner_idx (1|2|None), winner_side, end_type, title}."""
    out: Dict[int, Dict[str, Any]] = {}
    for block in _split_blocks(game_html, 'class="vlr-rounds-row-col js-lg-round'):
        m = re.search(r'data-round="(\d+)"(?:\s+title="([^"]*)")?', block[:400])
        if not m:
            continue
        rn = int(m.group(1))
        sqs = re.findall(r'class="rnd-sq\s*([^"]*)"', block[:1200])[:2]
        winner_idx = next((i + 1 for i, cls in enumerate(sqs) if "mod-win" in cls), None)
        side = None
        if winner_idx:
            cls = sqs[winner_idx - 1]
            side = "attacker" if re.search(r"\bmod-t\b", cls) else "defender" if "mod-ct" in cls else None
        wt = re.search(r"/round/(\w+)\.(?:webp|png)", block[:1200])
        out[rn] = {
            "winner_idx": winner_idx,
            "winner_side": side,
            "end_type": _WIN_TYPE.get(wt.group(1) if wt else "", "unknown"),
            "title": html_lib.unescape(m.group(2) or ""),
        }
    return out


def _parse_loadouts(round_html: str) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for row in _split_blocks(round_html, 'class="lg-mir-row"'):
        name = re.search(r'class="lg-mir-name">([^<]+)<', row)
        if not name:
            continue
        left = re.search(r'class="lg-mir-left"[^>]*>([^<]*)<', row)
        spent = re.search(r'class="lg-kit-spent"[^>]*>([^<]*)<', row)
        armor = re.search(r"/armor/(\w+)\.png", row)
        gun = re.search(r'class="lg-kit-gun"[^>]*title="([^"]+)"', row)
        out[_norm(name.group(1))] = {
            "money": _int_text(left.group(1)) if left else None,
            "spent": _int_text(spent.group(1)) if spent else None,
            "armor": _ARMOR.get(armor.group(1)) if armor else None,
            "weapon": gun.group(1).strip().lower() if gun else None,
        }
    return out


def _parse_feed(round_html: str) -> Dict[int, Dict[str, str]]:
    """The round's kill feed rows: event index -> {source, icon, kind}.

    Each ``.lg-row`` carries ``data-ev`` (its index in the round's ``data-map`` events) and an
    ``.lg-source`` with the weapon / ability / cause name and vlr.gg's own feed icon, e.g.
    ``<span class="lg-source" title="Ghost"><img src="/img/vlr/game/weapons/trim/ghost.png">``.
    """
    out: Dict[int, Dict[str, str]] = {}
    for m in re.finditer(r'<div class="lg-row[^"]*" data-ev="(\d+)">', round_html):
        row = round_html[m.end() : m.end() + 1500]
        src = re.search(r'<span class="lg-source"([^>]*)>(.*?)</span>', row, re.S)
        if not src:
            continue
        title = re.search(r'title="([^"]*)"', src.group(1))
        icon = re.search(r'<img[^>]*src="([^"]+)"', src.group(2))
        path = icon.group(1) if icon else ""
        kind = next((k for k in ("weapons", "abilities", "causes") if f"/game/{k}/" in path), "")
        out[int(m.group(1))] = {
            "source": html_lib.unescape(title.group(1)).strip() if title else "",
            "icon": path,  # vlr.gg path, served to the app by GET /api/v1/vlr/img (vlr.gg blocks hotlinks)
            "kind": {"weapons": "weapon", "abilities": "ability", "causes": "cause"}.get(kind, ""),
        }
    return out


def parse_logs_page(page: str) -> Dict[str, Any]:
    """Parse one map's 2D Replay page into raw rounds + metadata."""
    active = re.search(r'class="vm-stats-game mod-active"\s+data-game-id="(\d+)"', page)
    game_id = active.group(1) if active else None
    start = active.start() if active else 0
    nxt = page.find('class="vm-stats-game ', start + 10)
    game_html = page[start : nxt if nxt > 0 else len(page)]

    art = re.search(r"/minimap/\w+/(\w+)\.png", game_html)
    strip = parse_round_strip(game_html)
    rounds: List[Dict[str, Any]] = []
    team_names: List[str] = []
    for block in _split_blocks(game_html, '<div class="lg-round '):
        rn = re.search(r'data-round="(\d+)"', block[:200])
        dm = re.search(r"data-map=(?:'([^']*)'|\"([^\"]*)\")", block)
        if not rn or not dm:
            continue
        if not team_names:
            team_names = [html_lib.unescape(n) for n in re.findall(r'class="lg-band-name" title="([^"]+)"', block)[:2]]
        try:
            data = json.loads(html_lib.unescape(dm.group(1) if dm.group(1) is not None else dm.group(2)))
        except ValueError:
            continue
        n = int(rn.group(1))
        rounds.append(
            {"n": n, "data": data, "outcome": strip.get(n, {}), "loadouts": _parse_loadouts(block), "feed": _parse_feed(block)}
        )
    rounds.sort(key=lambda r: r["n"])
    return {
        "game_id": game_id,
        "map": art.group(1) if art else None,
        "teams": team_names,
        "games": parse_games_nav(page),
        "rounds": rounds,
    }


# ---------------------------------------------------------------------------------------------
# ReplayData conversion
# ---------------------------------------------------------------------------------------------


def build_replay_rounds(parsed: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Convert parsed vlr.gg rounds into ReplayRound dicts (minimap pixel coordinates)."""
    out: List[Dict[str, Any]] = []
    for r in parsed["rounds"]:
        data = r["data"]
        atk = int(data.get("atk") or 1)
        sides = {"T1": "attacker" if atk == 1 else "defender", "T2": "attacker" if atk == 2 else "defender"}
        roster = {str(pid): v for pid, v in (data.get("players") or {}).items()}
        players = []
        for pid, (team_idx, agent, name) in roster.items():
            tid = f"T{int(team_idx)}"
            lo = r["loadouts"].get(_norm(name), {})
            players.append(
                {
                    "id": pid,
                    "name": name,
                    "tid": tid,
                    "side": sides[tid],
                    "agent": (agent or "unknown").lower(),
                    "loadout": lo.get("spent"),
                    "money": lo.get("money"),
                    "armor": lo.get("armor"),
                    "weapons": [lo["weapon"]] if lo.get("weapon") else [],
                    "op": lo.get("weapon") == "operator",
                }
            )
        tid_of = {pid: f"T{int(v[0])}" for pid, v in roster.items()}

        kills: List[Dict[str, Any]] = []
        casts: List[Dict[str, Any]] = []
        frames: List[Dict[str, Any]] = []
        aims: List[Dict[str, Any]] = []
        round_events: List[Dict[str, Any]] = []
        plant = None
        defuse = None
        last_t = 0.0
        feed = r.get("feed") or {}
        raw_events = data.get("events") or []
        raw_boom = data.get("boom")
        boom_idx = int(raw_boom) if isinstance(raw_boom, (int, float)) and not isinstance(raw_boom, bool) else None

        for ev_idx, ev in enumerate(raw_events):
            t = _clock_s(str(ev.get("t", "")))
            last_t = max(last_t, t)
            by = str(ev.get("by")) if ev.get("by") is not None else ""
            pos = ev.get("pos") or [None, None]
            snap: Dict[str, List[float]] = {}
            for loc in ev.get("locs") or []:
                pid = str(loc[0])
                snap[pid] = [float(loc[1]), float(loc[2])]
                if len(loc) > 3 and loc[3] is not None:
                    rad = math.radians(float(loc[3]))
                    aims.append({"t": t, "ev": ev_idx, "pid": pid, "dx": math.cos(rad), "dy": math.sin(rad)})
            if snap:
                frames.append({"t": t, "ev": ev_idx, "p": snap})
            etype = ev.get("type")
            feed_item = feed.get(ev_idx) or feed.get(str(ev_idx)) or {}
            if etype == "kill":
                frm = ev.get("from") or [None, None]
                vid = str(ev.get("vid")) if ev.get("vid") is not None else ""
                weapon = feed_item.get("source", "").lower() or None
                weapon_icon = feed_item.get("icon") or None
                weapon_kind = feed_item.get("kind") or None
                kills.append(
                    {
                        "t": t,
                        "ev": ev_idx,
                        "kid": by,
                        "vid": vid,
                        "ktid": tid_of.get(by),
                        "vtid": tid_of.get(vid),
                        "weapon": weapon,
                        "weapon_icon": weapon_icon,
                        "weapon_kind": weapon_kind,
                        "kx": frm[0],
                        "ky": frm[1],
                        "vx": pos[0],
                        "vy": pos[1],
                        "first": not kills,
                    }
                )
                round_events.append(
                    {
                        "idx": ev_idx,
                        "t": t,
                        "type": "kill",
                        "by": by,
                        "vid": vid,
                        "ktid": tid_of.get(by),
                        "vtid": tid_of.get(vid),
                        "weapon": weapon,
                        "weapon_icon": weapon_icon,
                        "weapon_kind": weapon_kind,
                        "kx": frm[0],
                        "ky": frm[1],
                        "vx": pos[0],
                        "vy": pos[1],
                    }
                )
                if weapon_kind == "ability":
                    cx = frm[0] if frm[0] is not None else (pos[0] if len(pos) > 0 else None)
                    cy = frm[1] if frm[1] is not None else (pos[1] if len(pos) > 1 else None)
                    if cx is not None and cy is not None:
                        casts.append(
                            {
                                "t": t,
                                "pid": by,
                                "ability": weapon or "ability",
                                "cat": "ability",
                                "x": float(cx),
                                "y": float(cy),
                            }
                        )
            elif etype == "plant":
                if plant is None:
                    plant = {"t": t, "pid": by, "tid": tid_of.get(by), "x": pos[0], "y": pos[1]}
                round_events.append(
                    {
                        "idx": ev_idx,
                        "t": t,
                        "type": "plant",
                        "by": by,
                        "ktid": tid_of.get(by),
                        "x": pos[0],
                        "y": pos[1],
                    }
                )
            elif etype == "defuse":
                if defuse is None:
                    defuse = {"t": t, "pid": by, "tid": tid_of.get(by), "x": pos[0], "y": pos[1]}
                round_events.append(
                    {
                        "idx": ev_idx,
                        "t": t,
                        "type": "defuse",
                        "by": by,
                        "ktid": tid_of.get(by),
                        "x": pos[0],
                        "y": pos[1],
                    }
                )

        oc = r.get("outcome") or {}
        end_type = oc.get("end_type") or "unknown"
        if end_type == "detonation" and plant:
            duration = max(last_t + 4.0, plant["t"] + 45.0)
        else:
            duration = last_t + 4.0 if last_t > 0 else 45.0
        spike = []
        if plant:
            spike.append({"t": plant["t"], "type": "plant", "pid": plant["pid"], "x": plant["x"], "y": plant["y"]})
        if defuse:
            spike.append({"t": defuse["t"], "type": "defuse", "pid": defuse["pid"], "x": defuse["x"], "y": defuse["y"]})
        elif boom_idx is not None and plant and 0 <= boom_idx < len(raw_events):
            boom_t = _clock_s(str(raw_events[boom_idx].get("t", "")))
            spike.append({"t": boom_t, "type": "explode", "pid": None, "x": plant["x"], "y": plant["y"], "ev": boom_idx})
        elif end_type == "detonation" and plant:
            spike.append({"t": round(plant["t"] + 45.0, 2), "type": "explode", "pid": None, "x": plant["x"], "y": plant["y"]})
        out.append(
            {
                "n": r["n"],
                "sides": sides,
                "winner": f"T{oc['winner_idx']}" if oc.get("winner_idx") else None,
                "end": {"type": end_type, "inferred": False},
                "duration": round(duration, 2),
                "plant": plant,
                "defuse": defuse,
                "boom": boom_idx,
                "players": players,
                "kills": kills,
                "events": round_events,
                "casts": casts,
                "frames": frames,
                "shots": [],
                "aims": aims,
                "spike": spike,
            }
        )
    return out


# ---------------------------------------------------------------------------------------------
# Fetching (through src.vlr.site: one disk cache + rate limit for every vlr.gg page)
# ---------------------------------------------------------------------------------------------


def apply_vlr_replay(replay: Dict[str, Any], parsed: Dict[str, Any]) -> Dict[str, Any]:
    """Fill a replay's teams/rounds from vlr.gg 2D Replay data (keeps its ids + VOD round timing)."""
    rounds = build_replay_rounds(parsed)
    base_by_n = {r.get("n"): r for r in replay.get("rounds") or []}
    for r in rounds:
        base = base_by_n.get(r["n"]) or {}
        for k in ("vod_start_s", "vod_end_s"):
            if base.get(k) is not None:
                r[k] = base[k]
        r["frames_hold"] = True
    teams = parsed.get("teams") or []
    out = {
        **replay,
        "map": parsed.get("map") or replay.get("map"),
        "teams": {"T1": teams[0], "T2": teams[1]} if len(teams) == 2 else replay.get("teams"),
        "rounds": rounds,
        "bounds": {"min": {"x": 0.0, "y": 0.0}, "max": {"x": MINIMAP_SIZE, "y": MINIMAP_SIZE}},
        "coord_space": "minimap",
        "source": {"provider": "vlr", "vlr_match_id": parsed.get("vlr_match_id"), "url": parsed.get("url")},
    }
    return annotate_replay_callouts(out)


async def fetch_vlr_logs(vlr_match_id: str, map_name: Optional[str], map_index: int = 1) -> Optional[Dict[str, Any]]:
    """Fetch + parse the 2D Replay for one map of a vlr.gg match (None if vlr.gg has none)."""
    from src.vlr.site import VLR_BASE as BASE, fetch_page

    first = await fetch_page(f"{BASE}/{vlr_match_id}/?tab=logs")
    games = parse_games_nav(first)
    target = None
    if map_name:
        same = [g for g in games if g["map"] == map_name.lower()]
        if same:
            target = same[0]
    elif 0 < map_index <= len(games):
        target = games[map_index - 1]
    if target is None:
        return None
    page = first
    active = re.search(r'class="vm-stats-game mod-active"\s+data-game-id="(\d+)"', first)
    if not active or active.group(1) != target["game_id"]:
        page = await fetch_page(f"{BASE}/{vlr_match_id}/?game={target['game_id']}&tab=logs")
    parsed = parse_logs_page(page)
    if not parsed["rounds"]:
        return None
    parsed["vlr_match_id"] = str(vlr_match_id)
    parsed["url"] = f"{BASE}/{vlr_match_id}/?game={parsed.get('game_id')}&tab=logs"
    return parsed


# --- Per-map scoreboard (overview tab) -------------------------------------------------------

_OVW_COLS = ("acs", "kills", "deaths", "assists", "kd-diff", "kast", "adr", "hsp", "fb", "fd", "fk-diff")


def _num(s: Optional[str]) -> Optional[float]:
    if s is None:
        return None
    m = re.search(r"[-+]?\d+(?:\.\d+)?", s.replace("\u2013", "-"))
    return float(m.group(0)) if m else None


def _ovw_value(row: str, col: str) -> Optional[str]:
    m = re.search(r'data-col="%s"[^>]*>.*?<span class="side mod-both"[^>]*>([^<]*)<' % re.escape(col), row, re.S)
    return m.group(1).strip() if m else None


def parse_overview_stats(page: str) -> Dict[str, Dict[str, Any]]:
    """vlr.gg match overview -> {map_name: {game_id, score: {team: rounds}, player_stats: {name: row}}}.

    Each played map has a `vm-stats-game` block: a header (team names + round scores + map name) and
    two `ovw-table`s, the left team's players first. Unplayed maps have no player rows and are skipped.
    """
    out: Dict[str, Dict[str, Any]] = {}
    for block in re.split(r'<div class="vm-stats-game\s', page)[1:]:
        gid = re.search(r'data-game-id="([^"]+)"', block)
        if not gid or gid.group(1) == "all":
            continue
        header = block.split('class="ovw-table"', 1)[0]
        teams = [re.sub(r"\s+", " ", t).strip() for t in re.findall(r'class="team-name">\s*(.*?)\s*</div>', header, re.S)]
        scores = [int(s) for s in re.findall(r'class="score[^"]*"[^>]*>\s*(\d+)', header)]
        mname = re.search(r'class="map-name">\s*<span[^>]*>\s*([A-Za-z]+)', header)
        if len(teams) < 2 or not mname:
            continue
        stats: Dict[str, Dict[str, Any]] = {}
        for ti, table in enumerate(block.split('class="ovw-table"')[1:3]):
            for row in table.split('<div class="ovw-row">')[1:]:
                name = re.search(r'ovw-player-name text-of">\s*([^<]+?)\s*<', row)
                if not name:
                    continue
                agent = re.search(r'mod-agent[^>]*>\s*<img[^>]*title="([^"]+)"', row)
                v = {c: _ovw_value(row, c) for c in _OVW_COLS}
                k, d = int(_num(v["kills"]) or 0), int(_num(v["deaths"]) or 0)
                fk, fd = int(_num(v["fb"]) or 0), int(_num(v["fd"]) or 0)
                stats[name.group(1)] = {
                    "player": name.group(1),
                    "team": teams[ti] if ti < len(teams) else "",
                    "agent": agent.group(1) if agent else "",
                    "acs": int(_num(v["acs"]) or 0),
                    "k": k,
                    "d": d,
                    "a": int(_num(v["assists"]) or 0),
                    "kd_diff": k - d,
                    "kast": v["kast"] or None,
                    "adr": _num(v["adr"]),
                    "hs_percent": v["hsp"] or None,
                    "fk": fk,
                    "fd": fd,
                    "fk_fd_diff": fk - fd,
                }
        if not stats:
            continue
        out[mname.group(1).lower()] = {
            "game_id": gid.group(1),
            "map": mname.group(1).lower(),
            "score": dict(zip(teams[:2], scores[:2])),
            "player_stats": stats,
        }
    return out


async def fetch_vlr_match_stats(vlr_match_id: str) -> Optional[Dict[str, Dict[str, Any]]]:
    """Per-map scoreboards of a vlr.gg match; None if the page can't be fetched."""
    from src.vlr.site import VLR_BASE as BASE, VlrSiteError, fetch_page

    try:
        page = await fetch_page(f"{BASE}/{vlr_match_id}")
    except VlrSiteError as exc:
        log.info("vlr overview fetch failed for %s: %s", vlr_match_id, exc)
        return None
    return parse_overview_stats(page) or None
