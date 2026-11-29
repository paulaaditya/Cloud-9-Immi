from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

from src.vlr.vod_scraper import fetch_vlr_match_vods, parse_vlr_match_vods


SAMPLE_VLR_HTML = """
<html>
<body>
  <div class="vm-stats-gamesnav">
    <div class="vm-stats-gamesnav-item js-map-switch" data-game-id="101">
      <div>1 <span>Ascent</span></div>
    </div>
    <div class="vm-stats-gamesnav-item js-map-switch" data-game-id="102">
      <div>2 <span>Pearl</span></div>
    </div>
  </div>
  <div class="match-streams-container">
    <div class="match-streams">
      <a class="match-streams-btn" href="https://www.twitch.tv/valorant_americas">Twitch Stream</a>
      <a class="match-streams-btn" href="https://www.youtube.com/watch?v=m5MbUbRjjU0">Map 1 - Ascent VOD</a>
      <a class="match-streams-btn" href="https://youtu.be/FX64WKVN5bI?t=10">Map 2 - Pearl</a>
      <a class="match-streams-btn" href="https://www.youtube.com/watch?v=m5MbUbRjjU0">Duplicate Map 1</a>
    </div>
  </div>
</body>
</html>
"""


def test_parse_vlr_match_vods_extracts_youtube_and_ignores_twitch():
    vods = parse_vlr_match_vods(SAMPLE_VLR_HTML)
    assert len(vods) == 2

    assert vods[0]["game_index"] == 1
    assert vods[0]["map_name"] == "ascent"
    assert vods[0]["url"] == "https://www.youtube.com/watch?v=m5MbUbRjjU0"
    assert "Ascent" in vods[0]["label"]

    assert vods[1]["game_index"] == 2
    assert vods[1]["map_name"] == "pearl"
    assert vods[1]["url"] == "https://youtu.be/FX64WKVN5bI?t=10"
    assert "Pearl" in vods[1]["label"]


def test_parse_vlr_match_vods_associates_maps_from_nav_when_label_generic():
    html = """
    <div class="vm-stats-gamesnav">
      <div class="vm-stats-gamesnav-item" data-game-id="1">1 <span>Haven</span></div>
      <div class="vm-stats-gamesnav-item" data-game-id="2">2 <span>Lotus</span></div>
    </div>
    <div class="match-streams-container">
      <a href="https://www.youtube.com/watch?v=aaa111">VOD 1</a>
      <a href="https://youtu.be/bbb222">VOD 2</a>
    </div>
    """
    vods = parse_vlr_match_vods(html)
    assert len(vods) == 2
    assert vods[0]["map_name"] == "haven"
    assert vods[1]["map_name"] == "lotus"


def test_parse_vlr_match_vods_empty_html():
    assert parse_vlr_match_vods("") == []
    assert parse_vlr_match_vods("<div>no links</div>") == []


@pytest.mark.asyncio
async def test_fetch_vlr_match_vods_uses_cache_on_hit(tmp_path: Path):
    cache_file = tmp_path / "vlr_vods" / "12345.json"
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    cache_file.write_text(
        '[{"game_index": 1, "map_name": "ascent", "url": "https://youtu.be/cached", "label": "Cached"}]',
        encoding="utf-8",
    )

    # 12345 isn't in the vlr.gg test fixtures, so any fetch would fail: the cache must answer.
    with patch("src.vlr.vod_scraper.cache_dir", return_value=tmp_path):
        vods = await fetch_vlr_match_vods("12345")

    assert len(vods) == 1
    assert vods[0]["url"] == "https://youtu.be/cached"


@pytest.mark.asyncio
async def test_fetch_vlr_match_vods_fetches_and_caches_on_miss(tmp_path: Path, monkeypatch):
    seen = []

    async def fake_fetch(url, ttl_s=None, client=None):  # all vlr.gg pages go through src.vlr.site
        seen.append(url)
        return SAMPLE_VLR_HTML

    monkeypatch.setattr("src.vlr.site.fetch_page", fake_fetch)
    with patch("src.vlr.vod_scraper.cache_dir", return_value=tmp_path):
        vods = await fetch_vlr_match_vods("99999")
        again = await fetch_vlr_match_vods("99999")

    assert seen == ["https://www.vlr.gg/99999"]
    assert len(vods) == 2 and again == vods
    assert (tmp_path / "vlr_vods" / "99999.json").is_file()


@pytest.mark.asyncio
async def test_fetch_vlr_match_vods_returns_empty_when_unreachable_or_not_an_id(tmp_path: Path):
    with patch("src.vlr.vod_scraper.cache_dir", return_value=tmp_path):
        assert await fetch_vlr_match_vods("40404") == []  # not in test fixtures -> vlr.gg unreachable
        assert await fetch_vlr_match_vods("vlr-c9-sen-2026") == []  # not a vlr.gg match id
