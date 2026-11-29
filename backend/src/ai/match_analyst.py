"""Match analysis and chat answered only by the local model (see local_llm.py). No rule-based fallback.

The model is given raw match data (scoreboard, round results, kill feed) and nothing computed by
the old mistake detector. If the model is not configured or fails, the caller gets
{"available": False, "reason": ...}.
"""

from typing import Any, Callable, Dict, Optional

from src.ai import local_llm
from src.ai.local_llm import airllm_generate, local_generate
from src.config import get_settings
from src.models.match_state import ParsedGame, ParsedSeries
from src.models.vlr_models import VLRPlayerStat

Generate = Callable[[str, str], str]

SYSTEM = (
    "You are the lead assistant coach for Cloud9 VALORANT. Answer only from the match data you are given; "
    "if the data does not show something, say so. Be direct and concise (under 120 words), name players and "
    "rounds, and finish with one concrete fix. No emojis."
)


def model_configured() -> bool:
    return bool(get_settings().LOCAL_MODEL_PATH)


def _game(parsed: ParsedSeries, game_index: int) -> Optional[ParsedGame]:
    wanted = str(game_index + 1)
    for g in parsed.games:
        if g.game_id == wanted and g.rounds:
            return g
    if 0 <= game_index < len(parsed.games) and parsed.games[game_index].rounds:
        return parsed.games[game_index]
    return next((g for g in parsed.games if g.rounds), None)


def _scoreboard(stats: Dict[str, VLRPlayerStat]) -> str:
    rows = sorted(stats.values(), key=lambda s: (s.team or "", -(s.acs or 0)))
    return "\n".join(
        f"- {s.player} ({s.team}, {s.agent}): ACS {s.acs}, K/D/A {s.k}/{s.d}/{s.a}, ADR {s.adr}, "
        f"FK/FD {s.fk}/{s.fd}"
        for s in rows
    )


def _round_detail(rnd: Any) -> str:
    kills = "; ".join(
        f"{k.killer_name or k.killer_id} killed {k.victim_name or k.victim_id}"
        f"{' with ' + k.weapon if k.weapon else ''}{' (first blood)' if k.is_first_blood else ''}"
        for k in rnd.kills
    )
    spike = "spike planted" if rnd.spike_planted else "no plant"
    return (
        f"Round {rnd.round_number}: {rnd.round_winner_name or 'unknown'} won by "
        f"{rnd.win_condition or 'elimination'}, {spike}. Kills in order: {kills or 'none'}."
    )


def build_match_context(
    parsed: ParsedSeries,
    game_index: int,
    stats: Dict[str, VLRPlayerStat],
    round_number: Optional[int] = None,
) -> str:
    game = _game(parsed, game_index)
    header = f"Match: {parsed.team1_name} vs {parsed.team2_name}"
    if not game:
        return header + ". No round data available."
    parts = [f"{header} on {game.map_name} (map {game_index + 1}).", "Scoreboard:", _scoreboard(stats)]
    if round_number is not None:
        rnd = next((r for r in game.rounds if r.round_number == round_number), None)
        if rnd:
            parts.append(_round_detail(rnd))
    else:
        parts.append("Rounds:")
        for r in game.rounds:
            fb = next((k for k in r.kills if k.is_first_blood), None)
            opener = (
                f", opener {fb.killer_name or fb.killer_id} over {fb.victim_name or fb.victim_id}" if fb else ""
            )
            parts.append(f"R{r.round_number} {r.round_winner_name} won ({r.win_condition or 'elimination'}){opener}")
    return "\n".join(parts)


def analyze(question: str, context: str, generate: Optional[Generate] = None) -> Dict[str, Any]:
    """Returns {"available": bool, "model"?, "text"?, "reason"?}. Never raises."""
    if not model_configured():
        return {"available": False, "reason": "LOCAL_MODEL_PATH is not set, so the local model is off"}
    model_name = get_settings().LOCAL_MODEL_PATH
    prompt = f"Match data:\n{context}\n\nCoach question: {question}"
    # Resolve the default at call time so tests (and a hot-swapped model) can replace it on this module.
    gen = generate or globals()["airllm_generate"]
    try:
        text = gen(prompt, SYSTEM)
    except Exception as exc:  # missing weights, no GPU, out of memory
        return {"available": False, "model": model_name, "reason": f"local model failed ({type(exc).__name__})"}
    text = (text or "").strip()
    if not text:
        return {"available": False, "model": model_name, "reason": "local model returned an empty answer"}
    return {"available": True, "model": model_name, "text": text}


__all__ = [
    "analyze",
    "build_match_context",
    "model_configured",
    "local_llm",
    "local_generate",
    "SYSTEM",
]
