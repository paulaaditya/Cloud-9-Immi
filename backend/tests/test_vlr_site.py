"""vlr.gg page parsers and catalog, against real snapshotted pages (see conftest.py)."""

import asyncio

import pytest

from tests.conftest import fixture_page
from src.vlr import site

B = site.VLR_BASE


@pytest.mark.parametrize(
    "title,expected",
    [
        ("Champions Tour 2023: LOCK//IN São Paulo", {"region": "International", "stage": "LOCK//IN"}),
        ("Champions Tour 2023: Americas League", {"region": "Americas", "stage": "League"}),
        ("Champions Tour 2023: Masters Tokyo", {"region": "International", "stage": "Masters Tokyo"}),
        ("Valorant Champions 2025", {"region": "International", "stage": "Champions"}),
        ("Champions Tour 2024: China Kickoff", {"region": "China", "stage": "Kickoff"}),
        ("VCT 2025: Pacific Stage 2", {"region": "Pacific", "stage": "Stage 2"}),
        ("Valorant Masters Toronto 2025", {"region": "International", "stage": "Masters Toronto"}),
        ("Champions Tour 2023: Americas Last Chance Qualifier", None),
        ("Champions Tour 2023: Champions China Qualifier", None),
        ("Challengers League 2025 North America", None),
        ("Game Changers 2025 Championship", None),
    ],
)
def test_classify_event(title, expected):
    assert site.classify_event(title) == expected


def test_hubs_list_every_league_and_international():
    by_year = {y: site.parse_vct_hub(fixture_page(f"{B}/vct-{y}"), y) for y in (2023, 2024, 2025, 2026)}
    stages_2023 = sorted((e["region"], e["stage"]) for e in by_year[2023])
    assert stages_2023 == [
        ("Americas", "League"),
        ("EMEA", "League"),
        ("International", "Champions"),
        ("International", "LOCK//IN"),
        ("International", "Masters Tokyo"),
        ("Pacific", "League"),
    ]
    for y in (2024, 2025, 2026):
        events = by_year[y]
        assert len(events) == 15  # 4 regions x (Kickoff, Stage 1, Stage 2) + 2 Masters + Champions
        for region in ("Americas", "EMEA", "Pacific", "China"):
            assert {e["stage"] for e in events if e["region"] == region} == {"Kickoff", "Stage 1", "Stage 2"}
        assert sum(e["region"] == "International" for e in events) == 3


def test_event_matches_parse_teams_scores_winner_and_round():
    rows = site.parse_event_matches(fixture_page(f"{B}/event/matches/1188/?series_id=all&group=all"))
    assert len(rows) == 32 and all(r["status"] == "completed" for r in rows)
    first, final = rows[0], rows[-1]
    assert (first["match_id"], first["team1"], first["team2"]) == ("167348", "KOI", "NRG")
    assert (first["team1_score"], first["team2_score"], first["winner"]) == (0, 2, "NRG")
    assert first["date"] == "2023-02-13" and first["round"] == "Alpha - Round of 16"
    assert (final["team1"], final["team2"], final["winner"], final["round"]) == ("LOUD", "FNATIC", "FNATIC", "Grand Final")


def test_match_page_has_maps_scores_and_scoreboards():
    m = site.parse_match_page(fixture_page(f"{B}/475898"))
    assert m["teams"] == ["Sentinels", "Cloud9"]
    assert (m["team1_score"], m["team2_score"]) == (2, 0)
    assert m["event"] == "VCT 2025: Americas Stage 1" and m["event_id"] == "2347"
    assert m["date"].startswith("2025-04-24")
    assert [(x["index"], x["map"], x["score"]) for x in m["maps"]] == [
        (1, "ascent", {"Sentinels": 13, "Cloud9": 9}),
        (2, "pearl", {"Sentinels": 13, "Cloud9": 9}),
    ]
    zekken = m["maps"][0]["player_stats"]["zekken"]
    assert (zekken["acs"], zekken["k"], zekken["d"], zekken["a"], zekken["adr"]) == (305, 24, 14, 5, 185.0)


def test_event_stats_and_agents():
    players = site.parse_event_player_stats(fixture_page(f"{B}/event/stats/2283"))
    assert len(players) == 81
    aspas = players[0]
    assert aspas["player"] == "aspas" and aspas["team"] == "MIBR"
    assert (aspas["maps"], aspas["acs"], aspas["k"], aspas["d"], aspas["fk"]) == (15, 259.0, 319, 192, 67)
    agents = site.parse_event_agents(fixture_page(f"{B}/event/agents/2283"))
    assert agents["maps_played"] == 88
    assert agents["maps"][0] == {"map_name": "Lotus", "played": 18, "atk_win": 51.0, "def_win": 49.0}
    assert agents["agents"][0] == {"agent": "Omen", "pick_rate": 80.0}


def test_catalog_is_newest_first_and_skips_unreachable_events():
    rows = asyncio.run(site.get_catalog())
    # Only two event match lists are snapshotted; every other event is "unreachable" and skipped.
    assert {r["event_id"] for r in rows} == {"1188", "2347"}
    assert len(rows) == 74
    dates = [r["date"] for r in rows]
    assert dates == sorted(dates, reverse=True)
    sen_c9 = next(r for r in rows if r["match_id"] == "475898")
    assert sen_c9["year"] == 2025 and sen_c9["region"] == "Americas" and sen_c9["stage"] == "Stage 1"


def test_hubs_extract_tournament_logos():
    events_2025 = site.parse_vct_hub(fixture_page(f"{B}/vct-2025"), 2025)
    assert events_2025
    assert all(
        isinstance(e.get("logo_url"), str) and e["logo_url"].startswith("https://")
        for e in events_2025
    )


@pytest.mark.parametrize(
    "raw,expected",
    [
        (None, None),
        ("", None),
        ("   ", None),
        ("//owcdn.net/img/63067806d167d.png", "https://owcdn.net/img/63067806d167d.png"),
        ("/img/vlr/tmp/vlr.png", f"{B}/img/vlr/tmp/vlr.png"),
        ("https://owcdn.net/img/63067806d167d.png", "https://owcdn.net/img/63067806d167d.png"),
        ("http://owcdn.net/img/63067806d167d.png", "http://owcdn.net/img/63067806d167d.png"),
        ("  //owcdn.net/img/abc.png  ", "https://owcdn.net/img/abc.png"),
        ("&#32;//owcdn.net/img/abc.png&#32;", "https://owcdn.net/img/abc.png"),
        ("&#32;&#10;", None),
    ],
)
def test_normalize_logo_url(raw, expected):
    assert site._normalize_logo_url(raw) == expected


def test_parse_vct_hub_handles_missing_and_empty_logo():
    html = """
    <a class="wf-card mod-flex event-item" href="/event/9001/valorant-champions-2025">
      <div class="event-item-thumb"></div>
      <div class="event-item-title">Valorant Champions 2025</div>
      <img src="//owcdn.net/img/outside.png" loading="lazy">
    </a>
    <a class="wf-card mod-flex event-item" href="/event/9002/valorant-masters-toronto-2025">
      <div class="event-item-thumb"><img src="   " loading="lazy"></div>
      <div class="event-item-title">Valorant Masters Toronto 2025</div>
    </a>
    <a class="wf-card mod-flex event-item" href="/event/9003/vct-2025-americas-stage-1">
      <div class="event-item-thumb"><img src="/img/vlr/tmp/event.png" loading="lazy"></div>
      <div class="event-item-title">VCT 2025: Americas Stage 1</div>
    </a>
    """
    events = site.parse_vct_hub(html, 2025)
    by_id = {e["event_id"]: e["logo_url"] for e in events}
    assert by_id == {
        "9001": None,
        "9002": None,
        "9003": f"{B}/img/vlr/tmp/event.png",
    }
