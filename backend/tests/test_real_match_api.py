"""API endpoints over local GRID telemetry (see conftest.py for legacy VLR parser fixtures)."""

from fastapi.testclient import TestClient

from src.main import app

client = TestClient(app)


def test_featured_series_lists_real_matches_with_filters():
    rows = client.get("/api/v1/featured-series").json()
    assert len(rows) >= 800
    assert all(r["source"] == "grid" and r["has_replay"] is True for r in rows[:20])

    c9 = client.get("/api/v1/featured-series", params={"team": "Cloud9"}).json()
    assert c9 and all("cloud9" in r["teams"].lower().replace(" ", "") for r in c9)
    americas = client.get("/api/v1/featured-series", params={"region": "Americas", "year": 2025}).json()
    assert americas and all(r["region"] == "Americas" and r["year"] == 2025 for r in americas)


def test_events_endpoint_newest_first():
    events = client.get("/api/v1/events").json()
    assert len(events) >= 30
    assert events[0]["year"] >= events[-1]["year"]


def test_coaching_report_uses_real_rounds_and_scoreboard():
    body = client.get("/api/v1/series/2819676/coaching-report", params={"game_index": 0}).json()
    assert body["source"] == "grid"
    assert body["series_id"] == "2819676"
    assert body["games"] and body["games"][0]["rounds"]
    assert body["player_stats"] and len(body["player_stats"]) >= 10


def test_coaching_report_second_map_and_unknown_ids():
    body = client.get("/api/v1/series/2819676/coaching-report", params={"game_index": 1}).json()
    assert body["selected_game_index"] == 1
    assert client.get("/api/v1/series/not-a-match/coaching-report").status_code == 404


def test_replay_falls_back_to_vlr_2d_replay_with_vod_and_scoreboard():
    body = client.get("/api/v1/series/2819676/replay", params={"game_id": "1"}).json()
    assert body["matched"] is True
    assert body["source"]["provider"] == "grid" and body["coord_space"] == "world"
    assert body["rounds"] and body["rounds"][0]["frames"]
    assert body["scoreboard"]["provider"] == "grid"


def test_round_insight_for_a_real_round():
    resp = client.get("/api/v1/vlr/match/2819676/round/1/insight", params={"game_id": "1"})
    assert resp.status_code == 200
    assert client.get("/api/v1/vlr/match/2819676/round/99/insight").status_code == 404


def test_stats_overview_for_an_event():
    body = client.get("/api/v1/stats/overview").json()
    assert body["source"] == "GRID"
    assert body["maps_played"] > 0 and body["maps"] and body["agents"]
    assert client.get("/api/v1/stats/overview", params={"event_id": "does-not-exist"}).status_code == 404


def test_kill_feed_has_vlr_weapons_and_icons():
    body = client.get("/api/v1/series/2819676/replay", params={"game_id": "1"}).json()
    kills = [k for r in body["rounds"] for k in r["kills"]]
    assert kills
    assert any(k.get("weapon") for k in kills)


def test_icon_proxy_only_serves_kill_feed_icons(monkeypatch):
    async def fake_icon(path):
        from src.vlr.site import _ICON_PATH

        return b"\x89PNG..." if _ICON_PATH.match(path) else None

    monkeypatch.setattr("src.vlr.site.get_icon", fake_icon)
    ok = client.get("/api/v1/vlr/img", params={"path": "/img/vlr/game/weapons/trim/ghost.png"})
    assert ok.status_code == 200 and ok.headers["content-type"] == "image/png"
    assert "max-age" in ok.headers["cache-control"]
    for bad in ("/img/vlr/game/../../etc/passwd", "https://evil.example/x.png", "/img/vlr/logo.png"):
        assert client.get("/api/v1/vlr/img", params={"path": bad}).status_code == 404
