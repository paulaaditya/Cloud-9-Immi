from unittest.mock import AsyncMock, patch
import pytest
from fastapi.testclient import TestClient

from src.ai import match_analyst
from src.coaching.llm_coach import LLMCoachService
from src.main import app
from src.models.match_state import ParsedGame, ParsedRound, ParsedSeries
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

client = TestClient(app)


def test_build_match_context_includes_callouts_positions_at_replay_t_and_pin():
    parsed = ParsedSeries(
        series_id="729749",
        team1_name="Evil Geniuses",
        team2_name="Cloud9",
        games=[
            ParsedGame(
                game_id="1",
                map_name="Breeze",
                rounds=[
                    ParsedRound(
                        round_number=6,
                        winning_team_id="Cloud9",
                        round_winner_name="Cloud9",
                        win_condition="defuse",
                        spike_planted=True,
                    )
                ],
            )
        ],
    )
    replay_round = {
        "n": 6,
        "players": [
            {"id": "p1", "name": "Paincakes", "side": "attacker", "agent": "sova"},
            {"id": "p2", "name": "OXY", "side": "defender", "agent": "neon"},
        ],
        "plant": {"t": 28.0, "pid": "p1", "loc": "A Site", "site": "A Site"},
        "kills": [
            {
                "t": 10.0,
                "kid": "p2",
                "vid": "p1",
                "weapon": "operator",
                "killer_loc": "A Bridge",
                "victim_loc": "A Site",
                "first": True,
            }
        ],
        "frames": [
            {"t": 10.0, "p": {"p2": [860.0, 340.0]}, "locs": {"p2": "A Bridge"}},
            {"t": 28.0, "p": {"p1": [920.0, 490.0], "p2": [860.0, 340.0]}, "locs": {"p1": "A Site", "p2": "A Bridge"}},
        ],
    }
    pin = {
        "surface": "map",
        "x": 0.90,
        "y": 0.48,
        "region": "A Site",
        "label": "Near Paincakes (Sova) - A Site",
    }

    ctx = match_analyst.build_match_context(
        parsed,
        0,
        {},
        round_number=6,
        replay_round=replay_round,
        map_name="breeze",
        coord_space="minimap",
        replay_t=28.0,
        vod_t=612.0,
        pin=pin,
    )

    assert "A Bridge -> A Site" in ctx
    assert "Spike planted at A Site (0:28)" in ctx
    assert "Active moment: 0:28 (VOD 10:12)" in ctx
    assert "OXY (neon, defender) at A Bridge" in ctx
    assert "Pinned map location: A Site" in ctx


def test_post_chat_forwards_pin_and_replay_t_to_model(monkeypatch):
    captured = {}

    def fake(prompt: str, system: str) -> str:
        captured["prompt"] = prompt
        return "Watch A Bridge crossfire onto A Site."

    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "airllm_generate", fake)

    parsed = ParsedSeries(
        series_id="999",
        team1_name="Evil Geniuses",
        team2_name="Cloud9",
        games=[
            ParsedGame(
                game_id="1",
                map_name="breeze",
                rounds=[
                    ParsedRound(
                        round_number=6,
                        winning_team_id="Cloud9",
                        round_winner_name="Cloud9",
                        win_condition="defuse",
                        spike_planted=True,
                    )
                ],
            )
        ],
    )
    replay = {
        "map": "breeze",
        "coord_space": "minimap",
        "bounds": None,
        "rounds": [
            {
                "n": 6,
                "players": [
                    {"id": "1", "name": "Paincakes", "side": "attacker", "agent": "sova"},
                    {"id": "2", "name": "OXY", "side": "defender", "agent": "neon"},
                ],
                "plant": {"t": 28.0, "pid": "1", "loc": "A Site", "site": "A Site"},
                "kills": [],
                "frames": [
                    {"t": 28.0, "p": {"1": [920, 490], "2": [860, 340]}, "locs": {"1": "A Site", "2": "A Bridge"}}
                ],
            }
        ],
    }

    with patch("src.api.routes.build_grid_parsed_series", return_value=(parsed, {}, {}, "1")), \
         patch("src.api.routes.build_grid_match_replay", return_value=replay), \
         patch("src.api.routes.build_grid_scouting_context", return_value=None):
        resp = client.post(
            "/api/v1/chat",
            json={
                "message": "Why did they lose post-plant?",
                "series_id": "999",
                "game_index": 0,
                "round_number": 6,
                "replay_t": 28.0,
                "vod_t": 612.0,
                "pin": {"surface": "map", "x": 0.90, "y": 0.48, "region": "A Site", "label": "Near Paincakes (Sova) - A Site"},
            },
        )

    assert resp.status_code == 200
    assert "A Site" in captured["prompt"]
    assert "Active moment: 0:28" in captured["prompt"]
    assert "Pinned map location: A Site" in captured["prompt"]


@pytest.mark.asyncio
async def test_llm_coach_deterministic_insight_cites_plant_site_and_kill_callouts():
    service = LLMCoachService(model_backend="mock")
    round_obj = ParsedRound(
        round_number=6,
        winning_team_id="Cloud9",
        round_winner_name="Cloud9",
        win_condition="defuse",
        spike_planted=True,
    )
    replay_round = {
        "n": 6,
        "plant": {"t": 28.0, "pid": "p1", "loc": "A Site", "site": "A Site"},
        "kills": [{"t": 10.0, "kid": "p2", "vid": "p1", "killer_loc": "A Bridge", "victim_loc": "A Main", "first": True}],
    }
    insight = await service.generate_round_insight(round_obj, [], player_stats={}, replay_round=replay_round, map_name="breeze")
    assert "A Site" in insight.narrative
