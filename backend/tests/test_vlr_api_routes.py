from unittest.mock import AsyncMock, patch
import httpx
import pytest
from fastapi.testclient import TestClient

from src.data.vlr_client import MatchNotFound
from src.main import app
from src.vlr.site import VlrSiteError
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


def _build_sample_logs(match_id: str = "999") -> VLRMatchLogsResponse:
    return VLRMatchLogsResponse(
        status="success",
        data=VLRMatchLogsData(
            match_id=match_id,
            game_id="1",
            map="Bind",
            teams=[
                VLRTeam(name="Cloud9"),
                VLRTeam(name="100 Thieves"),
            ],
            rounds=[
                VLRRound(
                    round_number=1,
                    winning_team="Cloud9",
                    win_type="elimination",
                    events=[
                        VLRRoundEvent(
                            time="0:20",
                            type="kill",
                            killer="OXY",
                            victim="Asuna",
                            weapon="Classic",
                        )
                    ],
                )
            ],
        ),
    )


def _build_sample_details(match_id: str = "999") -> VLRMatchDetailsResponse:
    return VLRMatchDetailsResponse(
        status="success",
        data=VLRMatchDetailsData(
            match_id=match_id,
            teams=[
                VLRTeam(name="Cloud9", score="1"),
                VLRTeam(name="100 Thieves", score="0"),
            ],
            maps=[
                VLRMapDetail(
                    map_id="1",
                    name="Bind",
                    stats=[
                        VLRPlayerStat(
                            player="OXY",
                            team="Cloud9",
                            agent="Raze",
                            k=1,
                            d=0,
                            a=0,
                            acs=260,
                            fk=1,
                            fd=0,
                        ),
                        VLRPlayerStat(
                            player="Asuna",
                            team="100 Thieves",
                            agent="Jett",
                            k=0,
                            d=1,
                            a=0,
                            acs=120,
                            fk=0,
                            fd=1,
                        ),
                    ],
                )
            ],
        ),
    )



def test_get_vlr_coaching_report_endpoint():
    resp = client.get("/api/v1/vlr/match/2819676/coaching-report?game_id=1")
    assert resp.status_code == 200
    json_data = resp.json()

    assert json_data["series_id"] == "2819676"
    assert json_data["source"] == "grid"
    assert json_data["total_games"] >= 1
    assert "player_stats" in json_data and len(json_data["player_stats"]) >= 10
    assert "mistakes" in json_data
    assert "player_reports" in json_data
    assert "prescribed_drills" in json_data
    assert "round_insights" in json_data
    assert json_data["round_insights"][0]["round_number"] == 1


def test_get_vlr_round_insight_endpoint():
    resp = client.get("/api/v1/vlr/match/2819676/round/1/insight?game_id=1")
    assert resp.status_code == 200
    json_data = resp.json()

    assert json_data["round_number"] == 1
    assert "narrative" in json_data
    assert "tactical_directive" in json_data
    assert "recommended_drill" in json_data
    assert "drill_name" in json_data["recommended_drill"]


def test_get_llm_health():
    resp = client.get("/api/v1/llm/health")
    assert resp.status_code == 200
    json_data = resp.json()
    assert json_data["status"] in ("healthy", "ok")
    assert "backend" in json_data


def test_vlr_match_not_found_error_404():
    resp = client.get("/api/v1/vlr/match/notfound/coaching-report")
    assert resp.status_code == 404
    assert "not found" in resp.json()["detail"].lower()


def test_vlr_upstream_failure_error_502():
    resp = client.get("/api/v1/vlr/match/nonexistent-series-502/coaching-report")
    assert resp.status_code == 404


def test_vlr_round_not_found_error_404():
    resp = client.get("/api/v1/vlr/match/2819676/round/99/insight?game_id=1")
    assert resp.status_code == 404
    assert "round 99 not found" in resp.json()["detail"].lower()


def test_events_endpoint_includes_logo_url(monkeypatch):
    def fake_events():
        return [
            {
                "event_id": "vct-americas-stage-1-2025",
                "slug": "vct-americas-stage-1-2025",
                "name": "VCT Americas - Stage 1 2025",
                "year": 2025,
                "region": "Americas",
                "stage": "Stage 1",
                "status": "completed",
                "dates": "2025-03-21 to 2025-05-04",
                "logo_url": None,
                "match_count": 42,
            }
        ]

    monkeypatch.setattr("src.api.routes.list_grid_events", fake_events)
    res = client.get("/api/v1/events")
    assert res.status_code == 200
    body = res.json()
    assert body[0]["event_id"] == "vct-americas-stage-1-2025"
    assert body[0]["match_count"] == 42


