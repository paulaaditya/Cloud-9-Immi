"""VLRClient builds details/logs models from real vlr.gg pages (snapshotted, see conftest.py)."""

import pytest

from src.data.vlr_client import MatchNotFound, VLRClient


@pytest.mark.asyncio
async def test_details_from_match_page():
    d = (await VLRClient().get_match_details("475898")).data
    assert d.match_id == "475898" and d.event["name"] == "VCT 2025: Americas Stage 1"
    assert [(t.name, t.score, t.is_winner) for t in d.teams] == [("Sentinels", 2, True), ("Cloud9", 0, False)]
    assert [(m.map_id, m.name) for m in d.maps] == [("1", "Ascent"), ("2", "Pearl")]
    assert len(d.maps[0].stats) == 10


@pytest.mark.asyncio
async def test_logs_from_2d_replay_tab():
    logs = (await VLRClient().get_match_logs("475898", "1")).data
    assert logs.map == "Ascent" and len(logs.rounds) == 22
    r1 = logs.rounds[0]
    assert r1.round_number == 1 and r1.winning_team in ("Sentinels", "Cloud9")
    kills = [e for e in r1.events if e.type == "kill"]
    assert kills and all(e.killer and e.victim and ":" in e.time for e in kills)


@pytest.mark.asyncio
async def test_memory_cache_and_errors():
    client = VLRClient()
    a = await client.get_match_details("475898")
    assert await client.get_match_details("475898") is a
    with pytest.raises(MatchNotFound):
        await client.get_match_details("vlr-c9-sen-2026")
    with pytest.raises(MatchNotFound):
        await client.get_match_logs("475898", "5")
