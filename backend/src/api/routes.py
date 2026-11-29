from typing import Any, Dict, List, Optional
import logging
import re

import httpx
from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, field_validator

from src.ai import match_analyst
from src.analytics.vlr_mistake_detector import detect_vlr_round_mistakes
from src.coaching.llm_coach import LLMCoachService
from src.coaching.prescription import generate_prescribed_drills
from src.coaching.report_card import build_player_report_cards
from src.data.vlr_client import MatchNotFound, VLRClient
from src.data.vlr_parser import normalize_vlr_series
from src.models.vlr_models import VLRPlayerStat
from src.vlr.replay_builder import _resolve_map_name, _resolve_teams, build_vlr_replay
from src.vlr.vod_scraper import fetch_vlr_match_vods
from src.vlr import site
from src.vlr.logs_scraper import apply_vlr_replay, fetch_vlr_match_stats
from src.scouting.match_stats import get_game_stats as get_grid_game_stats
from src.scouting.match_replay import find_grid_game
from src.scouting.replay import build_replay as build_grid_replay
from src.vod.discovery import discover_youtube_vod
from src.vod.preprocessor import load_vod_analysis, run_vod_preprocessing
from src.vod.round_tracker import analyze_youtube_vod_rounds

router = APIRouter(prefix="/api/v1")
log = logging.getLogger(__name__)
vlr_client = VLRClient()
llm_coach = LLMCoachService(model_backend="mock")


def _norm(s: Optional[str]) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def _catalog_entry(m: Dict[str, Any]) -> Dict[str, Any]:
    s1, s2 = m.get("team1_score"), m.get("team2_score")
    is_c9 = "cloud9" in (_norm(m["team1"]), _norm(m["team2"]))
    return {
        "series_id": m["match_id"],
        "teams": f"{m['team1']} vs {m['team2']}",
        "team1_name": m["team1"],
        "team2_name": m["team2"],
        "team1_score": s1,
        "team2_score": s2,
        "score": f"{s1} - {s2}" if s1 is not None and s2 is not None else None,
        "winner": m.get("winner"),
        "event": m["event"],
        "event_name": m["event"],
        "event_id": m["event_id"],
        "year": m["year"],
        "region": m["region"],
        "stage": m["stage"],
        "round": " - ".join(x for x in (m.get("phase"), m.get("round")) if x),
        "date": m.get("date"),
        "is_cloud9": is_c9,
        "is_c9_match": is_c9,
    }


@router.get("/featured-series", response_model=List[Dict[str, Any]])
@router.get("/series/featured", response_model=List[Dict[str, Any]])
async def get_featured_series_endpoint(
    team: Optional[str] = Query(None, description="Only matches with this team"),
    event: Optional[str] = Query(None, description="Event id or part of its name"),
    year: Optional[int] = Query(None, description="VCT season"),
    region: Optional[str] = Query(None, description="Americas, EMEA, Pacific, China or International"),
    stage: Optional[str] = Query(None, description="Kickoff, Stage 1, Stage 2, League, Masters ..., Champions, LOCK//IN"),
    start_date: Optional[str] = Query(None, description="On or after YYYY-MM-DD"),
    end_date: Optional[str] = Query(None, description="On or before YYYY-MM-DD"),
    search: Optional[str] = Query(None, description="Free text over teams and event"),
    limit: int = Query(5000, ge=1, le=5000),
):
    """Every completed VCT league and international match since LOCK//IN 2023, from vlr.gg."""
    try:
        rows = await site.get_catalog()
    except site.VlrSiteError as exc:
        raise HTTPException(status_code=502, detail=f"vlr.gg unavailable: {exc}")
    out = []
    for m in rows:
        if team and _norm(team) not in (_norm(m["team1"]), _norm(m["team2"])):
            continue
        if event and event != m["event_id"] and event.lower() not in m["event"].lower():
            continue
        if year and m["year"] != year:
            continue
        if region and region.lower() != m["region"].lower():
            continue
        if stage and stage.lower() not in m["stage"].lower():
            continue
        if start_date and (m.get("date") or "") < start_date:
            continue
        if end_date and (m.get("date") or "9999") > end_date:
            continue
        if search:
            hay = f"{m['team1']} {m['team2']} {m['event']} {m['stage']} {m['region']}".lower()
            if not all(w in hay for w in search.lower().split()):
                continue
        out.append(_catalog_entry(m))
        if len(out) >= limit:
            break
    return out


@router.get("/vlr/img")
async def get_vlr_icon(path: str = Query(..., description="vlr.gg kill-feed icon path, e.g. /img/vlr/game/weapons/trim/ghost.png")):
    """vlr.gg's kill-feed icons (weapons, abilities, causes), proxied because vlr.gg blocks hotlinking."""
    data = await site.get_icon(path)
    if data is None:
        raise HTTPException(status_code=404, detail="Not a vlr.gg kill-feed icon")
    media = "image/webp" if path.endswith(".webp") else "image/png"
    return Response(content=data, media_type=media, headers={"Cache-Control": "public, max-age=604800"})


@router.get("/events", response_model=List[Dict[str, Any]])
async def get_events_endpoint():
    """The VCT events the catalog covers (from the vlr.gg season hubs), newest first."""
    try:
        return await site.get_vct_events()
    except site.VlrSiteError as exc:
        raise HTTPException(status_code=502, detail=f"vlr.gg unavailable: {exc}")


@router.get("/series/{series_id}/coaching-report")
async def get_coaching_report(
    series_id: str,
    game_index: Optional[int] = Query(
        0, description="Select specific game index (0-based) of the series"
    ),
    target_team: Optional[str] = Query(
        None, description="Target team name to attribute mistakes for. Defaults to team1."
    ),
):
    """Delegate series route directly to VLR coaching report."""
    game_id_str = str((game_index or 0) + 1)
    actual_target_team = target_team if isinstance(target_team, str) else None
    return await get_vlr_coaching_report(
        match_id=series_id, game_id=game_id_str, target_team=actual_target_team
    )


@router.get("/llm/health")
async def get_llm_health():
    """Return backend status and model info for local SLM coaching service."""
    return {
        "status": "healthy",
        "backend": llm_coach.model_backend,
        "model_path": llm_coach.model_path,
        "ollama_url": llm_coach.ollama_url,
    }


async def _load_match(match_id: str, game_id: Optional[str]):
    """(details, logs) for one map of a real vlr.gg match; 404 when vlr.gg has no such map."""
    try:
        details = await vlr_client.get_match_details(match_id)
        logs = await vlr_client.get_match_logs(match_id, game_id=str(game_id or "1"))
    except MatchNotFound as e:
        raise HTTPException(status_code=404, detail=str(e))
    except site.VlrSiteError as e:
        raise HTTPException(status_code=502, detail=f"vlr.gg unavailable: {e}")
    return details, logs


@router.get("/vlr/match/{match_id}/coaching-report")
async def get_vlr_coaching_report(
    match_id: str,
    game_id: Optional[str] = Query("1", description="Game index or map ID"),
    target_team: Optional[str] = Query(
        None, description="Target team name to attribute mistakes for. Defaults to team1."
    ),
):
    """Generate comprehensive coaching report for a VLR match."""
    details, logs = await _load_match(match_id, game_id)

    active_game_id = str(game_id or "1")
    parsed = normalize_vlr_series(logs, details)

    # Extract player stats dictionary for active map
    player_stats_map: Dict[str, VLRPlayerStat] = {}
    if details and details.data.maps:
        matched_map = next((m for m in details.data.maps if str(m.map_id) == active_game_id), None)
        target_map = matched_map or details.data.maps[0]
        for s in target_map.stats:
            player_stats_map[s.player] = s

    all_mistakes = []
    round_insights = []
    coach_team = (
        target_team
        if isinstance(target_team, str) and target_team.strip()
        else parsed.team1_name
    )

    active_game = next((g for g in parsed.games if str(g.game_id) == active_game_id), None)
    if not active_game and parsed.games:
        active_game = parsed.games[0]

    if active_game:
        for r in active_game.rounds:
            round_mistakes = detect_vlr_round_mistakes(
                r, player_stats_map, target_team=coach_team
            )
            all_mistakes.extend(round_mistakes)
            insight = await llm_coach.generate_round_insight(
                r, round_mistakes, player_stats_map
            )
            round_insights.append(insight)

    # Calculate selected game index
    selected_index = 0
    for idx, g in enumerate(parsed.games):
        if str(g.game_id) == active_game_id:
            selected_index = idx
            break

    # Construct roster dictionary for report card enrichment
    roster_dict = {
        name: {
            "player_name": name,
            "character_name": stat.agent or "Agent",
            "team_name": stat.team or coach_team,
        }
        for name, stat in player_stats_map.items()
    }

    cards = build_player_report_cards(all_mistakes, roster=roster_dict)
    drills = generate_prescribed_drills(all_mistakes)

    return {
        "series_id": parsed.series_id,
        "team1_name": parsed.team1_name,
        "team2_name": parsed.team2_name,
        "total_games": len(parsed.games),
        "selected_game_index": selected_index,
        "games": parsed.games,
        "player_stats": player_stats_map,
        "total_mistakes_detected": len(all_mistakes),
        "mistakes": all_mistakes,
        "player_reports": cards,
        "prescribed_drills": drills,
        "round_insights": round_insights,
    }


@router.get("/vlr/match/{match_id}/round/{round_num}/insight")
async def get_vlr_round_insight(
    match_id: str,
    round_num: int,
    game_id: Optional[str] = Query("1", description="Game index or map ID"),
    target_team: Optional[str] = Query(
        None, description="Target team name to attribute mistakes for. Defaults to team1."
    ),
):
    """Generate tactical coaching insight for a specific round of a VLR match."""
    details, logs = await _load_match(match_id, game_id)

    active_game_id = str(game_id or "1")
    parsed = normalize_vlr_series(logs, details)

    player_stats_map: Dict[str, VLRPlayerStat] = {}
    if details and details.data.maps:
        matched_map = next((m for m in details.data.maps if str(m.map_id) == active_game_id), None)
        target_map = matched_map or details.data.maps[0]
        for s in target_map.stats:
            player_stats_map[s.player] = s

    active_game = next((g for g in parsed.games if str(g.game_id) == active_game_id), None)
    if not active_game and parsed.games:
        active_game = parsed.games[0]

    if not active_game:
        raise HTTPException(
            status_code=404, detail=f"No games found for match {match_id}"
        )

    target_round = next((r for r in active_game.rounds if r.round_number == round_num), None)
    if not target_round:
        raise HTTPException(
            status_code=404,
            detail=f"Round {round_num} not found in match {match_id} (game {active_game_id})",
        )

    coach_team = (
        target_team
        if isinstance(target_team, str) and target_team.strip()
        else parsed.team1_name
    )
    round_mistakes = detect_vlr_round_mistakes(
        target_round, player_stats_map, target_team=coach_team
    )
    insight = await llm_coach.generate_round_insight(
        target_round, round_mistakes, player_stats_map
    )
    return insight


@router.get("/stats/overview")
async def get_season_stats_overview(
    event_id: Optional[str] = Query(None, description="vlr.gg event id; defaults to the latest completed event"),
):
    """Event-wide player, map and agent stats, straight from vlr.gg's event stats/agents pages."""
    try:
        events = await site.get_vct_events()
        done = [e for e in events if e.get("status") != "upcoming"]
        ev = next((e for e in done if e["event_id"] == str(event_id)), None) if event_id else None
        if ev is None:
            if event_id:
                raise HTTPException(status_code=404, detail=f"Event {event_id} is not a covered VCT event")
            ev = next((e for e in events if e.get("status") == "completed"), done[0] if done else None)
        if ev is None:
            raise HTTPException(status_code=404, detail="No VCT events found")
        stats = await site.get_event_stats(ev["event_id"], completed=ev.get("status") == "completed")
        matches = [m for m in await site.get_catalog() if m["event_id"] == ev["event_id"]]
    except site.VlrSiteError as exc:
        raise HTTPException(status_code=502, detail=f"vlr.gg unavailable: {exc}")
    total = stats["maps_played"] or sum(m["played"] for m in stats["maps"])
    return {
        "event": ev,
        "events": done,
        "matches": len(matches),
        "maps_played": total,
        "maps": [
            {**m, "pick_rate": round(100 * m["played"] / total, 1) if total else 0.0}
            for m in sorted(stats["maps"], key=lambda r: -r["played"])
        ],
        "players": stats["players"],
        "agents": stats["agents"],
        "source": f"https://www.vlr.gg/event/stats/{ev['event_id']}",
    }


class MomentPin(BaseModel):
    surface: str
    x: float
    y: float
    world_x: Optional[float] = None
    world_y: Optional[float] = None
    region: Optional[str] = None
    label: Optional[str] = None
    note: Optional[str] = None


class ChatRequest(BaseModel):
    message: str
    series_id: Optional[str] = None
    game_index: int = 0
    round_number: Optional[int] = None
    replay_t: Optional[float] = None
    vod_t: Optional[float] = None
    pin: Optional[MomentPin] = None

    @field_validator("message")
    @classmethod
    def _non_empty(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("message must not be empty")
        return v.strip()


class RoundAnalysisRequest(BaseModel):
    series_id: str
    game_index: int = 0
    round_number: int


async def _match_context(series_id: str, game_index: int, round_number: Optional[int] = None) -> str:
    """Raw match facts (scoreboard, rounds) for the local model. No detector output is included."""
    game_id = str(game_index + 1)
    details, logs = await _load_match(series_id, game_id)
    parsed = normalize_vlr_series(logs, details)
    stats: Dict[str, VLRPlayerStat] = {}
    if details and details.data.maps:
        matched = next((m for m in details.data.maps if str(m.map_id) == game_id), None)
        for s in (matched or details.data.maps[0]).stats:
            stats[s.player] = s
    return match_analyst.build_match_context(parsed, game_index, stats, round_number)


@router.post("/chat")
async def post_chat(req: ChatRequest):
    """Answer a coach question with the local model, grounded in VLR match data."""
    context = (
        await _match_context(req.series_id, req.game_index, req.round_number)
        if req.series_id
        else "No match is selected."
    )
    result = await run_in_threadpool(match_analyst.analyze, req.message, context)
    return {
        "available": result["available"],
        "model": result.get("model"),
        "reply": result.get("text") or f"The local model is unavailable: {result.get('reason')}",
    }


@router.post("/analysis/round")
async def post_round_analysis(req: RoundAnalysisRequest):
    """Local-model debrief for one round of one map."""
    context = await _match_context(req.series_id, req.game_index, req.round_number)
    if f"Round {req.round_number}:" not in context:
        raise HTTPException(status_code=404, detail=f"Round {req.round_number} not found")
    question = (
        f"Debrief round {req.round_number}: what decided it, who made the key plays or errors, "
        "and what should the team change."
    )
    result = await run_in_threadpool(match_analyst.analyze, question, context)
    return {
        "available": result["available"],
        "model": result.get("model"),
        "text": result.get("text"),
        "reason": result.get("reason"),
    }


@router.get("/vlr/match/{match_id}/replay")
async def get_vlr_match_replay(
    match_id: str,
    game_id: Optional[str] = Query("1", description="1-based index of a played map"),
):
    """2D replay for one map of a real vlr.gg match.

    1) GRID telemetry for this exact game when the GRID set has it (continuous positions, HP, utility);
    2) otherwise vlr.gg's own 2D Replay (everyone's position at every kill / plant / defuse).
    The VOD comes from the match page's links (or a YouTube search when vlr.gg lists none).
    """
    active_game_id = str(game_id or "1")
    details, logs = await _load_match(match_id, game_id)

    teams, _ = _resolve_teams(logs, details)
    map_name = _resolve_map_name(logs, details, active_game_id)
    event_name = str((details.data.event or {}).get("name") or "")

    vod_links = await fetch_vlr_match_vods(match_id)
    vod_entry = None
    if not any(v.get("game_index") == int(active_game_id) for v in vod_links):
        vod_entry = await run_in_threadpool(
            discover_youtube_vod, match_id, teams["T1"], teams["T2"], map_name, event_name
        )

    cached_analysis = load_vod_analysis(match_id, map_name)
    round_timestamps = cached_analysis.get("round_timestamps") if cached_analysis else None
    if vod_entry is not None and cached_analysis is not None:
        if cached_analysis.get("r1_start_s"):
            vod_entry["r1_start_s"] = float(cached_analysis["r1_start_s"])
        if cached_analysis.get("round_nudges"):
            vod_entry["round_nudges"] = {int(k): float(v) for k, v in cached_analysis["round_nudges"].items()}
        if cached_analysis.get("minimap_windows"):
            vod_entry["minimap_windows"] = [tuple(w) for w in cached_analysis["minimap_windows"]]

    base = build_vlr_replay(
        logs,
        details,
        vod_links=vod_links,
        round_timestamps=round_timestamps,
        vod_entry=vod_entry,
    )
    board = await _vlr_scoreboard(match_id, map_name)

    grid = await run_in_threadpool(_grid_replay_for, teams["T1"], teams["T2"], map_name, details.data.date)
    if grid is not None:
        merged = _merge_grid_replay(base, *grid)
        merged["scoreboard"] = board or await _grid_scoreboard(grid[0])
        return {"matched": True, **merged}

    try:
        parsed = await vlr_client.get_parsed_logs(match_id, active_game_id)
    except (MatchNotFound, site.VlrSiteError) as exc:
        log.info("vlr.gg 2D replay unavailable for %s map %s: %s", match_id, active_game_id, exc)
        parsed = None
    if not parsed or not parsed.get("rounds"):
        return {"matched": False, "reason": "vlr.gg has no 2D replay for this map", "scoreboard": board}
    replay = apply_vlr_replay(base, parsed)
    replay["scoreboard"] = board
    return {"matched": True, **replay}


async def _vlr_scoreboard(vlr_id: Optional[str], map_name: Optional[str]) -> Optional[Dict[str, Any]]:
    """The real vlr.gg scoreboard (ACS, K/D/A, KAST, ADR, HS%, FK/FD) for one map of a match."""
    if not vlr_id or not map_name:
        return None
    try:
        maps = await fetch_vlr_match_stats(str(vlr_id))
    except Exception as exc:
        log.info("vlr.gg scoreboard unavailable for %s: %s", vlr_id, exc)
        return None
    entry = (maps or {}).get(map_name.strip().lower())
    if not entry:
        return None
    return {
        "provider": "vlr",
        "url": f"https://www.vlr.gg/{vlr_id}/?game={entry['game_id']}",
        "score": entry["score"],
        "series": series_score(maps or {}),
        "player_stats": entry["player_stats"],
    }


def series_score(maps: Dict[str, Dict[str, Any]]) -> Dict[str, int]:
    """Maps won per team across every played map of a real vlr.gg match."""
    won: Dict[str, int] = {}
    for m in maps.values():
        score = m.get("score") or {}
        for team in score:
            won.setdefault(team, 0)
        if len(score) == 2:
            (a, sa), (b, sb) = score.items()
            if sa != sb:
                won[a if sa > sb else b] += 1
    return won


async def _grid_scoreboard(game: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Scoreboard computed from the GRID feed (exact K/D/A, KAST, HS%, FK/FD; ADR/ACS count health
    damage only, so they run a little low). Used only when vlr.gg's own scoreboard is unavailable."""
    try:
        computed = await run_in_threadpool(get_grid_game_stats, game["series_id"], game["game_id"])
    except Exception as exc:
        log.warning("GRID scoreboard failed for %s: %s", game.get("series_id"), exc)
        return None
    if not computed:
        return None
    return {"provider": "grid", "score": computed["score"], "player_stats": computed["player_stats"]}


def _grid_replay_for(team1: str, team2: str, map_name: str, when: Optional[str] = None):
    """(grid_game_info, grid_replay) for this exact game (same teams, map and date), or None."""
    try:
        game = find_grid_game(team1, team2, map_name, when=when)
        if game is None:
            return None
        rep = build_grid_replay(game["series_id"], game["game_id"])
        return (game, rep) if rep and rep.get("rounds") else None
    except Exception as exc:  # missing GRID files must never break the coach replay
        log.warning("GRID replay unavailable for %s vs %s on %s: %s", team1, team2, map_name, exc)
        return None


def _merge_grid_replay(base: Dict[str, Any], game: Dict[str, Any], grid: Dict[str, Any]) -> Dict[str, Any]:
    """GRID rounds/teams/bounds under the vlr.gg match id, keeping its VOD + VOD round timing."""
    base_by_n = {r.get("n"): r for r in base.get("rounds") or []}
    rounds = []
    for r in grid["rounds"]:
        d = base_by_n.get(r.get("n")) or {}
        extra = {k: d[k] for k in ("vod_start_s", "vod_end_s") if d.get(k) is not None}
        rounds.append({**r, **extra})
    date = (game.get("date") or "")[:10]
    return {
        **base,
        "map": grid.get("map") or base.get("map"),
        "bounds": grid.get("bounds"),
        "teams": grid.get("teams") or base.get("teams"),
        "rounds": rounds,
        "coord_space": "world",
        "matched_by": f"GRID {game['event']} ({game.get('stage') or ''} {date})".replace(" ()", ""),
        "source": {
            "provider": "grid",
            "series_id": game["series_id"],
            "game_id": game["game_id"],
            "event": game["event"],
            "date": date,
            "teams": game.get("teams"),
        },
    }


class AnalyzeVodUrlRequest(BaseModel):
    series_id: str
    map_name: str
    youtube_url: str
    expected_rounds: int = 24


@router.post("/vod-analysis/analyze-url")
async def post_analyze_vod_url(req: AnalyzeVodUrlRequest):
    """Run or return cached HUD timer OCR round detection for a YouTube VOD URL."""
    cached = load_vod_analysis(req.series_id, req.map_name)
    if cached is not None and cached.get("round_timestamps"):
        return cached
    try:
        return await run_in_threadpool(
            analyze_youtube_vod_rounds,
            req.series_id,
            req.map_name,
            req.youtube_url,
            req.expected_rounds,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"VOD round analysis failed: {exc}") from exc


@router.get("/vod-analysis")
async def vod_analysis(
    series_id: str = Query(..., description="Series or match ID"),
    map_name: str = Query(..., description="Map slug, e.g. ascent"),
    force: bool = Query(False, description="Re-run pre-processing even if cache exists"),
):
    """Return cached VOD minimap windows and r1_start_s for the given series and map."""
    if not force:
        cached = load_vod_analysis(series_id, map_name)
        if cached is not None:
            return cached
        raise HTTPException(
            status_code=404,
            detail=f"No VOD analysis cached for {series_id}/{map_name}. Run with force=true to process.",
        )

    vods = await fetch_vlr_match_vods(series_id)
    entry = next((v for v in vods if (v.get("map_name") or "").lower() == map_name.lower()), None)
    if entry is None:
        raise HTTPException(status_code=404, detail=f"vlr.gg lists no VOD for {series_id}/{map_name}")

    try:
        return await run_in_threadpool(
            run_vod_preprocessing,
            series_id=series_id,
            map_name=map_name,
            youtube_url=entry["url"],
            rounds=[],
            force=True,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"VOD pre-processing failed: {exc}") from exc
