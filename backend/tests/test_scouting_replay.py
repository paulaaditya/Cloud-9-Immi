"""2D replay data."""

import pytest
from fastapi.testclient import TestClient

from src.config import get_settings
from src.main import app
from src.scouting.catalog import load_catalog
from src.scouting.replay import build_replay, game_duration, round_end

A, D = "att", "def"


def rnd(winner, kills=(), plant=None):
    return {"sides": {A: "attacker", D: "defender"}, "winner": winner, "plant": plant,
            "kills": [{"t": 10 + i, "vid": f"{vt}{i}", "vtid": vt} for i, vt in enumerate(kills)]}


def test_round_end_is_inferred_from_plant_winner_and_deaths():
    assert round_end(rnd(A, [D] * 5))["type"] == "elimination"
    assert round_end(rnd(A, [D] * 2, plant={"t": 40}))["type"] == "detonation"
    assert round_end(rnd(D, [A] * 5, plant={"t": 40}))["type"] == "elimination"
    assert round_end(rnd(D, [A] * 2, plant={"t": 40}))["type"] == "defuse"
    assert round_end(rnd(D, [A] * 2))["type"] == "time"
    assert round_end(rnd(D, [A] * 2))["inferred"] is True
    assert round_end(rnd(None))["type"] == "unknown"


def test_game_duration_uses_the_latest_event():
    r = rnd(A, [D], plant={"t": 50})
    assert game_duration(r, [{"t": 62.5, "p": {}}]) == 62.5
    assert game_duration({"kills": [], "plant": None}, []) == 0.0


SERIES = "2819676"
needs_data = pytest.mark.skipif(
    not (get_settings().VAL_DIR / f"events_{SERIES}_grid.jsonl.zst").is_file(),
    reason="GRID dataset not available",
)


@needs_data
def test_replay_has_dense_ordered_frames_for_every_round():
    gid = load_catalog().games[SERIES][0].game_id
    rep = build_replay(SERIES, gid)
    assert rep["map"] and rep["bounds"] and rep["rounds"]
    assert sum(1 for r in rep["rounds"] if len(r["frames"]) >= 15) >= len(rep["rounds"]) * 0.8
    for r in rep["rounds"]:
        ts = [f["t"] for f in r["frames"]]
        assert ts == sorted(ts) and all(len(r["players"]) == 10 for _ in [0])
        if r["frames"]:
            assert r["frames"][0]["t"] <= 0.5 and len(r["frames"][0]["p"]) >= 8  # starts from the live-round positions
        assert r["end"]["type"] in ("elimination", "detonation", "defuse", "time", "unknown")


@needs_data
def test_replay_endpoints():
    c = TestClient(app)
    gid = load_catalog().games[SERIES][0].game_id
    ok = c.get(f"/api/v1/scout/series/{SERIES}/games/{gid}/replay")
    assert ok.status_code == 200 and ok.json()["rounds"]
    assert c.get(f"/api/v1/scout/series/{SERIES}/games/nope/replay").status_code == 404
    lst = c.get("/api/v1/scout/teams/Cloud9/series?limit=5")
    assert lst.status_code == 200 and lst.json() and lst.json()[0]["games"]


def test_build_replay_emits_grid_offset_s_and_buy_duration_s_from_cached_timestamps():
    from unittest.mock import patch

    fake_series = {
        "series_id": "999111",
        "games": [
            {
                "game_id": "g1",
                "map": "ascent",
                "bounds": {"min": {"x": 0, "y": 0}, "max": {"x": 1000, "y": 1000}},
                "rounds": [
                    {
                        "n": 1,
                        "start": "2025-04-24T23:05:25.798Z",
                        "t0": "2025-04-24T23:14:59.761Z",
                        "sides": {"t1": "attacker", "t2": "defender"},
                        "winner": "t1",
                        "plant": None,
                        "players": [{"id": "p1", "name": "OXY", "tid": "t1", "side": "attacker", "agent": "jett", "sx": 100, "sy": 100}],
                        "kills": [{"t": 20.0, "kid": "p1", "vid": "p2", "ktid": "t1", "vtid": "t2"}],
                        "casts": [],
                    },
                    {
                        "n": 2,
                        "start": "2025-04-24T23:16:25.718Z",
                        "t0": "2025-04-24T23:16:54.458Z",
                        "sides": {"t1": "attacker", "t2": "defender"},
                        "winner": "t2",
                        "plant": None,
                        "players": [{"id": "p1", "name": "OXY", "tid": "t1", "side": "attacker", "agent": "jett", "sx": 120, "sy": 110}],
                        "kills": [{"t": 30.0, "kid": "p2", "vid": "p1", "ktid": "t2", "vtid": "t1"}],
                        "casts": [],
                    },
                ],
            }
        ],
    }
    with patch("src.scouting.replay.get_series", return_value=fake_series), \
         patch("src.scouting.replay.get_frames", return_value={}):
        rep = build_replay("999111", "g1")

    assert rep is not None
    r1, r2 = rep["rounds"]
    assert r1["offset_s"] == 0.0
    assert "buy_duration_s" not in r1  # R1 lobby wait > 120s is excluded
    assert r2["offset_s"] == 114.7
    assert r2["buy_duration_s"] == 28.74
    assert r2["buy_start_offset_s"] == 85.96


def test_build_replay_annotates_grid_frames_kills_and_callouts():
    from unittest.mock import patch

    fake_series = {
        "series_id": "999222",
        "games": [
            {
                "game_id": "g1",
                "map": "ascent",
                "bounds": {"min": {"x": -4850.0, "y": -11100.0}, "max": {"x": 7550.0, "y": 2200.0}},
                "rounds": [
                    {
                        "n": 1,
                        "start": "2025-04-24T23:16:25.718Z",
                        "t0": "2025-04-24T23:16:54.458Z",
                        "sides": {"t1": "attacker", "t2": "defender"},
                        "winner": "t1",
                        "plant": {"t": 28.0, "pid": "p1", "tid": "t1", "x": 5591.7, "y": -7208.8},
                        "players": [
                            {"id": "p1", "name": "OXY", "tid": "t1", "side": "attacker", "agent": "jett", "sx": 500.0, "sy": -9500.0}
                        ],
                        "kills": [
                            {
                                "t": 20.0,
                                "kid": "p1",
                                "vid": "p2",
                                "ktid": "t1",
                                "vtid": "t2",
                                "kx": 5500.0,
                                "ky": -4000.0,
                                "vx": 5591.7,
                                "vy": -7208.8,
                            }
                        ],
                        "casts": [{"t": 12.0, "pid": "p1", "ability": "tailwind", "cat": "other", "x": 5591.7, "y": -7208.8}],
                    }
                ],
            }
        ],
    }
    with patch("src.scouting.replay.get_series", return_value=fake_series), \
         patch("src.scouting.replay.get_frames", return_value={}):
        rep = build_replay("999222", "g1")

    assert rep is not None
    assert len(rep["callouts"]) >= 12
    r1 = rep["rounds"][0]
    assert r1["plant"]["loc"] == "A Site"
    assert r1["kills"][0]["victim_loc"] == "A Site"
    assert r1["casts"][0]["loc"] == "A Site"
    assert "p1" in r1["frames"][0]["locs"]

