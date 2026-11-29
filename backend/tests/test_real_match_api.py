"""API endpoints over real vlr.gg data (served from snapshotted pages, see conftest.py)."""

from fastapi.testclient import TestClient

from src.main import app

client = TestClient(app)


def test_featured_series_lists_real_matches_with_filters():
    rows = client.get("/api/v1/featured-series").json()
    assert len(rows) == 74
    m = next(r for r in rows if r["series_id"] == "475898")
    assert m["teams"] == "Sentinels vs Cloud9" and m["score"] == "2 - 0" and m["winner"] == "Sentinels"
    assert m["event"] == "VCT 2025: Americas Stage 1" and m["stage"] == "Stage 1" and m["is_cloud9"] is True

    c9 = client.get("/api/v1/featured-series", params={"team": "Cloud9"}).json()
    assert c9 and all("Cloud9" in r["teams"] for r in c9)
    lockin = client.get("/api/v1/featured-series", params={"stage": "LOCK//IN", "year": 2023}).json()
    assert len(lockin) == 32 and {r["event_id"] for r in lockin} == {"1188"}
    assert client.get("/api/v1/featured-series", params={"search": "koi nrg"}).json()[0]["series_id"] == "167348"


def test_events_endpoint_newest_first():
    events = client.get("/api/v1/events").json()
    assert len(events) == 51
    assert events[0]["year"] == 2026 and events[-1]["stage"] == "LOCK//IN"


def test_coaching_report_uses_real_rounds_and_scoreboard():
    body = client.get("/api/v1/vlr/match/475898/coaching-report", params={"game_id": "1"}).json()
    assert (body["team1_name"], body["team2_name"]) == ("Sentinels", "Cloud9")
    assert [g["map_name"] for g in body["games"]] == ["Ascent", "Pearl"]
    rounds = body["games"][0]["rounds"]
    assert len(rounds) == 22
    wins = {t: sum(r["round_winner_name"] == t for r in rounds) for t in ("Sentinels", "Cloud9")}
    assert wins == {"Sentinels": 13, "Cloud9": 9}
    assert rounds[0]["kills"] and rounds[0]["kills"][0]["is_first_blood"] is True
    assert set(body["player_stats"]) >= {"zekken", "mitch", "OXY", "neT"}
    assert body["player_stats"]["mitch"]["acs"] == 275


def test_coaching_report_second_map_and_unknown_ids():
    body = client.get("/api/v1/vlr/match/475898/coaching-report", params={"game_id": "2"}).json()
    assert body["selected_game_index"] == 1 and len(body["games"][1]["rounds"]) == 22
    assert client.get("/api/v1/vlr/match/475898/coaching-report", params={"game_id": "3"}).status_code == 404
    assert client.get("/api/v1/vlr/match/not-a-match/coaching-report").status_code == 404
    assert client.get("/api/v1/vlr/match/999999999/coaching-report").status_code == 502  # not reachable


def test_replay_falls_back_to_vlr_2d_replay_with_vod_and_scoreboard():
    body = client.get("/api/v1/vlr/match/167348/replay", params={"game_id": "1"}).json()
    assert body["matched"] is True and body["map"] == "icebox"
    assert body["source"]["provider"] == "vlr" and body["coord_space"] == "minimap"
    assert len(body["rounds"]) == 24 and body["rounds"][0]["frames"]
    assert body["vod"]["url"].startswith("https://youtu.be/")
    assert body["scoreboard"]["provider"] == "vlr" and body["scoreboard"]["score"] == {"KOI": 11, "NRG": 13}
    assert body["scoreboard"]["series"] == {"KOI": 0, "NRG": 2}


def test_round_insight_for_a_real_round():
    resp = client.get("/api/v1/vlr/match/475898/round/1/insight", params={"game_id": "1"})
    assert resp.status_code == 200
    assert client.get("/api/v1/vlr/match/475898/round/99/insight").status_code == 404


def test_stats_overview_for_an_event():
    body = client.get("/api/v1/stats/overview", params={"event_id": "2283"}).json()
    assert body["event"]["name"] == "Valorant Champions 2025"
    assert body["maps_played"] == 88 and body["maps"][0]["map_name"] == "Lotus"
    assert body["maps"][0]["pick_rate"] == round(100 * 18 / 88, 1)
    assert body["players"][0]["player"] == "aspas"
    assert body["agents"][0]["agent"] == "Omen"
    assert body["source"].endswith("/event/stats/2283")
    assert client.get("/api/v1/stats/overview", params={"event_id": "1"}).status_code == 404


def test_kill_feed_has_vlr_weapons_and_icons():
    body = client.get("/api/v1/vlr/match/167348/replay", params={"game_id": "1"}).json()
    kills = [k for r in body["rounds"] for k in r["kills"]]
    assert kills and all(k["weapon"] for k in kills)
    first = body["rounds"][0]["kills"][0]
    assert (first["weapon"], first["weapon_kind"]) == ("ghost", "weapon")
    assert first["weapon_icon"] == "/img/vlr/game/weapons/trim/ghost.png"
    kinds = {k["weapon_kind"] for k in kills}
    assert kinds == {"weapon", "ability", "cause"}  # e.g. Hunter's Fury, Nanoswarm, spike
    assert any(k["weapon"] == "hunter's fury" and k["weapon_icon"].endswith("/abilities/huntersfury.png") for k in kills)

    report = client.get("/api/v1/vlr/match/167348/coaching-report", params={"game_id": "1"}).json()
    assert report["games"][0]["rounds"][0]["kills"][0]["weapon"] == "Ghost"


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
