"""Match data for the coach, read straight from vlr.gg (see src.vlr.site).

``match_id`` is a real vlr.gg match id (e.g. "475898") and ``game_id`` is the 1-based index of a
played map in that match ("1" = first map). Details come from the match page (teams, series score,
maps, per-map scoreboards); logs come from the map's 2D Replay tab (round winners, how each round
ended, kills, plants and defuses). Nothing is generated: a match or map vlr.gg doesn't have raises.
"""

from __future__ import annotations

import time
from typing import Any, Dict, List, Optional

from src.models.vlr_models import (
    VLRMapDetail,
    VLRMatchDetailsData,
    VLRMatchDetailsResponse,
    VLRMatchLogsData,
    VLRMatchLogsResponse,
    VLRPlayerStat,
    VLRRound,
    VLRRoundEvent,
    VLRTeam,
)
from src.vlr import site
from src.vlr.logs_scraper import fetch_vlr_logs


class MatchNotFound(Exception):
    """vlr.gg has no such match, or no such played map in it."""


def _clock(t: Any) -> str:
    s = str(t or "").strip()
    return s if ":" in s else f"0:{int(float(s or 0)):02d}"


def logs_to_rounds(parsed: Dict[str, Any], team_names: List[str]) -> List[VLRRound]:
    """vlr.gg 2D Replay rounds -> VLRRound (winner by team name, kill/plant/defuse events)."""
    out: List[VLRRound] = []
    for r in parsed.get("rounds") or []:
        data = r.get("data") or {}
        roster = {str(pid): v for pid, v in (data.get("players") or {}).items()}
        name_of = {pid: (v[2] if len(v) > 2 else pid) for pid, v in roster.items()}
        feed = r.get("feed") or {}
        events: List[VLRRoundEvent] = []
        for i, ev in enumerate(data.get("events") or []):
            et = ev.get("type")
            by = name_of.get(str(ev.get("by")), "")
            if et == "kill":
                victim = ev.get("victim") or name_of.get(str(ev.get("vid")), "")
                weapon = (feed.get(i) or feed.get(str(i)) or {}).get("source", "")
                events.append(VLRRoundEvent(time=_clock(ev.get("t")), type="kill", killer=by, victim=victim, weapon=weapon))
            elif et in ("plant", "defuse"):
                events.append(VLRRoundEvent(time=_clock(ev.get("t")), type=et, killer=by))
        oc = r.get("outcome") or {}
        idx = oc.get("winner_idx")
        winner = team_names[idx - 1] if idx and idx - 1 < len(team_names) else ""
        out.append(
            VLRRound(
                round_number=int(r["n"]),
                winning_team=winner,
                win_type=oc.get("end_type") or "unknown",
                events=events,
            )
        )
    return out


class VLRClient:
    def __init__(self, cache_ttl_seconds: int = 300):
        self.cache_ttl_seconds = cache_ttl_seconds
        self._cache: Dict[str, Dict[str, Any]] = {}

    def _get_cache(self, key: str) -> Optional[Any]:
        entry = self._cache.get(key)
        if entry and time.time() - entry["timestamp"] < self.cache_ttl_seconds:
            return entry["data"]
        self._cache.pop(key, None)
        return None

    def _set_cache(self, key: str, data: Any) -> None:
        self._cache[key] = {"timestamp": time.time(), "data": data}

    async def get_match_details(self, match_id: str) -> VLRMatchDetailsResponse:
        key = f"details:{match_id}"
        cached = self._get_cache(key)
        if cached is not None:
            return cached
        if not str(match_id).isdigit():
            raise MatchNotFound(f"{match_id} is not a vlr.gg match id")
        m = await site.get_match(str(match_id))
        if len(m["teams"]) < 2:
            raise MatchNotFound(f"vlr.gg match {match_id} has no teams")
        s1, s2 = m.get("team1_score"), m.get("team2_score")
        teams = [
            VLRTeam(name=m["teams"][0], score=s1, is_winner=(s1 is not None and s2 is not None and s1 > s2)),
            VLRTeam(name=m["teams"][1], score=s2, is_winner=(s1 is not None and s2 is not None and s2 > s1)),
        ]
        maps = [
            VLRMapDetail(
                map_id=str(mp["index"]),
                name=mp["map"].title(),
                status="completed",
                stats=[VLRPlayerStat(**row) for row in mp["player_stats"].values()],
            )
            for mp in m["maps"]
        ]
        details = VLRMatchDetailsResponse(
            status="success",
            data=VLRMatchDetailsData(
                match_id=str(match_id),
                event={"name": m["event"], "series": m["series"], "id": m.get("event_id")},
                date=m.get("date"),
                status="completed",
                teams=teams,
                maps=maps,
            ),
        )
        self._set_cache(key, details)
        return details

    async def get_parsed_logs(self, match_id: str, game_id: str = "1") -> Optional[Dict[str, Any]]:
        """The raw parsed 2D Replay page for one played map (None when vlr.gg has none)."""
        details = await self.get_match_details(match_id)
        idx = int(game_id or 1)
        if idx < 1 or idx > len(details.data.maps):
            raise MatchNotFound(f"vlr.gg match {match_id} has no map {idx}")
        return await fetch_vlr_logs(str(match_id), details.data.maps[idx - 1].name.lower(), idx)

    async def get_match_logs(self, match_id: str, game_id: str = "1") -> VLRMatchLogsResponse:
        key = f"logs:{match_id}:{game_id}"
        cached = self._get_cache(key)
        if cached is not None:
            return cached
        details = await self.get_match_details(match_id)
        idx = int(game_id or 1)
        parsed = await self.get_parsed_logs(match_id, str(idx))
        names = [t.name for t in details.data.teams]
        logs = VLRMatchLogsResponse(
            status="success",
            data=VLRMatchLogsData(
                match_id=str(match_id),
                game_id=str(idx),
                map=details.data.maps[idx - 1].name,
                teams=[VLRTeam(name=n) for n in names],
                rounds=logs_to_rounds(parsed, names) if parsed else [],
            ),
        )
        self._set_cache(key, logs)
        return logs
