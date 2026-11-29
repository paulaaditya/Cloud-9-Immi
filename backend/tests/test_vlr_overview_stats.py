from src.vlr.logs_scraper import parse_overview_stats


def _row(name, tag, agent, acs, k, d, a, kast, adr, hsp, fk, fd):
    def cell(col, v):
        return f'<div class="ovw-cell" data-col="{col}"><span class="stats-sq"><span class="side mod-both">{v}</span><span class="side mod-t">0</span></span></div>'

    return (
        '<div class="ovw-row"><div class="ovw-cell mod-player"><a href="/player/1/x">'
        f'<div class="ovw-player-name text-of">{name}</div><div class="ovw-player-tag">{tag}</div></a></div>'
        f'<div class="ovw-cell mod-agents"><span class="stats-sq mod-agent small"><img src="/a.png" alt="{agent.lower()}" title="{agent}"></span></div>'
        + cell("acs", acs)
        + f'<div class="ovw-cell mod-kda"><span class="ovw-kda-stat" data-col="kills"><span class="side mod-both">{k}</span></span>'
        f'<span class="ovw-kda-stat" data-col="deaths"><span class="side mod-both">{d}</span></span>'
        f'<span class="ovw-kda-stat" data-col="assists"><span class="side mod-both">{a}</span></span></div>'
        + cell("kast", kast) + cell("adr", adr) + cell("hsp", hsp) + cell("fb", fk) + cell("fd", fd)
        + "</div>"
    )


def _game(gid, map_name, t1, s1, t2, s2, rows1, rows2):
    return (
        f'<div class="vm-stats-game " data-game-id="{gid}"><div class="vm-stats-game-header">'
        f'<div class="team"><div class="score mod-win">{s1} </div><div><div class="team-name">{t1}</div></div></div>'
        f'<div class="map"><div class="map-name"><span style="x">{map_name} <span class="picked">PICK</span></span></div></div>'
        f'<div class="team mod-right"><div><div class="team-name">{t2}</div></div><div class="score ">{s2}</div></div></div>'
        '<div class="ovw-table"><div class="ovw-row mod-head"></div>' + "".join(rows1) + "</div>"
        '<div class="ovw-table"><div class="ovw-row mod-head"></div>' + "".join(rows2) + "</div></div>"
    )


PAGE = (
    '<div class="vm-stats-game mod-active" data-game-id="all"></div>'
    + _game(
        "213490", "Ascent", "Sentinels", 13, "Cloud9", 9,
        [_row("zekken", "SEN", "Jett", 305, 24, 14, 5, "82%", 185, "21%", 7, 5)],
        [_row("mitch", "C9", "Sova", 275, 23, 15, 5, "73%", 176, "25%", 4, 1)],
    )
    + '<div class="vm-stats-game " data-game-id="213492"><div class="vm-stats-game-header"></div></div>'
)


def test_parses_each_played_map_scoreboard():
    maps = parse_overview_stats(PAGE)
    assert list(maps) == ["ascent"]
    asc = maps["ascent"]
    assert asc["game_id"] == "213490"
    assert asc["score"] == {"Sentinels": 13, "Cloud9": 9}
    z = asc["player_stats"]["zekken"]
    assert z["team"] == "Sentinels" and z["agent"] == "Jett"
    assert (z["acs"], z["k"], z["d"], z["a"], z["kd_diff"]) == (305, 24, 14, 5, 10)
    assert (z["kast"], z["adr"], z["hs_percent"], z["fk"], z["fd"], z["fk_fd_diff"]) == ("82%", 185.0, "21%", 7, 5, 2)
    assert asc["player_stats"]["mitch"]["team"] == "Cloud9"


def test_series_score_counts_maps_won():
    from src.api.routes import series_score

    maps = {
        "ascent": {"score": {"Sentinels": 13, "Cloud9": 9}},
        "pearl": {"score": {"Sentinels": 13, "Cloud9": 9}},
    }
    assert series_score(maps) == {"Sentinels": 2, "Cloud9": 0}
    assert series_score({"bind": {"score": {"A": 10, "B": 13}}, "lotus": {"score": {"A": 13, "B": 5}}}) == {"A": 1, "B": 1}
