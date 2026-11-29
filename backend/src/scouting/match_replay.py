"""Find the GRID telemetry for a real vlr.gg game (same two teams, same map, same day).

GRID's VCT set (stl-hackathon-2026-grid-starter) has continuous player positions, HP, utility and
spike events. When a vlr.gg match is in it, the coach replays the GRID game instead of vlr.gg's
event snapshots, e.g. Sentinels vs Cloud9 Ascent on 2025-04-24 (vlr.gg 475898) -> GRID 2775984.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Any, Dict, Optional

from src.scouting.catalog import find_team_ids, load_catalog

MAX_DAYS_APART = 2  # GRID schedules use the broadcast day; vlr.gg stores the UTC start time


def _day(s: Optional[str]) -> Optional[date]:
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")[:19]).date()
    except ValueError:
        try:
            return datetime.strptime(str(s)[:10], "%Y-%m-%d").date()
        except ValueError:
            return None


def find_grid_game(
    team1: str, team2: str, map_name: Optional[str], when: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """GRID game with both teams on `map_name`: {series_id, game_id, map, event, date, teams}.

    With `when`, only a game within MAX_DAYS_APART days of that date counts (the same match);
    without it, the newest such game is returned.
    """
    if not team1 or not team2:
        return None
    ids1 = set(find_team_ids(team1))
    ids2 = set(find_team_ids(team2))
    if not ids1 or not ids2:
        return None
    want_map = (map_name or "").strip().lower()
    target = _day(when)
    cat = load_catalog()
    best: Optional[Dict[str, Any]] = None
    best_key = None
    for sid in {s for tid in ids1 for s in cat.team_series.get(tid, [])}:
        info = cat.series.get(sid)
        if not info:
            continue
        played = _day(info.scheduled_start)
        if target is not None and (played is None or abs((played - target).days) > MAX_DAYS_APART):
            continue
        for g in cat.games.get(sid, []):
            tids = set(g.team_ids)
            if not (tids & ids1 and tids & ids2):
                continue
            if want_map and (g.map or "").lower() != want_map:
                continue
            cand = {
                "series_id": sid,
                "game_id": g.game_id,
                "map": g.map,
                "event": info.event,
                "stage": info.stage,
                "date": info.scheduled_start,
                "teams": info.teams,
            }
            key = abs((played - target).days) if target is not None else -(played.toordinal() if played else 0)
            if best is None or key < best_key:
                best, best_key = cand, key
    return best
