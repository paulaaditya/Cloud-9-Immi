"""Build ReplayData-compatible JSON from VLR match logs, details, and VOD timestamps."""

from typing import Any, Dict, List, Optional

from src.analytics.map_callouts import annotate_replay_callouts
from src.models.vlr_models import VLRMatchDetailsResponse, VLRMatchLogsResponse, VLRRound
from src.vlr.vod_scraper import VlrVodLink, parse_youtube_time_s
from src.vod.round_tracker import RoundTimestamp

_DEFAULT_BOUNDS = {
    "min": {"x": -5000.0, "y": -5000.0},
    "max": {"x": 5000.0, "y": 5000.0},
}


def _parse_event_time_s(raw: str) -> float:
    """Convert VLR MM:SS or SS.s string to seconds."""
    text = (raw or "").strip()
    if not text:
        return 0.0
    if ":" in text:
        parts = text.split(":", 1)
        try:
            return float(parts[0]) * 60.0 + float(parts[1])
        except ValueError:
            return 0.0
    try:
        return float(text)
    except ValueError:
        return 0.0


def _resolve_teams(
    logs: VLRMatchLogsResponse,
    details: Optional[VLRMatchDetailsResponse],
) -> tuple[Dict[str, str], str]:
    """Return ({'T1': name1, 'T2': name2}, team1_initial_side)."""
    teams_src = logs.data.teams or (details.data.teams if details else [])
    t1_name = teams_src[0].name if len(teams_src) > 0 else "Team 1"
    t2_name = teams_src[1].name if len(teams_src) > 1 else "Team 2"
    t1_side = (
        teams_src[0].side.lower()
        if len(teams_src) > 0 and teams_src[0].side
        else "attacker"
    )
    if t1_side not in ("attacker", "defender"):
        t1_side = "attacker"
    return {"T1": t1_name, "T2": t2_name}, t1_side


def _resolve_map_name(
    logs: VLRMatchLogsResponse,
    details: Optional[VLRMatchDetailsResponse],
    game_id: str,
) -> str:
    raw_map = (logs.data.map or "").strip()
    if raw_map and raw_map.lower() != "unknown":
        return raw_map.lower()
    if details and details.data.maps:
        matched = next(
            (m for m in details.data.maps if str(m.map_id) == str(game_id)),
            details.data.maps[0],
        )
        if matched.name:
            return matched.name.strip().lower()
    return "unknown"


def _round_sides(round_n: int, t1_initial_side: str) -> Dict[str, str]:
    other = "defender" if t1_initial_side == "attacker" else "attacker"
    if round_n <= 12:
        swapped = False
    elif round_n <= 24:
        swapped = True
    else:
        swapped = (round_n - 25) % 2 == 1
    t1_side = other if swapped else t1_initial_side
    t2_side = t1_initial_side if swapped else other
    return {"T1": t1_side, "T2": t2_side}


def _resolve_winner_id(winning_team: Optional[str], teams: Dict[str, str]) -> str:
    if not winning_team:
        return "T1"
    w = winning_team.strip().lower()
    if w in ("t1", teams["T1"].strip().lower()):
        return "T1"
    if w in ("t2", teams["T2"].strip().lower()):
        return "T2"
    return winning_team


def _build_players(
    logs: VLRMatchLogsResponse,
    details: Optional[VLRMatchDetailsResponse],
    game_id: str,
    teams: Dict[str, str],
) -> tuple[List[Dict[str, Any]], Dict[str, str]]:
    """Return (player_dicts, player_name_to_tid)."""
    team_name_to_tid = {
        teams["T1"].strip().lower(): "T1",
        teams["T2"].strip().lower(): "T2",
    }
    players: List[Dict[str, Any]] = []
    name_to_tid: Dict[str, str] = {}

    if details and details.data.maps:
        matched = next(
            (m for m in details.data.maps if str(m.map_id) == str(game_id)),
            details.data.maps[0],
        )
        for stat in matched.stats:
            tid = team_name_to_tid.get((stat.team or "").strip().lower(), "T1")
            name_to_tid[stat.player] = tid
            players.append(
                {
                    "id": stat.player,
                    "name": stat.player,
                    "tid": tid,
                    "agent": (stat.agent or "unknown").lower(),
                    "loadout": None,
                    "money": None,
                    "weapons": [],
                    "op": False,
                }
            )

    if not players:
        seen: set[str] = set()
        for rnd in logs.data.rounds:
            for ev in rnd.events:
                for pname in (ev.killer, ev.victim):
                    if pname and pname not in seen:
                        seen.add(pname)
                        name_to_tid[pname] = "T1"
                        players.append(
                            {
                                "id": pname,
                                "name": pname,
                                "tid": "T1",
                                "agent": "unknown",
                                "loadout": None,
                                "money": None,
                                "weapons": [],
                                "op": False,
                            }
                        )

    return players, name_to_tid


def _build_round_dict(
    rnd: VLRRound,
    teams: Dict[str, str],
    t1_initial_side: str,
    base_players: List[Dict[str, Any]],
    name_to_tid: Dict[str, str],
    ts_entry: Optional[RoundTimestamp],
) -> Dict[str, Any]:
    sides = _round_sides(rnd.round_number, t1_initial_side)
    round_players = [
        {**p, "side": sides.get(p["tid"], "attacker")}
        for p in base_players
    ]

    kills: List[Dict[str, Any]] = []
    plant: Optional[Dict[str, Any]] = None
    max_ev_t = 0.0

    for ev in rnd.events:
        ev_t = _parse_event_time_s(ev.time)
        max_ev_t = max(max_ev_t, ev_t)
        ev_type = (ev.type or "kill").lower()
        if ev_type == "plant" and plant is None:
            plant = {
                "t": ev_t,
                "pid": ev.killer,
                "tid": name_to_tid.get(ev.killer),
            }
        elif ev_type == "kill":
            kills.append(
                {
                    "t": ev_t,
                    "kid": ev.killer,
                    "vid": ev.victim or "",
                    "ktid": name_to_tid.get(ev.killer),
                    "vtid": name_to_tid.get(ev.victim or ""),
                    "weapon": (ev.weapon or "").lower() or None,
                    "first": len(kills) == 0,
                }
            )

    vod_start_s = ts_entry["vod_start_s"] if ts_entry else None
    vod_end_s = ts_entry["vod_end_s"] if ts_entry else None
    duration = (
        round(vod_end_s - vod_start_s, 2)
        if vod_start_s is not None and vod_end_s is not None
        else (max_ev_t + 5.0 if max_ev_t > 0 else 45.0)
    )

    return {
        "n": rnd.round_number,
        "sides": sides,
        "winner": _resolve_winner_id(rnd.winning_team, teams),
        "end": {"type": (rnd.win_type or "elimination").lower(), "inferred": False},
        "duration": duration,
        "plant": plant,
        "players": round_players,
        "kills": kills,
        "casts": [],
        "frames": [],
        "shots": [],
        "aims": [],
        "vod_start_s": vod_start_s,
        "vod_end_s": vod_end_s,
    }


def _select_vod_metadata(
    series_id: str,
    game_id: str,
    map_name: str,
    vod_links: Optional[List[VlrVodLink]],
    round_timestamps: Optional[List[RoundTimestamp]],
    vod_entry: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    chosen: Optional[Dict[str, Any]] = None
    try:
        g_idx = int(game_id)
    except ValueError:
        g_idx = 1

    match_link: Optional[VlrVodLink] = None
    if vod_links:
        norm_map = (map_name or "").strip().lower()
        match_link = (
            next((v for v in vod_links if (v.get("map_name") or "").lower() == norm_map and norm_map), None)
            or next(
                (
                    v
                    for v in vod_links
                    if v.get("game_index") == g_idx and (not norm_map or not (v.get("map_name") or "").strip())
                ),
                None,
            )
        )
        if match_link is None and vod_entry is None:
            first_map = (vod_links[0].get("map_name") or "").strip().lower()
            if not norm_map or not first_map or first_map == norm_map:
                match_link = vod_links[0]

    if match_link is not None:
        url = match_link["url"]
        r1_start = (
            float(round_timestamps[0]["vod_start_s"])
            if round_timestamps
            else parse_youtube_time_s(url)
        )
        chosen = {
            "url": url,
            "title": match_link.get("label") or f"Map {g_idx} - {map_name.title()}",
            "r1_start_s": r1_start,
            "round_timestamps": list(round_timestamps) if round_timestamps else [],
        }
    elif vod_entry is not None:
        merged_ts = list(round_timestamps) if round_timestamps else list(vod_entry.get("round_timestamps") or [])
        r1_start = float(vod_entry.get("r1_start_s", 0.0))
        if merged_ts and r1_start == 0.0:
            r1_start = float(merged_ts[0]["vod_start_s"])
        if r1_start == 0.0 and vod_entry.get("url"):
            r1_start = parse_youtube_time_s(str(vod_entry["url"]))
        chosen = {
            **vod_entry,
            "r1_start_s": r1_start,
            "round_timestamps": merged_ts,
        }
    elif round_timestamps:
        chosen = {
            "url": "",
            "title": f"{map_name.title()} VOD",
            "r1_start_s": round_timestamps[0]["vod_start_s"],
            "round_timestamps": list(round_timestamps),
        }
    return chosen


def build_vlr_replay(
    logs: VLRMatchLogsResponse,
    details: Optional[VLRMatchDetailsResponse] = None,
    vod_links: Optional[List[VlrVodLink]] = None,
    round_timestamps: Optional[List[RoundTimestamp]] = None,
    vod_entry: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Build ReplayData-compatible dict from VLR match logs, details, and optional VOD data."""
    series_id = logs.data.match_id
    game_id = str(logs.data.game_id or "1")
    map_name = _resolve_map_name(logs, details, game_id)
    teams, t1_initial_side = _resolve_teams(logs, details)
    base_players, name_to_tid = _build_players(logs, details, game_id, teams)

    effective_ts = round_timestamps or (vod_entry.get("round_timestamps") if vod_entry else None) or []
    ts_by_round: Dict[int, RoundTimestamp] = {
        int(item["round_n"]): item for item in effective_ts
    }

    rounds = [
        _build_round_dict(
            rnd=rnd,
            teams=teams,
            t1_initial_side=t1_initial_side,
            base_players=base_players,
            name_to_tid=name_to_tid,
            ts_entry=ts_by_round.get(rnd.round_number),
        )
        for rnd in logs.data.rounds
    ]

    vod = _select_vod_metadata(
        series_id,
        game_id,
        map_name,
        vod_links,
        round_timestamps,
        vod_entry=vod_entry,
    )

    return annotate_replay_callouts({
        "series_id": series_id,
        "game_id": game_id,
        "map": map_name,
        "bounds": _DEFAULT_BOUNDS,
        "teams": teams,
        "vod": vod,
        "rounds": rounds,
    })
