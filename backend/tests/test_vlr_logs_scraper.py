import html
import json

from src.vlr.logs_scraper import (
    apply_vlr_replay,
    build_replay_rounds,
    parse_logs_page,
)

ROUND_DATA = {
    "atk": 1,
    "players": {
        "11": [1, "jett", "Alpha"],
        "12": [1, "sova", "Bravo"],
        "21": [2, "omen", "Charlie"],
        "22": [2, "killjoy", "Delta"],
    },
    "events": [
        {"t": "0:47", "type": "kill", "by": 21, "team": 2, "pos": [600, 700], "from": [500, 650],
         "vid": 11, "victim": "Alpha",
         "locs": [[11, 600, 700, 90], [12, 610, 720, 0], [21, 500, 650, 270], [22, 300, 300, 180]]},
        {"t": "1:02", "type": "plant", "by": 12, "team": 1, "pos": [620, 730],
         "locs": [[12, 620, 730, 45], [21, 520, 660, 270], [22, 310, 320, 180]]},
        {"t": "1:30", "type": "defuse", "by": 22, "team": 2, "pos": [621, 731],
         "locs": [[22, 621, 731, 0]]},
    ],
    "boom": None,
}

PAGE = f"""
<a href="/1/x/?game=all&tab=logs" class="vm-stats-gamesnav-item js-map-switch mod-all" data-game-id="all">All Maps</a>
<a href="/1/x/?game=555&tab=logs" class="vm-stats-gamesnav-item js-map-switch mod-active" data-game-id="555"><div>1</div> Haven</a>
<a href="/1/x/?game=556&tab=logs" class="vm-stats-gamesnav-item js-map-switch" data-game-id="556"><div>2</div> Abyss</a>
<div class="vm-stats-game " data-game-id="all"><div class="lg-empty">No 2D replay</div></div>
<div class="vm-stats-game mod-active" data-game-id="555">
  <div class="vlr-rounds-row-col js-lg-round mod-won-def" data-round="1" title="Round 1: Team A 0 &ndash; 1 Team B, Defuse">
    <div class="rnd-num">1</div><div class="rnd-sq "></div>
    <div class="rnd-sq mod-win mod-ct"><img src="/img/vlr/game/round/defuse.webp"></div>
  </div>
  <div class="lg-round mod-active" data-round="1">
    <span class="lg-band-name" title="Team A">Team A</span><span class="lg-band-name" title="Team B">Team B</span>
    <div class="lg-mir-row"><span class="lg-mir-name">Alpha</span><span class="lg-mir-left" title="x">150</span>
      <span class="lg-kit-spent" title="y">&minus;3,900</span><img src="/img/vlr/game/armor/heavy.png">
      <img class="lg-kit-gun" src="/img/vlr/game/weapons/trim/vandal.png" title="Vandal"></div>
    <div class="lg-map" data-at="0" data-map='{html.escape(json.dumps(ROUND_DATA), quote=False)}'>
      <svg><image href="/img/vlr/game/minimap/dark/haven.png?v=1"></image></svg>
    </div>
  </div>
</div>
"""


def test_parse_logs_page_reads_rounds_outcomes_and_loadouts():
    parsed = parse_logs_page(PAGE)
    assert parsed["game_id"] == "555"
    assert parsed["map"] == "haven"
    assert parsed["teams"] == ["Team A", "Team B"]
    assert [g["map"] for g in parsed["games"]] == ["haven", "abyss"]
    (r,) = parsed["rounds"]
    assert r["outcome"] == {"winner_idx": 2, "winner_side": "defender", "end_type": "defuse",
                            "title": "Round 1: Team A 0 – 1 Team B, Defuse"}
    assert r["loadouts"]["alpha"] == {"money": 150, "spent": 3900, "armor": 50, "weapon": "vandal"}


def test_build_replay_rounds_maps_events_to_kills_frames_and_spike():
    (rnd,) = build_replay_rounds(parse_logs_page(PAGE))
    assert rnd["sides"] == {"T1": "attacker", "T2": "defender"}
    assert rnd["winner"] == "T2" and rnd["end"]["type"] == "defuse"
    (kill,) = rnd["kills"]
    assert kill == {"t": 47.0, "kid": "21", "vid": "11", "ktid": "T2", "vtid": "T1", "weapon": None, "weapon_icon": None, "weapon_kind": None,
                    "kx": 500, "ky": 650, "vx": 600, "vy": 700, "first": True}
    assert rnd["plant"] == {"t": 62.0, "pid": "12", "tid": "T1", "x": 620, "y": 730}
    assert [f["t"] for f in rnd["frames"]] == [47.0, 62.0, 90.0]
    assert rnd["frames"][0]["p"]["22"] == [300.0, 300.0]
    assert [s["kind"] for s in rnd["spike"]] == ["plant", "defuse"]
    alpha = next(p for p in rnd["players"] if p["name"] == "Alpha")
    assert alpha["weapons"] == ["vandal"] and alpha["money"] == 150 and alpha["tid"] == "T1"
    # facing 90 degrees -> pointing down the minimap (+y)
    aim = next(a for a in rnd["aims"] if a["pid"] == "11")
    assert abs(aim["dx"]) < 1e-9 and abs(aim["dy"] - 1) < 1e-9


def test_apply_vlr_replay_switches_to_minimap_space_and_keeps_vod():
    parsed = parse_logs_page(PAGE)
    parsed.update({"vlr_match_id": "1", "url": "https://www.vlr.gg/1/?game=555&tab=logs"})
    demo = {"series_id": "demo", "game_id": "1", "map": "haven", "teams": {"T1": "x", "T2": "y"},
            "vod": {"url": "https://youtu.be/abc"}, "rounds": [{"n": 1, "vod_start_s": 380.0}]}
    out = apply_vlr_replay(demo, parsed)
    assert out["coord_space"] == "minimap" and out["bounds"]["max"] == {"x": 1024.0, "y": 1024.0}
    assert out["teams"] == {"T1": "Team A", "T2": "Team B"}
    assert out["vod"] == {"url": "https://youtu.be/abc"} and out["series_id"] == "demo"
    assert out["rounds"][0]["frames_hold"] is True and out["rounds"][0]["vod_start_s"] == 380.0
    assert out["source"]["vlr_match_id"] == "1"
