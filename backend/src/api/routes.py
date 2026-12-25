from typing import Any, Dict, List, Literal, Optional
import json
import logging
import re
import time

import httpx
from fastapi import APIRouter, HTTPException, Query, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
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
from src.vlr.vod_scraper import fetch_vlr_match_vods, parse_youtube_time_s
from src.vlr import site
from src.vlr.logs_scraper import apply_vlr_replay, fetch_vlr_match_stats
from src.scouting.grid_service import (
    build_grid_coaching_report,
    build_grid_event_stats,
    build_grid_match_replay,
    build_grid_parsed_series,
    build_grid_scouting_context,
    list_grid_events,
    list_grid_series,
)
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
    stage: Optional[str] = Query(None, description="Kickoff, Stage 1, Stage 2, Masters, Champions"),
    start_date: Optional[str] = Query(None, description="On or after YYYY-MM-DD"),
    end_date: Optional[str] = Query(None, description="On or before YYYY-MM-DD"),
    search: Optional[str] = Query(None, description="Free text over teams, event, or maps"),
    limit: int = Query(5000, ge=1, le=5000),
):
    """All series in the local GRID dataset (full positions, economy, HP, spike, and abilities)."""
    return await run_in_threadpool(
        list_grid_series,
        team=team,
        event=event,
        year=year,
        region=region,
        stage=stage,
        start_date=start_date,
        end_date=end_date,
        search=search,
        limit=limit,
    )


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
    """All tournaments covered by the local GRID dataset, newest first."""
    return await run_in_threadpool(list_grid_events)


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
    game_id: Optional[str] = Query("1", description="1-based game index in the series"),
    target_team: Optional[str] = Query(
        None, description="Target team name to attribute mistakes for. Defaults to team1."
    ),
):
    """Generate comprehensive coaching report from local GRID telemetry."""
    try:
        g_idx = max(0, int(game_id or "1") - 1)
    except ValueError:
        g_idx = 0
    report = await build_grid_coaching_report(
        match_id,
        game_index=g_idx,
        target_team=target_team if isinstance(target_team, str) else None,
    )
    if report is None:
        raise HTTPException(status_code=404, detail=f"GRID series {match_id} not found")
    return report


@router.get("/vlr/match/{match_id}/round/{round_num}/insight")
async def get_vlr_round_insight(
    match_id: str,
    round_num: int,
    game_id: Optional[str] = Query("1", description="1-based game index in the series"),
    target_team: Optional[str] = Query(
        None, description="Target team name to attribute mistakes for. Defaults to team1."
    ),
):
    """Generate tactical coaching insight for a specific round from GRID telemetry."""
    try:
        g_idx = max(0, int(game_id or "1") - 1)
    except ValueError:
        g_idx = 0
    built = await run_in_threadpool(build_grid_parsed_series, match_id, g_idx)
    if built is None:
        raise HTTPException(status_code=404, detail=f"GRID series {match_id} not found")
    parsed, player_stats_map, _data, _active_gid = built
    active_game = parsed.games[g_idx] if 0 <= g_idx < len(parsed.games) else (parsed.games[0] if parsed.games else None)
    if not active_game:
        raise HTTPException(status_code=404, detail=f"No games found for GRID series {match_id}")
    target_round = next((r for r in active_game.rounds if r.round_number == round_num), None)
    if not target_round:
        raise HTTPException(
            status_code=404,
            detail=f"Round {round_num} not found in series {match_id} (game {g_idx + 1})",
        )
    coach_team = target_team.strip() if isinstance(target_team, str) and target_team.strip() else parsed.team1_name
    round_mistakes = detect_vlr_round_mistakes(target_round, player_stats_map, target_team=coach_team)
    replay = await run_in_threadpool(build_grid_match_replay, match_id, g_idx)
    replay_round = (
        next((r for r in (replay.get("rounds") or []) if r.get("n") == round_num), None)
        if replay
        else None
    )
    return await llm_coach.generate_round_insight(
        target_round,
        round_mistakes,
        player_stats_map,
        replay_round=replay_round,
        map_name=replay.get("map") if replay else None,
    )


@router.get("/stats/overview")
async def get_season_stats_overview(
    event_id: Optional[str] = Query(None, description="GRID event slug; defaults to latest covered event"),
):
    """Event-wide player, map, and agent stats derived strictly from local GRID telemetry."""
    stats = await run_in_threadpool(build_grid_event_stats, event_id)
    if stats is None:
        raise HTTPException(status_code=404, detail=f"GRID event {event_id} not found")
    return stats


class MomentPin(BaseModel):
    surface: str
    x: float
    y: float
    world_x: Optional[float] = None
    world_y: Optional[float] = None
    region: Optional[str] = None
    label: Optional[str] = None
    note: Optional[str] = None


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    text: str


class ChatRequest(BaseModel):
    message: str
    series_id: Optional[str] = None
    game_index: int = 0
    round_number: Optional[int] = None
    replay_t: Optional[float] = None
    vod_t: Optional[float] = None
    pin: Optional[MomentPin] = None
    history: List[ChatTurn] = []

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


async def _load_annotated_replay_for_ai(
    series_id: str,
    game_index: int,
    details: Any,
    logs: Any,
) -> Optional[Dict[str, Any]]:
    """Best-effort annotated 2D replay (GRID first, then vlr.gg 2D logs) for AI spatial context."""
    active_game_id = str(game_index + 1)
    try:
        teams, _ = _resolve_teams(logs, details)
        map_name = _resolve_map_name(logs, details, active_game_id)
        grid = await run_in_threadpool(
            _grid_replay_for, teams["T1"], teams["T2"], map_name, details.data.date
        )
        if grid is not None:
            return grid[1]
        parsed_2d = await vlr_client.get_parsed_logs(series_id, active_game_id)
        if parsed_2d and parsed_2d.get("rounds"):
            base = build_vlr_replay(logs, details)
            return apply_vlr_replay(base, parsed_2d)
    except Exception as exc:
        log.debug("2D replay context unavailable for %s game %s: %s", series_id, active_game_id, exc)
    return None


_MATCH_CTX_CACHE: Dict[str, tuple[float, str]] = {}
_MATCH_CTX_TTL_S = 300.0
_MATCH_CTX_MAX_ENTRIES = 64


async def _match_context(
    series_id: str,
    game_index: int,
    round_number: Optional[int] = None,
    replay_t: Optional[float] = None,
    vod_t: Optional[float] = None,
    pin: Optional[MomentPin] = None,
) -> str:
    """Raw GRID match facts (scoreboard, pre-round setup, buy-phase & live abilities, callouts) for the local model."""
    pin_dump = pin.model_dump() if pin is not None else None
    cache_key = json.dumps(
        [series_id, game_index, round_number, replay_t, vod_t, pin_dump],
        sort_keys=True,
    )
    now = time.monotonic()
    cached = _MATCH_CTX_CACHE.get(cache_key)
    if cached is not None and (now - cached[0]) < _MATCH_CTX_TTL_S:
        return cached[1]

    built_series = await run_in_threadpool(build_grid_parsed_series, series_id, game_index)
    if built_series is None:
        raise HTTPException(status_code=404, detail=f"GRID series {series_id} not found")
    parsed, stats, _data, _active_gid = built_series

    replay: Optional[Dict[str, Any]] = await run_in_threadpool(build_grid_match_replay, series_id, game_index)
    replay_round: Optional[Dict[str, Any]] = None
    if replay and round_number is not None:
        replay_round = next(
            (r for r in (replay.get("rounds") or []) if r.get("n") == round_number),
            None,
        )

    map_name = replay.get("map") if replay else (parsed.games[game_index].map_name if 0 <= game_index < len(parsed.games) else None)
    scouting_ctx = await run_in_threadpool(
        build_grid_scouting_context, parsed.team1_name, parsed.team2_name, map_name
    )

    built = match_analyst.build_match_context(
        parsed,
        game_index,
        stats,
        round_number,
        replay_round=replay_round,
        map_name=map_name,
        coord_space=(replay.get("coord_space") or "world") if replay else "world",
        bounds=replay.get("bounds") if replay else None,
        replay_t=replay_t,
        vod_t=vod_t,
        pin=pin_dump,
        scouting_context=scouting_ctx,
    )
    if len(_MATCH_CTX_CACHE) >= _MATCH_CTX_MAX_ENTRIES:
        oldest_key = min(_MATCH_CTX_CACHE.items(), key=lambda item: item[1][0])[0]
        _MATCH_CTX_CACHE.pop(oldest_key, None)
    _MATCH_CTX_CACHE[cache_key] = (now, built)
    return built


def _chat_history_payload(turns: List[ChatTurn]) -> Optional[List[Dict[str, str]]]:
    items = [{"role": t.role, "content": t.text.strip()} for t in turns if t.text.strip()]
    return items[-8:] if items else None


def _sse_response(events: Any) -> StreamingResponse:
    def event_stream():
        for event in events:
            yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


async def _resolve_chat_context(req: ChatRequest) -> str:
    if not req.series_id:
        return "No match is selected."
    return await _match_context(
        req.series_id,
        req.game_index,
        req.round_number,
        replay_t=req.replay_t,
        vod_t=req.vod_t,
        pin=req.pin,
    )


async def _round_analysis_inputs(req: RoundAnalysisRequest) -> tuple[str, str]:
    context = await _match_context(req.series_id, req.game_index, req.round_number)
    if f"Round {req.round_number}:" not in context:
        raise HTTPException(status_code=404, detail=f"Round {req.round_number} not found")
    question = (
        f"Debrief round {req.round_number}: what decided it, who made the key plays or errors, "
        "and what should the team change."
    )
    return question, context


@router.post("/chat")
async def post_chat(req: ChatRequest):
    """Answer a coach question with the local model, grounded in VLR match data."""
    context = await _resolve_chat_context(req)
    history = _chat_history_payload(req.history)
    result = await run_in_threadpool(match_analyst.analyze, req.message, context, history=history)
    return {
        "available": result["available"],
        "model": result.get("model"),
        "reply": result.get("text") or f"The local model is unavailable: {result.get('reason')}",
    }


@router.post("/chat/stream")
async def post_chat_stream(req: ChatRequest):
    """Stream a coach answer as Server-Sent Events (`data: {type, ...}\\n\\n`)."""
    context = await _resolve_chat_context(req)
    history = _chat_history_payload(req.history)
    return _sse_response(match_analyst.analyze_stream(req.message, context, history=history))


@router.post("/analysis/round")
async def post_round_analysis(req: RoundAnalysisRequest):
    """Local-model debrief for one round of one map."""
    question, context = await _round_analysis_inputs(req)
    result = await run_in_threadpool(match_analyst.analyze, question, context)
    return {
        "available": result["available"],
        "model": result.get("model"),
        "text": result.get("text"),
        "reason": result.get("reason"),
    }


@router.post("/analysis/round/stream")
async def post_round_analysis_stream(req: RoundAnalysisRequest):
    """Stream a local-model debrief for one round as Server-Sent Events."""
    question, context = await _round_analysis_inputs(req)
    return _sse_response(match_analyst.analyze_stream(question, context))


def _yt_vid_id(url: str) -> str:
    m = re.search(r"(?:[?&]v=|youtu\.be/)([A-Za-z0-9_-]{11})", url or "")
    return m.group(1) if m else (url or "").strip()


def _next_same_video_start_s(
    vod_links: Optional[List[Dict[str, Any]]],
    target_url: str,
    start_s: float,
) -> Optional[float]:
    """Return the next map's ?t= start on the same YouTube video ID, if any."""
    if not vod_links or not target_url:
        return None
    req_vid = _yt_vid_id(target_url)
    later = sorted(
        parse_youtube_time_s(v.get("url", ""))
        for v in vod_links
        if _yt_vid_id(v.get("url", "")) == req_vid and parse_youtube_time_s(v.get("url", "")) > start_s + 60.0
    )
    return later[0] if later else None


def _analysis_matches_target_vod(
    cached: Optional[Dict[str, Any]],
    target_url: str,
    vod_links: Optional[List[Dict[str, Any]]] = None,
) -> bool:
    """Validate cached VOD round analysis against target_url and multi-map window bounds."""
    if not cached:
        return False
    cached_url = (cached.get("youtube_url") or "").strip()
    if cached_url:
        if not target_url:
            return True
        return (
            _yt_vid_id(cached_url) == _yt_vid_id(target_url)
            and abs(parse_youtube_time_s(cached_url) - parse_youtube_time_s(target_url)) <= 2.0
        )
    if not target_url:
        return True
    url_t = parse_youtube_time_s(target_url)
    next_start = _next_same_video_start_s(vod_links, target_url, url_t)
    if url_t == 0.0 and next_start is None:
        return True
    r1_start = float(cached.get("r1_start_s") or 0.0)
    if r1_start <= 0.0 or r1_start < url_t - 120.0:
        return False
    if next_start is not None and r1_start >= next_start - 60.0:
        return False
    return True


async def _load_grid_replay_response(sid: str, game_id: Optional[str]) -> Dict[str, Any]:
    try:
        g_idx = max(0, int(game_id or "1") - 1)
    except ValueError:
        g_idx = 0
    replay = await run_in_threadpool(build_grid_match_replay, sid, g_idx)
    if replay is None:
        return {"matched": False, "reason": f"No GRID replay telemetry found for series {sid} game {g_idx + 1}", "scoreboard": None}

    map_name = str(replay.get("map") or "").lower()
    cached_analysis = load_vod_analysis(sid, map_name)
    if cached_analysis is not None:
        vod_entry: Dict[str, Any] = {
            "url": cached_analysis.get("youtube_url") or "",
            "title": f"{map_name.title()} VOD",
            "channel": "",
            "r1_start_s": float(cached_analysis.get("r1_start_s") or 0.0),
            "round_nudges": {int(k): float(v) for k, v in (cached_analysis.get("round_nudges") or {}).items()},
            "minimap_windows": [tuple(w) for w in (cached_analysis.get("minimap_windows") or [])],
            "round_timestamps": list(cached_analysis.get("round_timestamps") or []),
        }
        replay["vod"] = vod_entry
    return replay


@router.get("/series/{series_id}/replay")
async def get_grid_series_replay(
    series_id: str,
    game_id: Optional[str] = Query("1", description="1-based index of a played map"),
):
    """Full GRID 2D replay for one map (continuous positions, buy-phase & live abilities, HP, spike, economy)."""
    return await _load_grid_replay_response(series_id, game_id)


@router.get("/vlr/match/{match_id}/replay")
async def get_vlr_match_replay(
    match_id: str,
    game_id: Optional[str] = Query("1", description="1-based index of a played map"),
):
    """GRID-backed 2D replay alias kept for route compatibility."""
    return await _load_grid_replay_response(match_id, game_id)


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
    vod_links = None
    if cached is not None and cached.get("round_timestamps"):
        cached_url = (cached.get("youtube_url") or "").strip()
        if not cached_url:
            vod_links = await fetch_vlr_match_vods(req.series_id)
        if _analysis_matches_target_vod(cached, req.youtube_url, vod_links):
            return cached

    start_s = parse_youtube_time_s(req.youtube_url)
    if vod_links is None:
        vod_links = await fetch_vlr_match_vods(req.series_id)
    end_s = _next_same_video_start_s(vod_links, req.youtube_url, start_s)

    try:
        kwargs: Dict[str, Any] = {}
        if start_s > 0.0:
            kwargs["start_s"] = start_s
        if end_s is not None:
            kwargs["end_s"] = end_s
        return await run_in_threadpool(
            analyze_youtube_vod_rounds,
            req.series_id,
            req.map_name,
            req.youtube_url,
            req.expected_rounds,
            **kwargs,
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
