"""Canonical 13-map VALORANT callout lookup in unified [0, 1]^2 0-degree radar space."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

_HERE = Path(__file__).resolve().parent
_FRONTEND_LIB = _HERE.parents[2] / "frontend" / "src" / "lib"

VLR_MINIMAP_SIZE = 1024.0
SUPPORTED_MAPS = (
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

# Verified world-space calibrations for corrode & summit matching valorant-api displayicon.png.
_SCOUT_OVERRIDES: Dict[str, Dict[str, Any]] = {
    "corrode": {
        "swap": True,
        "flipX": False,
        "flipY": True,
        "box": [0.05, 0.05, 0.93, 0.95],
        "bounds": {"minX": -6000.0, "maxX": 6000.0, "minY": -7100.0, "maxY": 6500.0},
    },
    "summit": {
        "swap": True,
        "flipX": False,
        "flipY": True,
        "box": [0.00, 0.05, 0.77, 0.92],
        "bounds": {"minX": 300.0, "maxX": 12700.0, "minY": -50.0, "maxY": 10250.0},
    },
}


@lru_cache(maxsize=1)
def _load_callouts() -> Dict[str, List[Dict[str, Any]]]:
    path = _HERE / "map_callouts_data.json"
    return json.loads(path.read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def _load_vlr_fit() -> Dict[str, Dict[str, Any]]:
    path = _FRONTEND_LIB / "vlrMinimap.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


@lru_cache(maxsize=1)
def _load_scout_cal() -> Dict[str, Dict[str, Any]]:
    path = _FRONTEND_LIB / "scoutMaps.json"
    base = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    return {**base, **_SCOUT_OVERRIDES}


def _norm_map(map_name: Optional[str]) -> str:
    return (map_name or "").strip().lower()


def map_callouts_for(map_name: Optional[str]) -> List[Dict[str, Any]]:
    key = _norm_map(map_name)
    return list(_load_callouts().get(key, []))


def _extract_bounds(bounds: Optional[Dict[str, Any]], cal: Optional[Dict[str, Any]]) -> Optional[Tuple[float, float, float, float]]:
    if isinstance(bounds, dict):
        if "min" in bounds and "max" in bounds:
            mn, mx = bounds["min"], bounds["max"]
            return float(mn["x"]), float(mn["y"]), float(mx["x"]), float(mx["y"])
        if "minX" in bounds and "maxX" in bounds:
            return float(bounds["minX"]), float(bounds["minY"]), float(bounds["maxX"]), float(bounds["maxY"])
    if cal and "bounds" in cal:
        cb = cal["bounds"]
        return float(cb["minX"]), float(cb["minY"]), float(cb["maxX"]), float(cb["maxY"])
    return None


def to_radar_uv(
    map_name: Optional[str],
    x: Optional[float],
    y: Optional[float],
    coord_space: str = "world",
    bounds: Optional[Dict[str, Any]] = None,
) -> Optional[Tuple[float, float]]:
    if x is None or y is None:
        return None
    key = _norm_map(map_name)
    fx, fy = float(x), float(y)
    if coord_space == "minimap":
        u = fx / VLR_MINIMAP_SIZE
        v = fy / VLR_MINIMAP_SIZE
        fit = _load_vlr_fit().get(key)
        if fit:
            orient = int(fit.get("orient", 0))
            if orient & 4:
                u, v = v, u
            if orient & 1:
                u = 1.0 - u
            if orient & 2:
                v = 1.0 - v
            u = u * float(fit["sx"]) + float(fit["ox"])
            v = v * float(fit["sy"]) + float(fit["oy"])
        return u, v

    cal = _load_scout_cal().get(key)
    b = _extract_bounds(bounds, cal)
    if not b:
        return None
    min_x, min_y, max_x, max_y = b
    w, h = max_x - min_x, max_y - min_y
    if not w or not h:
        return None
    u = (fx - min_x) / w
    v = (fy - min_y) / h
    if cal:
        if cal.get("swap"):
            u, v = v, u
        if cal.get("flipX"):
            u = 1.0 - u
        if cal.get("flipY"):
            v = 1.0 - v
        x0, y0, x1, y1 = cal["box"]
        u = float(x0) + u * (float(x1) - float(x0))
        v = float(y0) + v * (float(y1) - float(y0))
    return u, v


def callout_at_radar(map_name: Optional[str], u: float, v: float) -> Optional[Dict[str, Any]]:
    rows = _load_callouts().get(_norm_map(map_name))
    if not rows:
        return None
    best = min(rows, key=lambda r: (float(r["u"]) - u) ** 2 + (float(r["v"]) - v) ** 2)
    return {
        "name": best["name"],
        "super_region": best["super_region"],
        "u": float(best["u"]),
        "v": float(best["v"]),
    }


def callout_at_point(
    map_name: Optional[str],
    x: Optional[float],
    y: Optional[float],
    coord_space: str = "world",
    bounds: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    uv = to_radar_uv(map_name, x, y, coord_space=coord_space, bounds=bounds)
    if uv is None:
        return None
    return callout_at_radar(map_name, uv[0], uv[1])


def _loc_name(
    map_name: str,
    x: Optional[float],
    y: Optional[float],
    coord_space: str,
    bounds: Optional[Dict[str, Any]],
) -> Optional[str]:
    hit = callout_at_point(map_name, x, y, coord_space=coord_space, bounds=bounds)
    return hit["name"] if hit else None


def annotate_replay_callouts(replay: Dict[str, Any]) -> Dict[str, Any]:
    """Enrich kills, events, plant/defuse, spike, casts, and frames with map callout names."""
    map_name = _norm_map(replay.get("map"))
    coord_space = replay.get("coord_space") or "world"
    bounds = replay.get("bounds")
    callouts = map_callouts_for(map_name)
    if not callouts:
        return {**replay, "callouts": []}

    new_rounds: List[Dict[str, Any]] = []
    for rnd in replay.get("rounds") or []:
        r = dict(rnd)
        plant = r.get("plant")
        if isinstance(plant, dict):
            ploc = _loc_name(map_name, plant.get("x"), plant.get("y"), coord_space, bounds)
            r["plant"] = {**plant, **({"loc": ploc, "site": ploc} if ploc else {})}

        defuse = r.get("defuse")
        if isinstance(defuse, dict):
            dloc = _loc_name(map_name, defuse.get("x"), defuse.get("y"), coord_space, bounds)
            r["defuse"] = {**defuse, **({"loc": dloc} if dloc else {})}

        new_kills = []
        for k in r.get("kills") or []:
            kloc = _loc_name(map_name, k.get("kx"), k.get("ky"), coord_space, bounds)
            vloc = _loc_name(map_name, k.get("vx"), k.get("vy"), coord_space, bounds)
            new_kills.append(
                {
                    **k,
                    **({"killer_loc": kloc} if kloc else {}),
                    **({"victim_loc": vloc} if vloc else {}),
                }
            )
        r["kills"] = new_kills

        new_events = []
        for ev in r.get("events") or []:
            etype = ev.get("type")
            if etype == "kill":
                floc = _loc_name(map_name, ev.get("kx"), ev.get("ky"), coord_space, bounds)
                vloc = _loc_name(map_name, ev.get("vx"), ev.get("vy"), coord_space, bounds)
                new_events.append(
                    {
                        **ev,
                        **({"from_loc": floc} if floc else {}),
                        **({"loc": vloc} if vloc else {}),
                    }
                )
            else:
                eloc = _loc_name(map_name, ev.get("x"), ev.get("y"), coord_space, bounds)
                new_events.append({**ev, **({"loc": eloc} if eloc else {})})
        r["events"] = new_events

        new_spike = []
        for sp in r.get("spike") or []:
            sloc = _loc_name(map_name, sp.get("x"), sp.get("y"), coord_space, bounds)
            extra = {"loc": sloc} if sloc else {}
            if sloc and sp.get("type") in ("plant", "defuse", "explode"):
                extra["site"] = sloc
            new_spike.append({**sp, **extra})
        r["spike"] = new_spike

        new_casts = []
        for c in r.get("casts") or []:
            cloc = _loc_name(map_name, c.get("x"), c.get("y"), coord_space, bounds)
            new_casts.append({**c, **({"loc": cloc} if cloc else {})})
        r["casts"] = new_casts

        new_frames = []
        for fr in r.get("frames") or []:
            locs: Dict[str, str] = {}
            for pid, xy in (fr.get("p") or {}).items():
                if isinstance(xy, (list, tuple)) and len(xy) >= 2:
                    pname = _loc_name(map_name, xy[0], xy[1], coord_space, bounds)
                    if pname:
                        locs[str(pid)] = pname
            new_frames.append({**fr, **({"locs": locs} if locs else {})})
        r["frames"] = new_frames

        new_rounds.append(r)

    return {**replay, "callouts": callouts, "rounds": new_rounds}
