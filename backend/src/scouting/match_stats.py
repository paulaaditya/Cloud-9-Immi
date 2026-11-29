"""Real per-map scoreboard (ACS, K/D/A, KAST, ADR, HS%, FK/FD) from GRID telemetry.

The coach's own report is a 2026 demo twin, so its player stats don't describe the game shown in the
2D replay / VOD. For GRID-backed maps we rebuild the vlr.gg-style scoreboard from the feed itself:

- K, D, A, damage and headshots come from the player state GRID snapshots at every round end.
- ACS follows Riot's combat score: damage + 150/130/110/90/70 per kill (by enemies alive) + 25 per assist,
  averaged over rounds.
- KAST counts rounds with a kill, assist, survival, or a death traded within 5 s.
- FK/FD are the round's first kill / first death.
- HS% is head hits / all hits (head + body + leg), like vlr.gg.
"""

from __future__ import annotations

import io
import json
from typing import Any, Dict, List, Optional

import zstandard

from src.scouting.replay import _find_game, _resolve_events_path, _secs, cache_dir

TRADE_WINDOW_S = 5.0
KILL_POINTS = {5: 150, 4: 130, 3: 110, 2: 90, 1: 70}
ASSIST_POINTS = 25
_STAT_FIELDS = ("kills", "deaths", "killAssistsGiven", "damageDealt", "headshots", "hits")
CACHE_VERSION = 2


def _cache_path(series_id: str):
    d = cache_dir() / "match_stats"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{series_id}.v{CACHE_VERSION}.json"


def _player_rows(game: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for team in game.get("teams") or []:
        for p in team.get("players") or []:
            hits = sum(
                int(t.get("occurrenceCount") or 0)
                for t in p.get("damageDealtTargets") or []
                if (t.get("target") or {}).get("name") in ("head", "body", "leg")
            )
            row = {f: int(p.get(f) or 0) for f in _STAT_FIELDS if f != "hits"}
            out[str(p.get("id"))] = {
                "name": p.get("name"),
                "tid": str(team.get("id")),
                "agent": ((p.get("character") or {}).get("name")) or "",
                **row,
                "hits": hits,
            }
    return out


def _scan(series_id: str) -> Dict[str, Dict[str, Any]]:
    """game_id -> {teams: {tid: {name, score}}, rounds: [{players: {pid: delta}, kills: [...]}]}"""
    path = _resolve_events_path(series_id)
    games: Dict[str, Dict[str, Any]] = {}
    active: Optional[str] = None
    prev: Dict[str, Dict[str, Any]] = {}
    kills: List[Dict[str, Any]] = []
    t0: Optional[str] = None
    with open(path, "rb") as fh, zstandard.ZstdDecompressor().stream_reader(fh) as reader:
        for line in io.TextIOWrapper(reader, encoding="utf-8"):
            if not any(
                w in line
                for w in ("series-started-game", "game-started-round", "round-ended-freezetime", "player-killed-player", "game-ended-round")
            ):
                continue
            env = json.loads(line)
            at = env.get("occurredAt", "")
            for e in env.get("events", []):
                et = e.get("type", "")
                if et == "series-started-game":
                    active = str((e.get("target") or {}).get("id"))
                    games[active] = {"teams": {}, "rounds": []}
                    prev = {}
                elif active is None:
                    continue
                elif et == "game-started-round":
                    kills = []
                    t0 = None
                    game = _find_game(e.get("seriesState") or {}, active)
                    if game and not prev:
                        prev = _player_rows(game)
                elif et == "round-ended-freezetime":
                    t0 = at
                elif et == "player-killed-player":
                    kills.append(
                        {
                            "t": _secs(at, t0) if t0 else 0.0,
                            "k": str((e.get("actor") or {}).get("id")),
                            "v": str((e.get("target") or {}).get("id")),
                        }
                    )
                elif et == "game-ended-round":
                    game = _find_game(e.get("seriesState") or {}, active)
                    if not game:
                        continue
                    now = _player_rows(game)
                    delta = {
                        pid: {f: row[f] - (prev.get(pid) or {}).get(f, 0) for f in _STAT_FIELDS}
                        for pid, row in now.items()
                    }
                    games[active]["rounds"].append({"players": delta, "kills": sorted(kills, key=lambda k: k["t"])})
                    games[active]["players"] = {pid: {k: r[k] for k in ("name", "tid", "agent")} for pid, r in now.items()}
                    games[active]["teams"] = {
                        str(t.get("id")): {"name": t.get("name"), "score": int(t.get("score") or 0)}
                        for t in game.get("teams") or []
                    }
                    prev = now
    return games


def _scoreboard(g: Dict[str, Any]) -> Dict[str, Any]:
    players = g.get("players") or {}
    rounds = g.get("rounds") or []
    n = max(1, len(rounds))
    tid_of = {pid: p["tid"] for pid, p in players.items()}
    acc = {pid: {"cs": 0.0, "k": 0, "d": 0, "a": 0, "dmg": 0, "hs": 0, "hits": 0, "kast": 0, "fk": 0, "fd": 0} for pid in players}
    for rd in rounds:
        alive = {tid: sum(1 for p in tid_of.values() if p == tid) for tid in set(tid_of.values())}
        dead_at: Dict[str, float] = {}
        killer_of: Dict[str, str] = {}
        traded: set = set()
        for i, kl in enumerate(rd["kills"]):
            k, v = kl["k"], kl["v"]
            vt = tid_of.get(v)
            if k in acc and vt and tid_of.get(k) != vt:
                acc[k]["cs"] += KILL_POINTS.get(max(1, min(5, alive.get(vt, 1))), 70)
            if vt:
                alive[vt] = alive.get(vt, 1) - 1
            dead_at[v] = kl["t"]
            killer_of[v] = k
            if i == 0 and k in acc and v in acc:
                acc[k]["fk"] += 1
                acc[v]["fd"] += 1
            # this kill trades any teammate of the victim's killer... i.e. v killed a teammate of k recently
            for victim, t in dead_at.items():
                if killer_of.get(victim) == v and tid_of.get(victim) == tid_of.get(k) and kl["t"] - t <= TRADE_WINDOW_S:
                    traded.add(victim)
        for pid, dl in rd["players"].items():
            if pid not in acc:
                continue
            a = acc[pid]
            a["k"] += dl["kills"]
            a["d"] += dl["deaths"]
            a["a"] += dl["killAssistsGiven"]
            a["dmg"] += dl["damageDealt"]
            a["hs"] += dl["headshots"]
            a["hits"] += dl["hits"]
            a["cs"] += dl["damageDealt"] + ASSIST_POINTS * dl["killAssistsGiven"]
            if dl["kills"] > 0 or dl["killAssistsGiven"] > 0 or dl["deaths"] == 0 or pid in traded:
                a["kast"] += 1
    teams = g.get("teams") or {}
    stats: Dict[str, Dict[str, Any]] = {}
    for pid, p in players.items():
        a = acc[pid]
        stats[p["name"]] = {
            "player": p["name"],
            "team": (teams.get(p["tid"]) or {}).get("name") or "",
            "agent": p["agent"].title() if p["agent"] else "",
            "acs": round(a["cs"] / n),
            "k": a["k"],
            "d": a["d"],
            "a": a["a"],
            "kd_diff": a["k"] - a["d"],
            "kast": f"{round(100 * a['kast'] / n)}%",
            "adr": round(a["dmg"] / n),
            "hs_percent": f"{round(100 * a['hs'] / a['hits'])}%" if a["hits"] else "0%",
            "fk": a["fk"],
            "fd": a["fd"],
            "fk_fd_diff": a["fk"] - a["fd"],
        }
    return {
        "rounds": len(rounds),
        "score": {t["name"]: t["score"] for t in teams.values()},
        "player_stats": stats,
    }


def get_game_stats(series_id: str, game_id: str) -> Optional[Dict[str, Any]]:
    """Scoreboard for one GRID game: {rounds, score: {team: rounds won}, player_stats: {name: row}}."""
    p = _cache_path(series_id)
    data: Optional[Dict[str, Any]] = None
    if p.exists():
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = None
    if data is None:
        try:
            scanned = _scan(series_id)
        except FileNotFoundError:
            return None
        data = {gid: _scoreboard(g) for gid, g in scanned.items() if g.get("rounds")}
        try:
            p.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        except OSError:
            pass
    return data.get(str(game_id))
