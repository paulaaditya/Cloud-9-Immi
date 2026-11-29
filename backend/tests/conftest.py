"""Tests run offline against real vlr.gg pages snapshotted in tests/fixtures/vlr.

`index.json` maps each URL to a gzipped page (VCT hubs 2023-2026, the LOCK//IN 2023 and VCT 2025
Americas Stage 1 match lists, Sentinels vs Cloud9 475898 and KOI vs NRG 167348 with their 2D Replay
tabs, and Champions 2025 stats/agents). Any other URL behaves like vlr.gg being unreachable.
Re-snapshot with a script that calls src.vlr.site.fetch_page for the same URLs.
"""

import gzip
import json
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parent / "fixtures" / "vlr"
_INDEX = json.loads((FIXTURES / "index.json").read_text(encoding="utf-8"))


def fixture_page(url: str) -> str:
    return gzip.decompress((FIXTURES / _INDEX[url]).read_bytes()).decode("utf-8")


@pytest.fixture(autouse=True)
def _offline_vlr(monkeypatch, tmp_path):
    from src.api import routes
    from src.vlr import site

    async def fake_fetch(url, ttl_s=None, client=None):
        if url not in _INDEX:
            raise site.VlrSiteError(f"{url}: not in test fixtures")
        return fixture_page(url)

    monkeypatch.setattr(site, "fetch_page", fake_fetch)
    monkeypatch.setattr(site, "_catalog_cache", {"at": 0.0, "rows": None})
    monkeypatch.setattr("src.vod.preprocessor.cache_dir", lambda: tmp_path / "vod-cache")
    monkeypatch.setattr("src.vlr.vod_scraper.cache_dir", lambda: tmp_path / "vod-cache")
    monkeypatch.setattr(routes, "discover_youtube_vod", lambda *a, **k: None)
    monkeypatch.setattr(routes.vlr_client, "_cache", {})


@pytest.fixture(autouse=True)
def _no_grid_replay_override(monkeypatch):
    """Endpoint tests exercise the vlr.gg replay; GRID matching is tested separately."""
    monkeypatch.setattr("src.api.routes._grid_replay_for", lambda *a, **k: None)
