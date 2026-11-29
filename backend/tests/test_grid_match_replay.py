from src.api.routes import _merge_grid_replay


def test_merge_grid_replay_keeps_coach_ids_and_vod_and_labels_source():
    demo = {
        "series_id": "vlr-c9-sen-2026",
        "game_id": "1",
        "map": "ascent",
        "teams": {"T1": "Cloud9", "T2": "Sentinels"},
        "vod": {"url": "https://youtu.be/x", "r1_start_s": 380.0},
        "rounds": [{"n": 1, "vod_start_s": 382.75, "vod_end_s": 467.0}],
    }
    game = {"series_id": "2775984", "game_id": "g-uuid", "map": "ascent", "event": "VCT Americas - Stage 1 2025",
            "stage": "Playoffs", "date": "2025-04-25T00:00:00Z", "teams": "Sentinels vs Cloud9"}
    grid = {"map": "ascent", "bounds": {"min": {"x": -1, "y": -1}, "max": {"x": 1, "y": 1}},
            "teams": {"79": "Cloud9", "1079": "Sentinels"},
            "rounds": [{"n": 1, "frames": [{"t": 0, "p": {}}]}, {"n": 2, "frames": []}]}
    out = _merge_grid_replay(demo, game, grid)
    assert out["series_id"] == "vlr-c9-sen-2026" and out["vod"]["r1_start_s"] == 380.0
    assert out["teams"] == {"79": "Cloud9", "1079": "Sentinels"} and out["bounds"] == grid["bounds"]
    assert out["rounds"][0]["vod_start_s"] == 382.75 and "vod_start_s" not in out["rounds"][1]
    assert out["coord_space"] == "world"
    assert out["source"] == {"provider": "grid", "series_id": "2775984", "game_id": "g-uuid",
                             "event": "VCT Americas - Stage 1 2025", "date": "2025-04-25",
                             "teams": "Sentinels vs Cloud9"}
    assert out["matched_by"] == "GRID VCT Americas - Stage 1 2025 (Playoffs 2025-04-25)"


def test_find_grid_game_matches_teams_and_map_from_local_grid_catalog():
    from src.scouting.match_replay import find_grid_game

    g = find_grid_game("Cloud9", "Sentinels", "ascent")
    assert g is not None and g["series_id"] == "2775984" and g["map"] == "ascent"
    assert find_grid_game("Cloud9", "Sentinels", "bind") is None
