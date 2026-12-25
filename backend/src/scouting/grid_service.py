"""GRID-only catalog, events, coaching report, replay, and event stats service.

All data comes from the local GRID dataset (`STL_DATA_DIR` / `stl-hackathon-2026-grid-starter`)
and the git-ignored `.scout-cache/` directory. No external VLR HTTP requests are required.
"""

from __future__ import annotations

import json
import logging
import re
from collections import Counter, defaultdict
from typing import Any, Dict, List, Optional, Tuple

from src.analytics.vlr_mistake_detector import detect_vlr_round_mistakes
from src.coaching.llm_coach import LLMCoachService
from src.coaching.prescription import generate_prescribed_drills
from src.coaching.report_card import build_player_report_cards
from src.models.match_state import (
    AbilityCast,
    KillEvent,
    ParsedGame,
    ParsedRound,
    ParsedSeries,
    Vector3D,
)
from src.models.vlr_models import VLRPlayerStat
from src.scouting.aggregate import Filters
from src.scouting.attack import attack_profile
from src.scouting.catalog import SeriesInfo, clean_team_name, find_team_ids, load_catalog
from src.scouting.match_stats import CACHE_VERSION as STATS_CACHE_VERSION
from src.scouting.match_stats import get_game_stats
from src.scouting.replay import build_replay
from src.scouting.setups import defense_setups
from src.scouting.store import CACHE_VERSION as SCOUT_CACHE_VERSION
from src.scouting.store import cache_dir, get_series

log = logging.getLogger(__name__)
_llm_coach = LLMCoachService(model_backend="mock")


def _norm(s: Optional[str]) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def event_slug(event_name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (event_name or "").lower()).strip("-")
    return slug or "event"


def _parse_event_meta(event_name: str, fallback_year: int = 2025) -> Dict[str, Any]:
    name = (event_name or "").strip()
    low = name.lower()
    m_year = re.search(r"\b(20\d{2})\b", name)
    year = int(m_year.group(1)) if m_year else fallback_year

    if "masters" in low or "champions" in low or "championship" in low or "lock//in" in low:
        region = "International"
    elif "americas" in low or " na " in f" {low} " or "latam" in low or " br " in f" {low} ":
        region = "Americas"
    elif "emea" in low:
        region = "EMEA"
    elif "pacific" in low or "sea" in low or "jpn" in low or "japan" in low or "kr" in low or "korea" in low:
        region = "Pacific"
    elif "china" in low or " cn " in f" {low} ":
        region = "China"
    else:
        region = "International"

    parts = [p.strip() for p in name.split(" - ") if p.strip()]
    stage = parts[-1] if len(parts) > 1 else name
    stage = re.sub(r"\b20\d{2}\b", "", stage).strip() or "Main Event"
    return {"year": year, "region": region, "stage": stage}


def _split_teams(info: SeriesInfo, games: List[Any]) -> Tuple[str, str, Dict[str, str]]:
    if games:
        g0 = games[0]
        t1_id, t2_id = g0.team_ids
        t1_name, t2_name = g0.team_names
        return clean_team_name(t1_name), clean_team_name(t2_name), {t1_id: clean_team_name(t1_name), t2_id: clean_team_name(t2_name)}
    parts = re.split(r"\s+vs\.?\s+", info.teams or "", maxsplit=1, flags=re.IGNORECASE)
    if len(parts) == 2:
        t1, t2 = clean_team_name(parts[0]), clean_team_name(parts[1])
        return t1, t2, {}
    t1 = clean_team_name(info.teams or "Team 1")
    return t1, "Team 2", {}


def _series_entry(sid: str, info: SeriesInfo, games: List[Any]) -> Dict[str, Any]:
    ordered = sorted(games, key=lambda g: g.game_number)
    t1_name, t2_name, id_to_name = _split_teams(info, ordered)
    date_str = (info.scheduled_start or "")[:10]
    fallback_year = int(date_str[:4]) if re.match(r"^\d{4}$", date_str[:4]) else 2025
    meta = _parse_event_meta(info.event, fallback_year=fallback_year)

    t1_wins = 0
    t2_wins = 0
    for g in ordered:
        wid = g.winner_team_id
        if not wid:
            continue
        wname = id_to_name.get(wid) or clean_team_name(dict(zip(g.team_ids, g.team_names)).get(wid, ""))
        if _norm(wname) == _norm(t1_name):
            t1_wins += 1
        elif _norm(wname) == _norm(t2_name):
            t2_wins += 1

    winner = None
    if t1_wins > t2_wins:
        winner = t1_name
    elif t2_wins > t1_wins:
        winner = t2_name

    is_c9 = "cloud9" in _norm(t1_name) or "cloud9" in _norm(t2_name)
    ev_id = event_slug(info.event)
    maps = [g.map.lower() for g in ordered if g.map]
    round_label = info.stage or meta["stage"]

    return {
        "series_id": sid,
        "teams": f"{t1_name} vs {t2_name}",
        "team1_name": t1_name,
        "team2_name": t2_name,
        "team1_score": t1_wins if ordered else None,
        "team2_score": t2_wins if ordered else None,
        "score": f"{t1_wins} - {t2_wins}" if ordered else None,
        "winner": winner,
        "event": info.event,
        "event_name": info.event,
        "event_id": ev_id,
        "year": meta["year"],
        "region": meta["region"],
        "stage": meta["stage"],
        "round": round_label,
        "date": date_str or None,
        "is_cloud9": is_c9,
        "is_c9_match": is_c9,
        "maps": maps,
        "has_replay": True,
        "source": "grid",
    }


def list_grid_events() -> List[Dict[str, Any]]:
    """All tournaments in the local GRID dataset, newest first."""
    cat = load_catalog()
    by_event: Dict[str, Dict[str, Any]] = {}
    for sid, info in cat.series.items():
        ev_name = (info.event or "").strip()
        if not ev_name:
            continue
        ev_id = event_slug(ev_name)
        date_str = (info.scheduled_start or "")[:10]
        fallback_year = int(date_str[:4]) if re.match(r"^\d{4}$", date_str[:4]) else 2025
        meta = _parse_event_meta(ev_name, fallback_year=fallback_year)
        bucket = by_event.get(ev_id)
        if bucket is None:
            bucket = {
                "event_id": ev_id,
                "slug": ev_id,
                "name": ev_name,
                "year": meta["year"],
                "region": meta["region"],
                "stage": meta["stage"],
                "status": "completed",
                "dates": "",
                "logo_url": None,
                "min_date": date_str or None,
                "max_date": date_str or None,
                "match_count": 0,
            }
            by_event[ev_id] = bucket
        bucket["match_count"] += 1
        if date_str:
            if not bucket["min_date"] or date_str < bucket["min_date"]:
                bucket["min_date"] = date_str
            if not bucket["max_date"] or date_str > bucket["max_date"]:
                bucket["max_date"] = date_str

    events: List[Dict[str, Any]] = []
    for bucket in by_event.values():
        d0, d1 = bucket.pop("min_date"), bucket.pop("max_date")
        if d0 and d1:
            bucket["dates"] = d0 if d0 == d1 else f"{d0} to {d1}"
        bucket["_sort"] = d1 or f"{bucket['year']}-01-01"
        events.append(bucket)

    events.sort(key=lambda e: (e["_sort"], e["match_count"]), reverse=True)
    for e in events:
        e.pop("_sort", None)
    return events


def list_grid_series(
    team: Optional[str] = None,
    event: Optional[str] = None,
    year: Optional[int] = None,
    region: Optional[str] = None,
    stage: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 5000,
) -> List[Dict[str, Any]]:
    """All GRID series, newest first, filtered by team/event/season/region/stage/date/search."""
    cat = load_catalog()
    rows: List[Tuple[str, Dict[str, Any]]] = []
    team_q = _norm(team) if team else ""
    ev_q = (event or "").strip().lower()
    reg_q = (region or "").strip().lower()
    stage_q = (stage or "").strip().lower()
    words = (search or "").lower().split()

    for sid, info in cat.series.items():
        games = cat.games.get(sid, [])
        entry = _series_entry(sid, info, games)
        if team_q and team_q not in _norm(entry["team1_name"]) and team_q not in _norm(entry["team2_name"]):
            continue
        if ev_q and ev_q != entry["event_id"] and ev_q not in entry["event"].lower():
            continue
        if year and entry["year"] != year:
            continue
        if reg_q and reg_q != entry["region"].lower():
            continue
        if stage_q and stage_q not in entry["stage"].lower():
            continue
        d = entry["date"] or ""
        if start_date and (not d or d < start_date):
            continue
        if end_date and (not d or d > end_date):
            continue
        if words:
            hay = " ".join(
                [
                    entry["teams"],
                    entry["event"],
                    entry["stage"],
                    entry["region"],
                    entry["round"],
                    " ".join(entry["maps"]),
                ]
            ).lower()
            if not all(w in hay for w in words):
                continue
        rows.append((info.scheduled_start or "", entry))

    rows.sort(key=lambda item: (item[0], item[1]["series_id"]), reverse=True)
    return [entry for _, entry in rows[:limit]]


def _resolve_grid_series_and_games(series_id: str) -> Optional[Tuple[Dict[str, Any], List[Any], str, str, Dict[str, str]]]:
    data = get_series(series_id)
    if not data:
        return None
    cat = load_catalog()
    info = cat.series.get(series_id)
    meta_games = sorted(cat.games.get(series_id, []), key=lambda g: g.game_number)
    team_names: Dict[str, str] = {str(k): clean_team_name(str(v)) for k, v in (data.get("teams") or {}).items()}
    for mg in meta_games:
        for tid, nm in zip(mg.team_ids, mg.team_names):
            team_names.setdefault(str(tid), clean_team_name(nm))

    if meta_games:
        t1_name, t2_name = clean_team_name(meta_games[0].team_names[0]), clean_team_name(meta_games[0].team_names[1])
    elif info:
        t1_name, t2_name, _ = _split_teams(info, meta_games)
    else:
        vals = list(team_names.values())
        t1_name = vals[0] if len(vals) > 0 else "Team 1"
        t2_name = vals[1] if len(vals) > 1 else "Team 2"
    return data, meta_games, t1_name, t2_name, team_names


def _to_vec3(x: Optional[float], y: Optional[float], z: Optional[float] = 0.0) -> Optional[Vector3D]:
    if x is None or y is None:
        return None
    return Vector3D(x=float(x), y=float(y), z=float(z or 0.0))


def _grid_game_to_parsed(game: Dict[str, Any], team_names: Dict[str, str]) -> ParsedGame:
    rounds_out: List[ParsedRound] = []
    for r in game.get("rounds") or []:
        players_by_id = {str(p.get("id")): p for p in (r.get("players") or [])}
        kills_out: List[KillEvent] = []
        for idx, k in enumerate(r.get("kills") or []):
            kid = str(k.get("kid") or "")
            vid = str(k.get("vid") or "")
            kp = players_by_id.get(kid) or {}
            vp = players_by_id.get(vid) or {}
            kills_out.append(
                KillEvent(
                    event_id=f"r{r['n']}-k{idx}",
                    killer_id=kid,
                    victim_id=vid,
                    killer_name=kp.get("name") or kid,
                    victim_name=vp.get("name") or vid,
                    weapon=k.get("weapon"),
                    occurred_at=f"{float(k.get('t', 0.0)):.2f}s",
                    killer_position=_to_vec3(k.get("kx"), k.get("ky")),
                    victim_position=_to_vec3(k.get("vx"), k.get("vy")),
                    is_first_blood=bool(k.get("first")) or idx == 0,
                )
            )
        casts_out: List[AbilityCast] = []
        for idx, c in enumerate(r.get("casts") or []):
            pid = str(c.get("pid") or "")
            pp = players_by_id.get(pid) or {}
            casts_out.append(
                AbilityCast(
                    event_id=f"r{r['n']}-c{idx}",
                    ability_id=str(c.get("ability") or ""),
                    slot=str(c.get("slot") or c.get("cat") or "ability"),
                    player_id=pid,
                    player_name=pp.get("name") or pid,
                    occurred_at=f"{float(c.get('t', 0.0)):.2f}s",
                    position=_to_vec3(c.get("x"), c.get("y"), c.get("z")),
                )
            )
        winner_tid = str(r.get("winner") or "")
        winner_name = team_names.get(winner_tid) or winner_tid or None
        plant = r.get("plant")
        rounds_out.append(
            ParsedRound(
                round_number=int(r["n"]),
                winning_team_id=winner_tid or None,
                round_winner_name=winner_name,
                win_condition="detonation" if plant and winner_tid and r.get("sides", {}).get(winner_tid) == "attacker" else "elimination",
                kills=kills_out,
                ability_casts=casts_out,
                spike_planted=bool(plant),
                spike_planter_id=str(plant.get("pid")) if isinstance(plant, dict) and plant.get("pid") else None,
                spike_plant_time=f"{float(plant.get('t', 0.0)):.2f}s" if isinstance(plant, dict) else None,
            )
        )
    return ParsedGame(
        game_id=str(game.get("game_id") or "1"),
        map_name=str(game.get("map") or "unknown").lower(),
        rounds=rounds_out,
    )


def _select_game(games: List[Dict[str, Any]], game_index: int) -> Optional[Dict[str, Any]]:
    if not games:
        return None
    if 0 <= game_index < len(games):
        return games[game_index]
    return games[0]


def _vlr_stats_from_grid(computed: Optional[Dict[str, Any]]) -> Dict[str, VLRPlayerStat]:
    if not computed:
        return {}
    out: Dict[str, VLRPlayerStat] = {}
    for name, row in (computed.get("player_stats") or {}).items():
        out[name] = VLRPlayerStat(
            player=row.get("player") or name,
            team=row.get("team"),
            agent=row.get("agent"),
            k=int(row.get("k") or 0),
            d=int(row.get("d") or 0),
            a=int(row.get("a") or 0),
            kd_diff=int(row.get("kd_diff") or 0),
            acs=int(row.get("acs") or 0),
            kast=row.get("kast"),
            adr=float(row.get("adr") or 0.0),
            hs_percent=row.get("hs_percent"),
            fk=int(row.get("fk") or 0),
            fd=int(row.get("fd") or 0),
            fk_fd_diff=int(row.get("fk_fd_diff") or 0),
        )
    return out


def build_grid_parsed_series(
    series_id: str,
    game_index: int = 0,
) -> Optional[Tuple[ParsedSeries, Dict[str, VLRPlayerStat], Dict[str, Any], str]]:
    resolved = _resolve_grid_series_and_games(series_id)
    if resolved is None:
        return None
    data, _meta_games, t1_name, t2_name, team_names = resolved
    raw_games = data.get("games") or []
    parsed_games = [_grid_game_to_parsed(g, team_names) for g in raw_games]
    active_raw = _select_game(raw_games, game_index)
    active_gid = str(active_raw.get("game_id")) if active_raw else "1"
    computed = get_game_stats(series_id, active_gid) if active_raw else None
    stats = _vlr_stats_from_grid(computed)
    parsed = ParsedSeries(
        series_id=series_id,
        team1_name=t1_name,
        team2_name=t2_name,
        games=parsed_games,
    )
    return parsed, stats, data, active_gid


async def build_grid_coaching_report(
    series_id: str,
    game_index: int = 0,
    target_team: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    built = build_grid_parsed_series(series_id, game_index)
    if built is None:
        return None
    parsed, stats, data, _active_gid = built
    raw_games = data.get("games") or []
    selected_idx = game_index if 0 <= game_index < len(parsed.games) else 0
    active_game = parsed.games[selected_idx] if parsed.games else None
    coach_team = target_team.strip() if isinstance(target_team, str) and target_team.strip() else parsed.team1_name

    all_mistakes = []
    round_insights = []
    if active_game:
        for r in active_game.rounds:
            round_mistakes = detect_vlr_round_mistakes(r, stats, target_team=coach_team)
            all_mistakes.extend(round_mistakes)
            round_insights.append(await _llm_coach.generate_round_insight(r, round_mistakes, stats))

    roster_dict = {
        name: {
            "player_name": name,
            "character_name": stat.agent or "Agent",
            "team_name": stat.team or coach_team,
        }
        for name, stat in stats.items()
    }
    cards = build_player_report_cards(all_mistakes, roster=roster_dict)
    drills = generate_prescribed_drills(all_mistakes)

    return {
        "series_id": parsed.series_id,
        "team1_name": parsed.team1_name,
        "team2_name": parsed.team2_name,
        "total_games": len(parsed.games),
        "selected_game_index": selected_idx,
        "games": parsed.games,
        "player_stats": stats,
        "total_mistakes_detected": len(all_mistakes),
        "mistakes": all_mistakes,
        "player_reports": cards,
        "prescribed_drills": drills,
        "round_insights": round_insights,
        "event": data.get("event"),
        "date": (data.get("scheduled_start") or "")[:10],
        "source": "grid",
        "maps": [g.get("map") for g in raw_games],
    }


def _grid_series_score(meta_games: List[Any], t1_name: str, t2_name: str) -> Dict[str, int]:
    wins: Dict[str, int] = {t1_name: 0, t2_name: 0}
    for mg in meta_games:
        if not mg.winner_team_id:
            continue
        wname = clean_team_name(dict(zip(mg.team_ids, mg.team_names)).get(mg.winner_team_id, ""))
        if _norm(wname) == _norm(t1_name):
            wins[t1_name] += 1
        elif _norm(wname) == _norm(t2_name):
            wins[t2_name] += 1
    return wins


def build_grid_match_replay(series_id: str, game_index: int = 0) -> Optional[Dict[str, Any]]:
    resolved = _resolve_grid_series_and_games(series_id)
    if resolved is None:
        return None
    data, meta_games, t1_name, t2_name, _team_names = resolved
    raw_games = data.get("games") or []
    active_raw = _select_game(raw_games, game_index)
    if active_raw is None:
        return None
    active_gid = str(active_raw.get("game_id"))
    rep = build_replay(series_id, active_gid)
    if not rep or not rep.get("rounds"):
        return None

    computed = get_game_stats(series_id, active_gid)
    series_wins = _grid_series_score(meta_games, t1_name, t2_name)
    scoreboard = (
        {
            "provider": "grid",
            "score": computed["score"],
            "series": series_wins,
            "player_stats": computed["player_stats"],
        }
        if computed
        else None
    )
    date_str = (data.get("scheduled_start") or "")[:10]
    event_name = data.get("event") or ""
    return {
        **rep,
        "matched": True,
        "coord_space": "world",
        "event": event_name,
        "date": date_str,
        "teams_label": f"{t1_name} vs {t2_name}",
        "matched_by": f"GRID {event_name} ({date_str})" if event_name else f"GRID {series_id}",
        "scoreboard": scoreboard,
        "source": {
            "provider": "grid",
            "series_id": series_id,
            "game_id": active_gid,
            "event": event_name,
            "date": date_str,
            "teams": f"{t1_name} vs {t2_name}",
        },
    }


def _try_load_cached_scout_series(sid: str) -> Optional[Dict[str, Any]]:
    p = cache_dir() / f"{sid}.v{SCOUT_CACHE_VERSION}.json"
    if not p.is_file():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _try_load_cached_stats(sid: str) -> Optional[Dict[str, Any]]:
    p = cache_dir() / "match_stats" / f"{sid}.v{STATS_CACHE_VERSION}.json"
    if not p.is_file():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def build_grid_event_stats(event_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Event-wide map, agent, and player statistics derived strictly from local GRID data."""
    events = list_grid_events()
    if not events:
        return None
    if event_id:
        ev = next((e for e in events if e["event_id"] == event_id or event_slug(e["name"]) == event_id), None)
        if ev is None:
            return None
    else:
        ev = next((e for e in events if e["region"] == "Americas" and e["year"] == 2025), events[0])

    cat = load_catalog()
    target_series = [
        (sid, info)
        for sid, info in cat.series.items()
        if event_slug(info.event) == ev["event_id"]
    ]

    map_played: Counter = Counter()
    map_atk_wins: Counter = Counter()
    map_def_wins: Counter = Counter()
    map_rounds: Counter = Counter()
    agent_picks: Counter = Counter()
    player_acc: Dict[str, Dict[str, Any]] = {}
    total_maps = 0

    for sid, _info in target_series:
        games = cat.games.get(sid, [])
        scout_data = _try_load_cached_scout_series(sid)
        scout_games = {str(g.get("game_id")): g for g in (scout_data or {}).get("games") or []}
        stats_data = _try_load_cached_stats(sid) or {}

        for g in games:
            mname = (g.map or "unknown").lower()
            map_played[mname] += 1
            total_maps += 1

            roster = cat.agents.get((sid, g.game_id), {})
            for _pid, agent_name in roster.items():
                if agent_name:
                    agent_picks[agent_name.lower()] += 1

            sg = scout_games.get(str(g.game_id))
            if sg:
                for r in sg.get("rounds") or []:
                    w = str(r.get("winner") or "")
                    wside = (r.get("sides") or {}).get(w)
                    if wside == "attacker":
                        map_atk_wins[mname] += 1
                        map_rounds[mname] += 1
                    elif wside == "defender":
                        map_def_wins[mname] += 1
                        map_rounds[mname] += 1

            gs = stats_data.get(str(g.game_id))
            if gs:
                n_rnds = int(gs.get("rounds") or 0)
                for pname, row in (gs.get("player_stats") or {}).items():
                    acc = player_acc.setdefault(
                        pname,
                        {
                            "player": pname,
                            "team": row.get("team"),
                            "agents": Counter(),
                            "maps": 0,
                            "rounds": 0,
                            "k": 0,
                            "d": 0,
                            "a": 0,
                            "fk": 0,
                            "fd": 0,
                            "acs_sum": 0.0,
                            "adr_sum": 0.0,
                            "kast_sum": 0.0,
                            "hs_sum": 0.0,
                        },
                    )
                    acc["maps"] += 1
                    acc["rounds"] += n_rnds
                    if row.get("agent"):
                        acc["agents"][str(row["agent"]).lower()] += 1
                    acc["k"] += int(row.get("k") or 0)
                    acc["d"] += int(row.get("d") or 0)
                    acc["a"] += int(row.get("a") or 0)
                    acc["fk"] += int(row.get("fk") or 0)
                    acc["fd"] += int(row.get("fd") or 0)
                    acc["acs_sum"] += float(row.get("acs") or 0.0)
                    acc["adr_sum"] += float(row.get("adr") or 0.0)
                    kast_raw = str(row.get("kast") or "0").replace("%", "").strip()
                    hs_raw = str(row.get("hs_percent") or "0").replace("%", "").strip()
                    try:
                        acc["kast_sum"] += float(kast_raw)
                    except ValueError:
                        pass
                    try:
                        acc["hs_sum"] += float(hs_raw)
                    except ValueError:
                        pass

    maps_out = []
    for mname, count in map_played.most_common():
        r_total = map_rounds.get(mname, 0)
        maps_out.append(
            {
                "map_name": mname,
                "played": count,
                "pick_rate": round(100.0 * count / total_maps, 1) if total_maps else 0.0,
                "atk_win": round(100.0 * map_atk_wins[mname] / r_total, 1) if r_total else None,
                "def_win": round(100.0 * map_def_wins[mname] / r_total, 1) if r_total else None,
            }
        )

    agents_out = [
        {
            "agent": agent.title(),
            "pick_rate": round(100.0 * count / max(1, total_maps * 2), 1),
        }
        for agent, count in agent_picks.most_common()
    ]

    players_out = []
    for acc in player_acc.values():
        m_cnt = max(1, acc["maps"])
        kd = round(acc["k"] / max(1, acc["d"]), 2)
        acs = round(acc["acs_sum"] / m_cnt, 1)
        adr = round(acc["adr_sum"] / m_cnt, 1)
        kast = round(acc["kast_sum"] / m_cnt, 1)
        hs = round(acc["hs_sum"] / m_cnt, 1)
        players_out.append(
            {
                "player": acc["player"],
                "team": acc["team"],
                "agents": [a.title() for a, _ in acc["agents"].most_common(3)],
                "maps": acc["maps"],
                "rounds": acc["rounds"],
                "rating": round((acs / 250.0 + kd) / 2.0, 2),
                "acs": acs,
                "kd": kd,
                "kast": kast,
                "adr": adr,
                "hs": hs,
                "k": acc["k"],
                "d": acc["d"],
                "a": acc["a"],
                "fk": acc["fk"],
                "fd": acc["fd"],
            }
        )
    players_out.sort(key=lambda p: -(p["acs"] or 0.0))

    return {
        "event": ev,
        "events": events,
        "matches": len(target_series),
        "maps_played": total_maps,
        "maps": maps_out,
        "players": players_out,
        "agents": agents_out,
        "source": "GRID",
    }


def build_grid_scouting_context(team1: str, team2: str, map_name: Optional[str]) -> Optional[str]:
    """Summarize historical GRID defender setups and attack executes for both teams on `map_name`."""
    if not map_name:
        return None
    m = map_name.strip().lower()
    sections: List[str] = []
    for team_name in (team1, team2):
        ids = find_team_ids(team_name)
        if not ids:
            continue
        try:
            f = Filters(team_ids=ids, maps={m}, last_n_series=8)
            d = defense_setups(f, at=15.0, limit_points=0)
            a = attack_profile(f, at=45.0, limit_points=0)
        except Exception as exc:
            log.debug("Scouting context skipped for %s on %s: %s", team_name, m, exc)
            continue

        lines = [f"{team_name} on {m.title()} (recent GRID tendency):"]
        if d.get("evidence", {}).get("rounds_with_setup", 0) >= 4:
            for note in (d.get("insights") or [])[:3]:
                lines.append(f"- DEF: {note}")
            for cnote in (d.get("counter_notes") or [])[:2]:
                lines.append(f"- Break DEF: {cnote}")
        if a.get("evidence", {}).get("rounds_analyzed", 0) >= 4:
            for note in (a.get("insights") or [])[:3]:
                lines.append(f"- ATK: {note}")
            for cnote in (a.get("counter_notes") or [])[:2]:
                lines.append(f"- Stop ATK: {cnote}")
        if len(lines) > 1:
            sections.append("\n".join(lines))
    return "\n\n".join(sections) if sections else None
