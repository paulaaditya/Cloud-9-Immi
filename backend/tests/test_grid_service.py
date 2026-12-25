"""Tests for the GRID-only backend service, API endpoints, buy-phase abilities, and AI setup context."""

from fastapi.testclient import TestClient
import pytest

from src.ai import match_analyst
from src.config import get_settings
from src.main import app
from src.models.match_state import ParsedGame, ParsedRound, ParsedSeries
from src.scouting.grid_service import (
    build_grid_event_stats,
    build_grid_match_replay,
    list_grid_events,
    list_grid_series,
)

client = TestClient(app)

GRID_SERIES_ID = "2972936"  # HIMMERS vs Cloud9 GC (has buy-phase abilities, HP events, spike events)
needs_grid = pytest.mark.skipif(
    not (get_settings().VAL_DIR / f"events_{GRID_SERIES_ID}_grid.jsonl.zst").is_file(),
    reason="GRID dataset not available",
)


@needs_grid
def test_grid_events_and_series_endpoints():
    ev_resp = client.get("/api/v1/events")
    assert ev_resp.status_code == 200
    events = ev_resp.json()
    assert len(events) >= 10
    assert all("event_id" in e and "match_count" in e and e["status"] == "completed" for e in events)

    ser_resp = client.get("/api/v1/featured-series", params={"team": "Cloud9"})
    assert ser_resp.status_code == 200
    series = ser_resp.json()
    assert series
    assert all(s["source"] == "grid" and s["has_replay"] is True and isinstance(s["maps"], list) for s in series)


@needs_grid
def test_grid_replay_includes_buy_phase_abilities_hp_and_spike():
    resp = client.get(f"/api/v1/series/{GRID_SERIES_ID}/replay", params={"game_id": "1"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["matched"] is True
    assert body["coord_space"] == "world"
    assert body["source"]["provider"] == "grid"
    assert body["scoreboard"]["provider"] == "grid"

    r1 = body["rounds"][0]
    assert r1["frames"] and r1["frames"][0]["t"] <= 0.5
    assert r1["hp_events"]
    assert r1["spike"]
    buy_casts = [c for c in r1["casts"] if c.get("phase") == "buy"]
    live_casts = [c for c in r1["casts"] if c.get("phase") == "live"]
    assert len(buy_casts) >= 1
    assert len(live_casts) >= 1
    assert all("cat" in c and "loc" in c for c in buy_casts + live_casts if c.get("x") is not None)


@needs_grid
def test_grid_coaching_report_and_event_stats():
    rep_resp = client.get(f"/api/v1/series/{GRID_SERIES_ID}/coaching-report", params={"game_index": 0})
    assert rep_resp.status_code == 200
    report = rep_resp.json()
    assert report["source"] == "grid"
    assert report["series_id"] == GRID_SERIES_ID
    assert report["games"] and report["player_stats"]
    assert report["round_insights"]

    stats_resp = client.get("/api/v1/stats/overview")
    assert stats_resp.status_code == 200
    stats = stats_resp.json()
    assert stats["source"] == "GRID"
    assert stats["maps_played"] > 0
    assert stats["maps"] and stats["agents"]
    assert client.get("/api/v1/stats/overview", params={"event_id": "does-not-exist"}).status_code == 404


def test_build_match_context_includes_barrier_drop_early_hold_buy_util_and_scouting():
    parsed = ParsedSeries(
        series_id="999",
        team1_name="Cloud9",
        team2_name="Sentinels",
        games=[
            ParsedGame(
                game_id="1",
                map_name="ascent",
                rounds=[ParsedRound(round_number=4, winning_team_id="t1", round_winner_name="Cloud9", win_condition="elimination")],
            )
        ],
    )
    replay_round = {
        "n": 4,
        "players": [
            {"id": "p1", "name": "OXY", "side": "attacker", "agent": "jett", "loadout": 3900, "op": True},
            {"id": "p2", "name": "zekken", "side": "defender", "agent": "cypher", "loadout": 3800, "op": False},
        ],
        "frames": [
            {"t": 0.0, "p": {"p1": [0, 0], "p2": [10, 10]}, "locs": {"p1": "A Lobby", "p2": "A Site"}},
            {"t": 14.0, "p": {"p1": [5, 5], "p2": [10, 10]}, "locs": {"p1": "A Main", "p2": "A Site"}},
        ],
        "casts": [
            {"t": -15.0, "pid": "p2", "ability": "trapwire", "cat": "placeable", "phase": "buy", "loc": "A Main"},
            {"t": 18.0, "pid": "p1", "ability": "cloudburst", "cat": "smoke", "phase": "live", "loc": "A Site"},
        ],
        "kills": [{"t": 22.0, "kid": "p1", "vid": "p2", "weapon": "operator", "killer_loc": "A Main", "victim_loc": "A Site", "first": True}],
        "plant": None,
    }
    ctx = match_analyst.build_match_context(
        parsed,
        0,
        {},
        round_number=4,
        replay_round=replay_round,
        map_name="ascent",
        scouting_context="Sentinels hold A heavy (2 A, 1 Mid, 2 B).",
    )
    assert "Operator: OXY" in ctx
    assert "Barrier-drop attack setup (0:00): OXY (jett) at A Lobby." in ctx
    assert "Barrier-drop defense setup (0:00): zekken (cypher) at A Site." in ctx
    assert "Early defense hold (0:14): zekken (cypher) at A Site." in ctx
    assert "Early attack default (0:14): OXY (jett) at A Main." in ctx
    assert "Buy-phase setup utility: -15s zekken trapwire [placeable] at A Main." in ctx
    assert "Pre-plant / execute utility: 0:18 OXY cloudburst [smoke] at A Site." in ctx
    assert "<opponent_scouting>" in ctx
    assert "Sentinels hold A heavy" in ctx
