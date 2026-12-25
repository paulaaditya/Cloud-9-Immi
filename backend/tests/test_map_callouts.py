import json
from pathlib import Path

from src.analytics.map_callouts import (
    SUPPORTED_MAPS,
    annotate_replay_callouts,
    callout_at_point,
    callout_at_radar,
    map_callouts_for,
    to_radar_uv,
)

VLR_LOGS_DIR = Path(__file__).resolve().parents[1] / ".vlr-cache" / "logs"


def test_all_13_maps_have_verified_callouts_with_sites_and_spawns():
    assert len(SUPPORTED_MAPS) == 13
    for map_name in SUPPORTED_MAPS:
        rows = map_callouts_for(map_name)
        assert len(rows) >= 12, f"{map_name} missing callouts"
        supers = {r["super_region"] for r in rows}
        names = {r["name"] for r in rows}
        assert "A" in supers and "B" in supers, f"{map_name} missing A/B sites"
        assert "A Site" in names and "B Site" in names
        if map_name in ("haven", "lotus"):
            assert "C Site" in names
        assert any("Defender" in s for s in supers)
        assert any("Attacker" in s for s in supers)
        for row in rows:
            assert 0.0 <= row["u"] <= 1.0
            assert 0.0 <= row["v"] <= 1.0


def test_to_radar_uv_handles_world_and_minimap_for_corrode_and_summit():
    # Corrode GRID bounds and A Site plant (3907.5, -2240.8) -> A Site (~0.36, 0.21)
    corrode_bounds = {"min": {"x": -6000.0, "y": -7100.0}, "max": {"x": 6000.0, "y": 6500.0}}
    cu, cv = to_radar_uv("corrode", 3907.5, -2240.8, coord_space="world", bounds=corrode_bounds)
    assert 0.28 <= cu <= 0.45 and 0.12 <= cv <= 0.28
    assert callout_at_radar("corrode", cu, cv)["name"] == "A Site"

    # Summit VLR minimap A Site plant vs B Site plant
    assert callout_at_point("summit", 103.0, 355.0, coord_space="minimap")["name"] == "A Site"
    assert callout_at_point("summit", 896.0, 446.0, coord_space="minimap")["name"] == "B Site"

    # Summit GRID bounds B Site plant (nx~0.583, ny~1.138)
    summit_bounds = {"min": {"x": 300.0, "y": -50.0}, "max": {"x": 12700.0, "y": 10250.0}}
    bx = 300.0 + 0.583 * 12400.0
    by = -50.0 + 1.138 * 10300.0
    assert callout_at_point("summit", bx, by, coord_space="world", bounds=summit_bounds)["name"] == "B Site"


def test_pearl_b_site_edge_and_breeze_cached_plant_resolve_to_sites():
    # Pearl B Site bottom edge (0.176, 0.448) must resolve to B Site, not B Ramp
    assert callout_at_radar("pearl", 0.176, 0.448)["name"] == "B Site"

    # Breeze R6 plant from vlr.gg cache (729749) -> A Site
    cache_file = next(
        (p for p in (VLR_LOGS_DIR / "729749__1.json", VLR_LOGS_DIR / "729749_breeze_1.json") if p.exists()),
        None,
    )
    assert cache_file is not None, "Expected cached 729749 breeze log in .vlr-cache/logs/"
    data = json.loads(cache_file.read_text(encoding="utf-8"))
    assert data.get("map") == "breeze"
    r6 = next(r for r in data["rounds"] if r["n"] == 6)
    plant = next(ev for ev in r6["data"]["events"] if ev["type"] == "plant")
    resolved = callout_at_point("breeze", plant["pos"][0], plant["pos"][1], coord_space="minimap")
    assert resolved["name"] == "A Site"


def test_annotate_replay_callouts_enriches_kills_events_spike_casts_and_frames():
    replay = {
        "series_id": "2775984",
        "game_id": "1",
        "map": "ascent",
        "coord_space": "world",
        "bounds": {"min": {"x": -4850.0, "y": -11100.0}, "max": {"x": 7550.0, "y": 2200.0}},
        "rounds": [
            {
                "n": 1,
                "plant": {"t": 28.0, "pid": "p1", "tid": "T1", "x": 5591.7, "y": -7208.8},
                "defuse": None,
                "kills": [
                    {
                        "t": 16.0,
                        "kid": "p1",
                        "vid": "p2",
                        "kx": 5500.0,
                        "ky": -4000.0,
                        "vx": 5591.7,
                        "vy": -7208.8,
                    }
                ],
                "events": [
                    {
                        "idx": 0,
                        "t": 16.0,
                        "type": "kill",
                        "by": "p1",
                        "vid": "p2",
                        "kx": 5500.0,
                        "ky": -4000.0,
                        "vx": 5591.7,
                        "vy": -7208.8,
                    },
                    {"idx": 1, "t": 28.0, "type": "plant", "by": "p1", "x": 5591.7, "y": -7208.8},
                ],
                "spike": [{"t": 28.0, "type": "plant", "pid": "p1", "x": 5591.7, "y": -7208.8}],
                "casts": [{"t": 10.0, "pid": "p1", "ability": "recon-bolt", "cat": "recon", "x": 5500.0, "y": -4000.0}],
                "frames": [{"t": 28.0, "p": {"p1": [5591.7, -7208.8]}}],
            }
        ],
    }

    out = annotate_replay_callouts(replay)
    assert len(out["callouts"]) >= 12
    r1 = out["rounds"][0]
    assert r1["plant"]["loc"] == "A Site"
    assert r1["plant"]["site"] == "A Site"
    assert r1["kills"][0]["victim_loc"] == "A Site"
    assert r1["kills"][0]["killer_loc"] is not None
    assert r1["events"][0]["loc"] == "A Site"
    assert r1["events"][0]["from_loc"] is not None
    assert r1["events"][1]["loc"] == "A Site"
    assert r1["spike"][0]["loc"] == "A Site"
    assert r1["spike"][0]["site"] == "A Site"
    assert r1["casts"][0]["loc"] is not None
    assert r1["frames"][0]["locs"]["p1"] == "A Site"
