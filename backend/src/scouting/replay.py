"""2D replay data for one game: every round's player positions over time, kills, plants and utility.

The scouting cache keeps only a few position snapshots per round. A replay needs a denser track, so this module
makes one extra pass over a single series and reads the positions that GRID attaches to many event types
(ability casts, damage, kills, item pickups, clock ticks). Positions appear when something happens, so the track is
dense in fights and sparse in quiet stretches; the viewer interpolates between frames. The result is cached per
series on disk (git-ignored) and combined with the facts already in the scouting cache.
"""

import io
import json
from collections import Counter
from typing import Any, Dict, List, Optional, Tuple

import zstandard

from src.analytics.map_callouts import annotate_replay_callouts
from src.data.streamer import _resolve_events_path, load_ability_supplement
from src.scouting.catalog import clean_team_name, load_catalog
from src.scouting.extractor import MAX_ROUND_SECONDS, _find_game, _secs
from src.scouting.store import CACHE_VERSION, cache_dir, get_series
from src.scouting.taxonomy import category_of

POSITION_EVENTS = (
    "player-used-ability",
    "player-damaged-player",
    "player-killed-player",
    "game-set-gameClock",
    "player-pickedUp-item",
    "player-dropped-item",
)
EXTRA_EVENTS = (
    "player-selfdamaged-player",
    "player-teamdamaged-player",
    "player-revived-player",
    "player-selfrevived-player",
    "player-completed-plantBomb",
    "player-completed-beginDefuseBomb",
    "player-completed-stopDefuseBomb",
    "player-completed-defuseBomb",
    "player-completed-explodeBomb",
)
STRUCTURE_EVENTS = (
    "series-started-game",
    "series-!started-game",
    "game-started-round",
    "game-!started-round",
    "round-started-freezetime",
    "round-ended-freezetime",
)
_WANTED = POSITION_EVENTS + EXTRA_EVENTS + STRUCTURE_EVENTS
BUCKET_SECONDS = 0.5  # frames closer than this are merged (the later one wins)
SHOT_MERGE_SECONDS = 0.4  # repeated hits from the same attacker on the same target within this are one shot
REPLAY_CACHE_REV = "r3"


def _iter_lines(path):
    with open(path, "rb") as fh:
        with zstandard.ZstdDecompressor().stream_reader(fh) as reader:
            for line in io.TextIOWrapper(reader, encoding="utf-8"):
                if any(w in line for w in _WANTED):
                    yield json.loads(line)


def _positions(game: Dict[str, Any]) -> Dict[str, List[int]]:
    out: Dict[str, List[int]] = {}
    for tm in game.get("teams") or []:
        for p in tm.get("players") or []:
            pos = p.get("position") or {}
            x, y = pos.get("x"), pos.get("y")
            if x is not None and y is not None:
                out[str(p.get("id"))] = [int(round(x)), int(round(y))]
    return out


def _pos_xy(entity: Optional[Dict[str, Any]]) -> Tuple[Optional[float], Optional[float]]:
    if not isinstance(entity, dict):
        return None, None
    st = entity.get("state") or {}
    pos = st.get("position") or entity.get("position") or {}
    x, y = pos.get("x"), pos.get("y")
    if x is None or y is None:
        return None, None
    return round(float(x), 1), round(float(y), 1)


def _extract_hp_delta(event: Dict[str, Any]) -> Optional[int]:
    sd = ((event.get("target") or {}).get("stateDelta")) or {}
    rnd = sd.get("round") or sd.get("game") or {}
    if isinstance(rnd, dict) and rnd.get("currentHealth") is not None:
        try:
            return int(round(float(rnd["currentHealth"])))
        except (TypeError, ValueError):
            return None
    if isinstance(rnd, dict) and rnd.get("damageTaken") is not None:
        try:
            return -int(round(float(rnd["damageTaken"])))
        except (TypeError, ValueError):
            return None
    return None


def _player_meta(game: Dict[str, Any]) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for tm in game.get("teams") or []:
        for p in tm.get("players") or []:
            pid = str(p.get("id"))
            if pid == "None":
                continue
            hp = p.get("currentHealth")
            armor = p.get("currentArmor")
            ult = p.get("ultimatePoints")
            abilities = [
                str(a.get("id"))
                for a in (p.get("abilities") or [])
                if isinstance(a, dict) and a.get("id")
            ]
            out[pid] = {
                "hp": int(hp) if hp is not None else 100,
                "armor": int(armor) if armor is not None else 0,
                "ult": int(ult) if ult is not None else 0,
                "abilities": abilities,
            }
    return out


def extract_frames(series_id: str) -> Dict[str, Dict[int, Dict[str, Any]]]:
    """game_id -> round number -> rich replay track (frames, shots, aims, casts, hp_events, spike, defuse, player_meta).

    Times are seconds relative to `round-ended-freezetime` (t=0 barrier drop). Buy-phase ability casts carry
    negative `t` and `phase: "buy"` so defender setups (trips, turrets, walls, stars) are preserved.
    """
    path = _resolve_events_path(series_id)
    if not path.is_file():
        raise FileNotFoundError(f"Series event file not found for series ID: {series_id}")
    try:
        supplements = load_ability_supplement(series_id)
    except FileNotFoundError:
        supplements = {}
    buckets: Dict[str, Dict[int, Dict[str, Any]]] = {}
    rounds_in: Dict[str, int] = {}
    t0: Optional[str] = None
    active: Optional[str] = None

    def fresh() -> Dict[str, Any]:
        return {
            "f": {},
            "s": [],
            "a": [],
            "casts_buy_raw": [],
            "casts_live": [],
            "hp_cur": {},
            "hp_events": [],
            "spike_raw": [],
            "defuse_raw": None,
            "end_kind": None,
            "player_meta": {},
            "plant_xy": None,
        }

    def record_cast(rb: Dict[str, Any], e: Dict[str, Any], at: str, phase: str, t_val: Optional[float]) -> None:
        actor = e.get("actor") or {}
        st = actor.get("state") or {}
        ability = str((e.get("target") or {}).get("id") or "")
        sup = supplements.get(e.get("id", ""))
        x = y = z = None
        dx = dy = None
        quality = None
        if sup:
            quality = sup.get("quality")
            ip = sup.get("interpolated")
            if isinstance(ip, dict):
                pos = ip.get("position")
                if isinstance(pos, dict):
                    x, y, z = pos.get("x"), pos.get("y"), pos.get("z")
                view = ip.get("view")
                if isinstance(view, dict) and view.get("x") is not None and view.get("y") is not None:
                    dx = round(float(view["x"]), 3)
                    dy = round(float(view["y"]), 3)
        if x is None or y is None:
            x, y = _pos_xy(actor)
            quality = quality or "grid-2d"
        if x is None or y is None:
            return
        entry: Dict[str, Any] = {
            "t": round(t_val, 2) if t_val is not None else 0.0,
            "pid": str(actor.get("id")),
            "tid": str(st.get("teamId")) if st.get("teamId") is not None else None,
            "side": st.get("side"),
            "ability": ability,
            "cat": category_of(ability),
            "phase": phase,
            "slot": (sup or {}).get("slot"),
            "x": round(float(x), 1),
            "y": round(float(y), 1),
            "z": None if z is None else round(float(z), 1),
            "dx": dx,
            "dy": dy,
            "q": quality,
        }
        if phase == "buy":
            rb["casts_buy_raw"].append((at, entry))
        else:
            rb["casts_live"].append(entry)
            if dx is not None and dy is not None and t_val is not None:
                rb["a"].append({"t": round(t_val, 2), "pid": entry["pid"], "dx": dx, "dy": dy})

    for env in _iter_lines(path):
        at = env.get("occurredAt", "")
        for e in env.get("events", []):
            et = e.get("type", "")
            if et == "series-started-game":
                active = str((e.get("target") or {}).get("id") or len(buckets) + 1)
                buckets[active] = {}
                rounds_in[active] = 0
                t0 = None
            elif et == "series-!started-game":
                gid = str((e.get("target") or {}).get("id"))
                buckets.pop(gid, None)
                rounds_in.pop(gid, None)
                if active == gid:
                    active = None
            elif active is None or active not in buckets:
                continue
            elif et == "game-started-round":
                rounds_in[active] += 1
                buckets[active][rounds_in[active]] = fresh()
                t0 = None
            elif et == "game-!started-round":
                buckets[active].pop(rounds_in[active], None)
                rounds_in[active] = max(0, rounds_in[active] - 1)
                t0 = None
            elif et == "round-ended-freezetime":
                t0 = at
                rb = buckets[active].get(rounds_in[active])
                if rb is not None:
                    game = _find_game(e.get("seriesState") or {}, active)
                    if game:
                        pos = _positions(game)
                        if pos:
                            rb["f"][0] = (0.0, pos)
                        meta = _player_meta(game)
                        rb["player_meta"] = meta
                        for pid, info in meta.items():
                            rb["hp_cur"][pid] = (info["hp"], info["armor"])
                            rb["hp_events"].append(
                                {"t": 0.0, "pid": pid, "hp": info["hp"], "armor": info["armor"]}
                            )
            elif rounds_in[active] not in buckets[active]:
                continue
            else:
                rb = buckets[active][rounds_in[active]]
                if not t0:
                    if et == "player-used-ability":
                        record_cast(rb, e, at, "buy", None)
                    elif et in ("player-pickedUp-item", "player-dropped-item"):
                        item_id = ((e.get("target") or {}).get("id") or "").lower()
                        if item_id == "spike":
                            px, py = _pos_xy(e.get("actor"))
                            rb["spike_raw"].append(
                                (at, {"type": "pickup" if et == "player-pickedUp-item" else "drop", "pid": str((e.get("actor") or {}).get("id")), "x": px, "y": py})
                            )
                    continue

                t = _secs(at, t0)
                if t < 0 or t > MAX_ROUND_SECONDS:
                    continue
                t_r = round(t, 2)

                if et in POSITION_EVENTS:
                    game = _find_game(e.get("seriesState") or {}, active)
                    pos = _positions(game) if game else {}
                    if pos:
                        rb["f"][int(t / BUCKET_SECONDS)] = (t_r, pos)
                    if et == "player-damaged-player":
                        aid = str((e.get("actor") or {}).get("id"))
                        vid = str((e.get("target") or {}).get("id"))
                        if aid != "None" and vid != "None":
                            rb["s"].append({"t": t_r, "a": aid, "v": vid})
                        delta = _extract_hp_delta(e)
                        if delta is not None and vid != "None":
                            cur_hp, cur_armor = rb["hp_cur"].get(vid, (100, 0))
                            next_hp = max(0, min(150, cur_hp + delta))
                            rb["hp_cur"][vid] = (next_hp, cur_armor)
                            rb["hp_events"].append({"t": t_r, "pid": vid, "hp": next_hp, "armor": cur_armor})
                    elif et == "player-used-ability":
                        record_cast(rb, e, at, "live", t_r)
                    elif et in ("player-pickedUp-item", "player-dropped-item"):
                        item_id = ((e.get("target") or {}).get("id") or "").lower()
                        if item_id == "spike":
                            px, py = _pos_xy(e.get("actor"))
                            rb["spike_raw"].append(
                                (at, {"type": "pickup" if et == "player-pickedUp-item" else "drop", "pid": str((e.get("actor") or {}).get("id")), "x": px, "y": py})
                            )
                    elif et == "player-killed-player":
                        vid = str((e.get("target") or {}).get("id"))
                        if vid != "None":
                            rb["hp_cur"][vid] = (0, 0)
                            rb["hp_events"].append({"t": t_r, "pid": vid, "hp": 0, "armor": 0})
                elif et in ("player-selfdamaged-player", "player-teamdamaged-player"):
                    vid = str((e.get("target") or {}).get("id"))
                    delta = _extract_hp_delta(e)
                    if delta is not None and vid != "None":
                        cur_hp, cur_armor = rb["hp_cur"].get(vid, (100, 0))
                        next_hp = max(0, min(150, cur_hp + delta))
                        rb["hp_cur"][vid] = (next_hp, cur_armor)
                        rb["hp_events"].append({"t": t_r, "pid": vid, "hp": next_hp, "armor": cur_armor})
                elif et in ("player-revived-player", "player-selfrevived-player"):
                    vid = str((e.get("target") or {}).get("id"))
                    if vid != "None":
                        rb["hp_cur"][vid] = (100, 0)
                        rb["hp_events"].append({"t": t_r, "pid": vid, "hp": 100, "armor": 0})
                elif et == "player-completed-plantBomb":
                    pid = str((e.get("actor") or {}).get("id"))
                    px, py = _pos_xy(e.get("actor"))
                    if px is not None and py is not None:
                        rb["plant_xy"] = (px, py)
                    rb["spike_raw"].append((at, {"type": "plant", "pid": pid, "x": px, "y": py}))
                elif et == "player-completed-beginDefuseBomb":
                    pid = str((e.get("actor") or {}).get("id"))
                    px, py = _pos_xy(e.get("actor"))
                    rb["spike_raw"].append((at, {"type": "defuse_start", "pid": pid, "x": px, "y": py}))
                elif et == "player-completed-stopDefuseBomb":
                    pid = str((e.get("actor") or {}).get("id"))
                    px, py = _pos_xy(e.get("actor"))
                    rb["spike_raw"].append((at, {"type": "defuse_stop", "pid": pid, "x": px, "y": py}))
                elif et == "player-completed-defuseBomb":
                    pid = str((e.get("actor") or {}).get("id"))
                    st = (e.get("actor") or {}).get("state") or {}
                    px, py = _pos_xy(e.get("actor"))
                    if px is None and rb["plant_xy"] is not None:
                        px, py = rb["plant_xy"]
                    rb["defuse_raw"] = {"t": t_r, "pid": pid, "tid": str(st.get("teamId")) if st.get("teamId") else None, "x": px, "y": py}
                    rb["end_kind"] = "defuse"
                    rb["spike_raw"].append((at, {"type": "defuse", "pid": pid, "x": px, "y": py}))
                elif et == "player-completed-explodeBomb":
                    px, py = rb["plant_xy"] if rb["plant_xy"] is not None else (None, None)
                    rb["end_kind"] = "detonation"
                    rb["spike_raw"].append((at, {"type": "explode", "pid": None, "x": px, "y": py}))

    # Finalize buy-phase timestamps relative to t0 (using each round's first frame / t0 from get_series in build_replay).
    out: Dict[str, Dict[int, Dict[str, Any]]] = {}
    for gid, rounds in buckets.items():
        out[gid] = {}
        for n, b in rounds.items():
            # Store raw ISO timestamps on buy casts and spike_raw so build_replay computes exact t relative to r["t0"].
            buy_casts = [{"_at": at_iso, **entry} for at_iso, entry in b["casts_buy_raw"]]
            spike_raw = [{"_at": at_iso, **entry} for at_iso, entry in b["spike_raw"]]
            out[gid][n] = {
                "frames": [{"t": t, "p": p} for _, (t, p) in sorted(b["f"].items())],
                "shots": merge_shots(b["s"]),
                "aims": sorted(b["a"], key=lambda x: x["t"]),
                "casts": sorted(b["casts_live"], key=lambda x: x["t"]),
                "buy_casts": buy_casts,
                "hp_events": sorted(b["hp_events"], key=lambda x: x["t"]),
                "spike_raw": spike_raw,
                "defuse": b["defuse_raw"],
                "end_kind": b["end_kind"],
                "player_meta": b["player_meta"],
            }
    return out


def merge_shots(shots: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Collapse a burst of hits from one attacker on one target into a single shot."""
    out: List[Dict[str, Any]] = []
    last: Dict[Tuple[str, str], float] = {}
    for s in sorted(shots, key=lambda x: x["t"]):
        key = (s["a"], s["v"])
        if key in last and s["t"] - last[key] <= SHOT_MERGE_SECONDS:
            last[key] = s["t"]
            continue
        last[key] = s["t"]
        out.append(s)
    return out


def _frames_path(series_id: str):
    d = cache_dir() / "replay"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{series_id}.v{CACHE_VERSION}.{REPLAY_CACHE_REV}.json"


def get_frames(series_id: str) -> Dict[str, Dict[int, Dict[str, Any]]]:
    p = _frames_path(series_id)
    if p.exists():
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            return {g: {int(n): f for n, f in rs.items()} for g, rs in raw.items()}
        except (OSError, ValueError):
            pass
    frames = extract_frames(series_id)
    try:
        p.write_text(json.dumps(frames, separators=(",", ":")), encoding="utf-8")
    except OSError:
        pass
    return frames


def round_end(rnd: Dict[str, Any]) -> Dict[str, Any]:
    """How the round probably ended, inferred from the plant, the winner and who was killed.

    The feed's round-end reason is not kept, so this is an inference: it can only tell elimination from
    spike (detonation or defuse) and from time running out.
    """
    sides = rnd.get("sides") or {}
    attackers = {t for t, s in sides.items() if s == "attacker"}
    defenders = {t for t, s in sides.items() if s == "defender"}
    winner = rnd.get("winner")
    dead = {tid: len({k["vid"] for k in rnd.get("kills", []) if k.get("vtid") == tid}) for tid in sides}
    all_att_dead = any(dead.get(t, 0) >= 5 for t in attackers)
    all_def_dead = any(dead.get(t, 0) >= 5 for t in defenders)
    plant = rnd.get("plant")
    if winner in attackers:
        kind = "elimination" if all_def_dead else ("detonation" if plant else "elimination")
    elif winner in defenders:
        if all_att_dead:
            kind = "elimination"
        else:
            kind = "defuse" if plant else "time"
    else:
        kind = "unknown"
    return {"type": kind, "inferred": True}


def game_duration(rnd: Dict[str, Any], frames: List[Dict[str, Any]]) -> float:
    ends = [k["t"] for k in rnd.get("kills", [])] + [f["t"] for f in frames]
    if rnd.get("plant"):
        ends.append(rnd["plant"]["t"])
    return round(max(ends), 1) if ends else 0.0


def build_replay(series_id: str, game_id: str) -> Optional[Dict[str, Any]]:
    data = get_series(series_id)
    if not data:
        return None
    game = next((g for g in data["games"] if g["game_id"] == game_id), None)
    if game is None:
        return None
    frames_all = get_frames(series_id).get(game_id, {})
    cat = load_catalog()
    names: Dict[str, str] = {}
    for gi in cat.games.get(series_id, []):
        for tid, nm in zip(gi.team_ids, gi.team_names):
            names[tid] = clean_team_name(nm)
    rounds = []
    r1_t0 = game["rounds"][0].get("t0") if game["rounds"] else None
    for r in game["rounds"]:
        rd = frames_all.get(r["n"], {})
        fr = list(rd.get("frames", []))
        start = {
            p["id"]: [int(round(p["sx"])), int(round(p["sy"]))]
            for p in r["players"]
            if p.get("sx") is not None and p.get("sy") is not None
        }
        if start and (not fr or fr[0]["t"] > 0.5):
            fr.insert(0, {"t": 0.0, "p": start})  # where everyone stands when the round goes live
        dur = game_duration(r, fr)
        r_t0 = r.get("t0")
        r_start = r.get("start")
        offset_s = round(_secs(r_t0, r1_t0), 2) if (r1_t0 and r_t0) else None
        buy_duration_s: Optional[float] = None
        buy_start_offset_s: Optional[float] = None
        if r_t0 and r_start:
            raw_buy = round(max(0.0, _secs(r_t0, r_start)), 2)
            # Round 1's `start` can include pre-match lobby wait (5-10 min); omit if > 120s.
            if r["n"] > 1 or raw_buy <= 120.0:
                buy_duration_s = raw_buy
                if offset_s is not None:
                    buy_start_offset_s = round(offset_s - raw_buy, 2)
        player_meta = rd.get("player_meta") or {}
        buy_casts_out: List[Dict[str, Any]] = []
        for bc in rd.get("buy_casts") or []:
            entry = {k: v for k, v in bc.items() if k != "_at"}
            at_iso = bc.get("_at")
            if r_t0 and at_iso:
                try:
                    entry["t"] = round(min(0.0, _secs(at_iso, r_t0)), 2)
                except ValueError:
                    entry["t"] = 0.0
            else:
                entry["t"] = 0.0
            entry["phase"] = "buy"
            buy_casts_out.append(entry)

        live_casts_src = rd.get("casts")
        if live_casts_src:
            live_casts_out = [{**c, "phase": c.get("phase") or "live"} for c in live_casts_src]
        else:
            live_casts_out = [
                {
                    "t": c["t"],
                    "pid": c["pid"],
                    "ability": c["ability"],
                    "cat": c["cat"],
                    "phase": c.get("phase") or ("buy" if float(c.get("t", 0.0)) < 0 else "live"),
                    "slot": c.get("slot"),
                    "x": c["x"],
                    "y": c["y"],
                }
                for c in r["casts"]
            ]

        all_casts = sorted(buy_casts_out + live_casts_out, key=lambda c: float(c.get("t", 0.0)))

        spike_out: List[Dict[str, Any]] = []
        for sp in rd.get("spike_raw") or []:
            entry = {k: v for k, v in sp.items() if k != "_at"}
            at_iso = sp.get("_at")
            if r_t0 and at_iso:
                try:
                    entry["t"] = round(_secs(at_iso, r_t0), 2)
                except ValueError:
                    entry["t"] = 0.0
            else:
                entry["t"] = 0.0
            spike_out.append(entry)
        spike_out.sort(key=lambda s: float(s.get("t", 0.0)))
        if not spike_out and r.get("plant"):
            pl = r["plant"]
            spike_out.append({"t": pl["t"], "type": "plant", "pid": pl.get("pid"), "x": pl.get("x"), "y": pl.get("y")})

        end_kind = rd.get("end_kind")
        end_obj = {"type": end_kind, "inferred": False} if end_kind else round_end(r)

        players_out = []
        for p in r["players"]:
            pm = player_meta.get(str(p.get("id"))) or {}
            players_out.append(
                {
                    **{k: p.get(k) for k in ("id", "name", "tid", "side", "agent", "loadout", "money", "weapons", "op")},
                    "armor": pm.get("armor"),
                    "ult": pm.get("ult"),
                    "abilities": pm.get("abilities") or [],
                }
            )

        round_payload: Dict[str, Any] = {
            "n": r["n"],
            "sides": r["sides"],
            "winner": r["winner"],
            "end": end_obj,
            "duration": dur,
            "plant": r.get("plant"),
            "defuse": rd.get("defuse"),
            "players": players_out,
            "kills": r["kills"],
            "casts": all_casts,
            "frames": fr,
            "shots": rd.get("shots", []),
            "aims": rd.get("aims", []),
            "hp_events": rd.get("hp_events", []),
            "spike": spike_out,
        }
        if offset_s is not None:
            round_payload["offset_s"] = offset_s
            round_payload["end_offset_s"] = round(offset_s + dur, 2)
        if buy_duration_s is not None:
            round_payload["buy_duration_s"] = buy_duration_s
        if buy_start_offset_s is not None:
            round_payload["buy_start_offset_s"] = buy_start_offset_s
        rounds.append(round_payload)
    return annotate_replay_callouts({
        "series_id": series_id,
        "game_id": game_id,
        "map": game["map"],
        "bounds": game.get("bounds"),
        "teams": names,
        "rounds": rounds,
    })


def series_for_teams(team_ids: List[str], limit: int = 60) -> List[Dict[str, Any]]:
    cat = load_catalog()
    seen: Counter = Counter()
    out: List[Dict[str, Any]] = []
    for tid in team_ids:
        for sid in cat.team_series.get(tid, []):
            if seen[sid]:
                continue
            seen[sid] += 1
            info = cat.series.get(sid)
            if not info:
                continue
            games = [
                {
                    "game_id": g.game_id,
                    "number": g.game_number,
                    "map": g.map,
                    "winner": clean_team_name(dict(zip(g.team_ids, g.team_names)).get(g.winner_team_id or "", "")) or None,
                }
                for g in sorted(cat.games.get(sid, []), key=lambda g: g.game_number)
            ]
            out.append(
                {
                    "series_id": sid,
                    "date": info.scheduled_start,
                    "event": info.event,
                    "stage": info.stage,
                    "teams": info.teams,
                    "games": games,
                }
            )
    out.sort(key=lambda s: s["date"], reverse=True)
    return out[:limit]
