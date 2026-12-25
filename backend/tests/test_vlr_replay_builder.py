from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from src.main import app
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
from src.vlr.replay_builder import build_vlr_replay

client = TestClient(app)


def _sample_logs_and_details():
    logs = VLRMatchLogsResponse(
        status="success",
        data=VLRMatchLogsData(
            match_id="12345",
            game_id="1",
            map="Ascent",
            teams=[
                VLRTeam(id="T1", name="Cloud9", side="attacker", score=13),
                VLRTeam(id="T2", name="Sentinels", side="defender", score=10),
            ],
            rounds=[
                VLRRound(
                    round_number=1,
                    winning_team="Cloud9",
                    win_type="elimination",
                    events=[
                        VLRRoundEvent(time="0:18", type="kill", killer="OXY", victim="zekken", weapon="Classic"),
                        VLRRoundEvent(time="0:35", type="plant", killer="Xeppaa"),
                        VLRRoundEvent(time="0:42", type="kill", killer="OXY", victim="johnqt", weapon="Classic"),
                    ],
                ),
                VLRRound(
                    round_number=2,
                    winning_team="Sentinels",
                    win_type="defuse",
                    events=[
                        VLRRoundEvent(time="0:25", type="kill", killer="zekken", victim="OXY", weapon="Spectre"),
                    ],
                ),
            ],
        ),
    )
    details = VLRMatchDetailsResponse(
        status="success",
        data=VLRMatchDetailsData(
            match_id="12345",
            teams=[
                VLRTeam(name="Cloud9", score=13),
                VLRTeam(name="Sentinels", score=10),
            ],
            maps=[
                VLRMapDetail(
                    map_id="1",
                    name="Ascent",
                    stats=[
                        VLRPlayerStat(player="OXY", team="Cloud9", agent="Jett", k=20, d=12, a=4),
                        VLRPlayerStat(player="Xeppaa", team="Cloud9", agent="Sova", k=14, d=14, a=8),
                        VLRPlayerStat(player="zekken", team="Sentinels", agent="Raze", k=18, d=15, a=3),
                        VLRPlayerStat(player="johnqt", team="Sentinels", agent="Cypher", k=11, d=16, a=5),
                    ],
                )
            ],
        ),
    )
    return logs, details


def test_build_vlr_replay_structure_and_timestamps():
    logs, details = _sample_logs_and_details()
    vod_links = [
        {"game_index": 1, "map_name": "ascent", "url": "https://youtu.be/abc123", "label": "Map 1 - Ascent"}
    ]
    round_ts = [
        {"round_n": 1, "vod_start_s": 100.0, "vod_buy_end_s": 120.0, "vod_end_s": 168.0},
        {"round_n": 2, "vod_start_s": 180.0, "vod_buy_end_s": 200.0, "vod_end_s": 240.0},
    ]

    rep = build_vlr_replay(logs, details, vod_links=vod_links, round_timestamps=round_ts)

    assert rep["series_id"] == "12345"
    assert rep["game_id"] == "1"
    assert rep["map"] == "ascent"
    assert "min" in rep["bounds"] and "max" in rep["bounds"]
    assert rep["teams"] == {"T1": "Cloud9", "T2": "Sentinels"}
    assert rep["vod"]["url"] == "https://youtu.be/abc123"
    assert rep["vod"]["r1_start_s"] == 100.0
    assert len(rep["vod"]["round_timestamps"]) == 2

    assert len(rep["rounds"]) == 2
    r1 = rep["rounds"][0]
    assert r1["n"] == 1
    assert r1["winner"] == "T1"
    assert r1["end"] == {"type": "elimination", "inferred": False}
    assert r1["duration"] == 68.0
    assert r1["plant"] is not None and r1["plant"]["t"] == 35.0
    assert len(r1["kills"]) == 2
    assert r1["kills"][0]["first"] is True
    assert r1["kills"][1]["first"] is False
    assert r1["casts"] == []
    assert r1["frames"] == []
    assert r1["shots"] == []
    assert r1["aims"] == []
    assert r1["vod_start_s"] == 100.0
    assert r1["vod_end_s"] == 168.0
    assert len(r1["players"]) == 4


def test_build_vlr_replay_without_details_or_vod():
    logs, _ = _sample_logs_and_details()
    rep = build_vlr_replay(logs, details=None)
    assert rep["map"] == "ascent"
    assert rep["vod"] is None
    assert rep["rounds"][0]["vod_start_s"] is None
    assert rep["rounds"][0]["vod_end_s"] is None
    assert len(rep["rounds"][0]["players"]) >= 2


def _parsed_2d(n_rounds: int = 2):
    """Minimal parsed vlr.gg 2D Replay page (what fetch_vlr_logs returns)."""
    return {
        "game_id": "1",
        "map": "ascent",
        "teams": ["Cloud9", "Sentinels"],
        "vlr_match_id": "12345",
        "url": "https://www.vlr.gg/12345/?game=1&tab=logs",
        "rounds": [
            {
                "n": n,
                "data": {"atk": 1, "players": {"1": [1, "jett", "OXY"], "2": [2, "raze", "zekken"]}, "events": [
                    {"t": "0:20", "type": "kill", "by": 1, "vid": 2, "victim": "zekken", "pos": [500, 500], "from": [400, 400],
                     "locs": [[1, 400, 400, 0], [2, 500, 500, 90]]}
                ]},
                "outcome": {"winner_idx": 1, "end_type": "elimination"},
                "loadouts": {},
            }
            for n in range(1, n_rounds + 1)
        ],
    }


def test_vlr_replay_endpoint_returns_matched_replay():
    fake_replay = {
        "matched": True,
        "series_id": "12345",
        "game_id": "1",
        "map": "ascent",
        "coord_space": "world",
        "source": {"provider": "grid", "series_id": "12345", "game_id": "1", "event": "VCT", "date": "2025-04-24"},
        "rounds": [{"n": 1, "kills": [{"first": True}]}],
    }
    with patch("src.api.routes.build_grid_match_replay", return_value=fake_replay):
        resp = client.get("/api/v1/vlr/match/12345/replay?game_id=1")

    assert resp.status_code == 200
    body = resp.json()
    assert body["matched"] is True
    assert body["series_id"] == "12345"
    assert body["map"] == "ascent"
    assert body["source"]["provider"] == "grid" and body["coord_space"] == "world"
    assert body["rounds"][0]["kills"][0]["first"] is True


def test_vlr_replay_endpoint_unmatched_without_2d_replay():
    with patch("src.api.routes.build_grid_match_replay", return_value=None):
        body = client.get("/api/v1/vlr/match/12345/replay?game_id=1").json()
    assert body["matched"] is False and "grid" in body["reason"].lower()


def test_vlr_replay_endpoint_uses_discovered_vod_and_cached_round_times(tmp_path):
    fake_replay = {
        "matched": True,
        "series_id": "12345",
        "game_id": "1",
        "map": "ascent",
        "coord_space": "world",
        "rounds": [{"n": 1}, {"n": 2}],
    }
    cached_ts = [
        {"round_n": 1, "vod_start_s": 210.0, "vod_buy_end_s": 210.0, "vod_end_s": 265.0},
        {"round_n": 2, "vod_start_s": 310.0, "vod_buy_end_s": 310.0, "vod_end_s": 360.0},
    ]
    cached_analysis = {
        "youtube_url": "https://www.youtube.com/watch?v=disc1234567",
        "r1_start_s": 210.0,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": cached_ts,
    }

    with patch("src.api.routes.build_grid_match_replay", return_value=fake_replay), \
         patch("src.api.routes.load_vod_analysis", return_value=cached_analysis):
        resp = client.get("/api/v1/series/12345/replay?game_id=1")

    assert resp.status_code == 200
    body = resp.json()
    assert body["vod"]["url"] == "https://www.youtube.com/watch?v=disc1234567"
    assert body["vod"]["r1_start_s"] == 210.0
    assert len(body["vod"]["round_timestamps"]) == 2


def test_post_vod_analysis_analyze_url_endpoint():
    fake_analysis = {
        "r1_start_s": 145.0,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": [
            {"round_n": 1, "vod_start_s": 145.0, "vod_buy_end_s": 145.0, "vod_end_s": 205.0},
        ],
    }
    with patch("src.api.routes.analyze_youtube_vod_rounds", return_value=fake_analysis) as mock_analyze:
        resp = client.post(
            "/api/v1/vod-analysis/analyze-url",
            json={
                "series_id": "475898",
                "map_name": "haven",
                "youtube_url": "https://www.youtube.com/watch?v=test1234567",
                "expected_rounds": 20,
            },
        )
    assert resp.status_code == 200
    mock_analyze.assert_called_once_with(
        "475898",
        "haven",
        "https://www.youtube.com/watch?v=test1234567",
        20,
    )
    body = resp.json()
    assert body["r1_start_s"] == 145.0
    assert len(body["round_timestamps"]) == 1


def test_build_vlr_replay_extracts_r1_start_from_t_param_and_prefers_vod_entry_over_mismatched_map():
    logs, details = _sample_logs_and_details()
    vod_links = [
        {"game_index": 1, "map_name": "breeze", "url": "https://youtu.be/abc123?t=262", "label": "Breeze"},
    ]
    rep_matched = build_vlr_replay(
        logs,
        details,
        vod_links=[{"game_index": 1, "map_name": "ascent", "url": "https://youtu.be/abc123?t=262", "label": "Ascent"}],
    )
    assert rep_matched["vod"] is not None
    assert rep_matched["vod"]["r1_start_s"] == 262.0

    vod_entry = {"url": "https://www.youtube.com/watch?v=disc999", "title": "Ascent VOD", "channel": "VCT", "r1_start_s": 0.0}
    rep_entry = build_vlr_replay(logs, details, vod_links=vod_links, vod_entry=vod_entry)
    assert rep_entry["vod"] is not None
    assert rep_entry["vod"]["url"] == "https://www.youtube.com/watch?v=disc999"


def test_post_vod_analysis_recomputes_when_youtube_url_changes():
    cached = {
        "youtube_url": "https://www.youtube.com/watch?v=oldUrl11111",
        "r1_start_s": 50.0,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": [{"round_n": 1, "vod_start_s": 50.0, "vod_buy_end_s": 50.0, "vod_end_s": 90.0}],
    }
    fresh = {
        "youtube_url": "https://www.youtube.com/watch?v=newUrl22222",
        "r1_start_s": 262.0,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": [{"round_n": 1, "vod_start_s": 262.0, "vod_buy_end_s": 262.0, "vod_end_s": 310.0}],
    }
    with patch("src.api.routes.load_vod_analysis", return_value=cached), \
         patch("src.api.routes.fetch_vlr_match_vods", new=AsyncMock(return_value=[])), \
         patch("src.api.routes.analyze_youtube_vod_rounds", return_value=fresh) as mock_analyze:
        resp = client.post(
            "/api/v1/vod-analysis/analyze-url",
            json={
                "series_id": "729749",
                "map_name": "breeze",
                "youtube_url": "https://www.youtube.com/watch?v=newUrl22222",
                "expected_rounds": 19,
            },
        )
    assert resp.status_code == 200
    mock_analyze.assert_called_once()
    assert resp.json()["r1_start_s"] == 262.0


def test_legacy_cache_without_youtube_url_rejected_when_outside_map_window():
    multi_vods = [
        {"game_index": 1, "map_name": "breeze", "url": "https://youtu.be/LN73fH5Keyg?t=262", "label": "Breeze"},
        {"game_index": 2, "map_name": "haven", "url": "https://youtu.be/LN73fH5Keyg?t=2681", "label": "Haven"},
        {"game_index": 3, "map_name": "sunset", "url": "https://youtu.be/LN73fH5Keyg?t=5148", "label": "Sunset"},
    ]
    legacy_sunset_cache = {
        "r1_start_s": 5158.9,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": [
            {"round_n": 1, "vod_start_s": 5158.9, "vod_buy_end_s": 5158.9, "vod_end_s": 5210.0},
        ],
    }
    fresh_breeze = {
        "youtube_url": "https://youtu.be/LN73fH5Keyg?t=262",
        "r1_start_s": 270.0,
        "round_nudges": {},
        "minimap_windows": [],
        "round_timestamps": [
            {"round_n": 1, "vod_start_s": 270.0, "vod_buy_end_s": 270.0, "vod_end_s": 320.0},
        ],
    }

    with patch("src.api.routes.load_vod_analysis", return_value=legacy_sunset_cache), \
         patch("src.api.routes.fetch_vlr_match_vods", new=AsyncMock(return_value=multi_vods)), \
         patch("src.api.routes.analyze_youtube_vod_rounds", return_value=fresh_breeze) as mock_analyze:
        analyze_resp = client.post(
            "/api/v1/vod-analysis/analyze-url",
            json={
                "series_id": "729749",
                "map_name": "breeze",
                "youtube_url": "https://youtu.be/LN73fH5Keyg?t=262",
                "expected_rounds": 19,
            },
        )
    assert analyze_resp.status_code == 200
    mock_analyze.assert_called_once_with(
        "729749",
        "breeze",
        "https://youtu.be/LN73fH5Keyg?t=262",
        19,
        start_s=262.0,
        end_s=2681.0,
    )
    assert analyze_resp.json()["r1_start_s"] == 270.0
