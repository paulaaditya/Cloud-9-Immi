import json
from unittest.mock import MagicMock, patch

from src.vod.discovery import discover_youtube_vod


def test_discover_youtube_vod_returns_cached_hit_without_calling_ytdlp(tmp_path):
    yt_dir = tmp_path / "yt_vods"
    yt_dir.mkdir(parents=True, exist_ok=True)
    cached_payload = {
        "url": "https://www.youtube.com/watch?v=cached12345",
        "title": "Cloud9 vs LOUD - Haven - VCT Americas",
        "channel": "VALORANT Champions Tour Americas",
        "r1_start_s": 0.0,
    }
    (yt_dir / "vlr-c9-loud_haven.json").write_text(json.dumps(cached_payload), encoding="utf-8")

    with patch("src.vod.discovery.cache_dir", return_value=tmp_path), \
         patch("yt_dlp.YoutubeDL") as mock_ydl:
        result = discover_youtube_vod("vlr-c9-loud", "Cloud9", "LOUD", "haven")

    mock_ydl.assert_not_called()
    assert result is not None
    assert result["url"] == "https://www.youtube.com/watch?v=cached12345"
    assert result["r1_start_s"] == 0.0


def test_discover_youtube_vod_ranks_candidates_and_filters_duration(tmp_path):
    fake_entries = [
        {
            "id": "shortClip11",
            "url": "https://www.youtube.com/watch?v=shortClip11",
            "title": "Cloud9 vs LOUD Haven Highlights VCT",
            "channel": "VALORANT Highlights",
            "duration": 420,
        },
        {
            "id": "wrongMap222",
            "url": "https://www.youtube.com/watch?v=wrongMap222",
            "title": "C9 vs LOUD Abyss - VCT Americas",
            "channel": "VALORANT Champions Tour Americas",
            "duration": 2400,
        },
        {
            "id": "fullVod3333",
            "url": "https://www.youtube.com/watch?v=fullVod3333",
            "title": "C9 vs LOUD - Map 1 Haven - VCT Americas 2026 Kickoff",
            "channel": "VALORANT Champions Tour Americas",
            "duration": 2700,
        },
        {
            "id": "tooLong4444",
            "url": "https://www.youtube.com/watch?v=tooLong4444",
            "title": "C9 vs LOUD Haven Full 6 Hour Stream",
            "channel": "VALORANT Champions Tour Americas",
            "duration": 20000,
        },
    ]

    mock_ydl_inst = MagicMock()
    mock_ydl_inst.__enter__.return_value = mock_ydl_inst
    mock_ydl_inst.extract_info.return_value = {"entries": fake_entries}

    with patch("src.vod.discovery.cache_dir", return_value=tmp_path), \
         patch("yt_dlp.YoutubeDL", return_value=mock_ydl_inst) as mock_ydl_cls:
        result = discover_youtube_vod("vlr-c9-loud", "Cloud9", "LOUD", "Haven", "VCT Americas 2026 Kickoff")

    mock_ydl_cls.assert_called_once_with({"quiet": True, "no_warnings": True, "extract_flat": True})
    mock_ydl_inst.extract_info.assert_called_once_with(
        "ytsearch4:Cloud9 vs LOUD Haven VCT VOD", download=False
    )
    assert result is not None
    assert result["url"] == "https://www.youtube.com/watch?v=fullVod3333"
    assert result["channel"] == "VALORANT Champions Tour Americas"
    assert result["r1_start_s"] == 0.0

    cache_file = tmp_path / "yt_vods" / "vlr-c9-loud_Haven.json"
    # Verify normalized lowercase map cache path
    norm_cache_file = tmp_path / "yt_vods" / "vlr-c9-loud_haven.json"
    assert norm_cache_file.is_file() or cache_file.is_file()


def test_discover_youtube_vod_handles_errors_without_crashing_and_does_not_cache_miss(tmp_path):
    mock_ydl_inst = MagicMock()
    mock_ydl_inst.__enter__.return_value = mock_ydl_inst
    mock_ydl_inst.extract_info.side_effect = RuntimeError("Network failure")

    with patch("src.vod.discovery.cache_dir", return_value=tmp_path), \
         patch("yt_dlp.YoutubeDL", return_value=mock_ydl_inst):
        result = discover_youtube_vod("vlr-err", "Cloud9", "LOUD", "haven")

    assert result is None
    assert not (tmp_path / "yt_vods" / "vlr-err_haven.json").exists()
