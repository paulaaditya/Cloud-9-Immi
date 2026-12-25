"""Match analysis and chat answered only by the local model (see local_llm.py). No rule-based fallback.

The model is given raw match data (scoreboard, round results, kill feed) and nothing computed by
the old mistake detector. If the model is not configured or fails, the caller gets
{"available": False, "reason": ...}.
"""

import inspect
import re
from typing import Any, Callable, Dict, Iterator, List, Optional

from src.ai import local_llm
from src.ai.local_llm import airllm_generate, local_generate, local_generate_stream
from src.ai.tactical_rag import retrieve_references
from src.analytics.map_callouts import callout_at_point, callout_at_radar
from src.config import get_settings
from src.models.match_state import ParsedGame, ParsedSeries
from src.models.vlr_models import VLRPlayerStat

Generate = Callable[..., str]
GenerateStream = Callable[..., Iterator[str]]

SYSTEM = (
    "You are Wingman, the lead assistant coach for Cloud9 VALORANT. "
    "Ground every stat, player, round, callout, weapon, buy, ability, and timestamp strictly in the match data provided; "
    "if the data does not show something, say so plainly instead of guessing. "
    "Do not invent weapons, buy types, or abilities that are not listed in the match data. "
    "Use any coaching reference or opponent scouting summary only for tactical context and tendencies, never as facts from this round. "
    "Never print XML tag names such as <match_data>, <opponent_scouting>, or <coaching_reference> in your reply; say 'the match data' instead. "
    "When answering about setups or executes, use barrier-drop positions, early-round callouts, buy-phase utility, and live ability timing "
    "to explain how to break defender setups or stop attacker executes. "
    "Keep replies sharp and under 130 words: state the main call, cite 1-2 specific player/callout/ability/round facts, "
    "and finish with one concrete tactical fix (avoid generic advice like 'communicate better'). No emojis."
)

TRADE_WINDOW_S = 3.0


def _fmt_clock(seconds: Optional[float]) -> str:
    if seconds is None:
        return "0:00"
    s = max(0, int(round(seconds)))
    return f"{s // 60}:{s % 60:02d}"


def compute_round_signals(replay_round: Optional[Dict[str, Any]]) -> List[str]:
    """Derive deterministic opening-duel trade timing and post-plant player counts from a replay round."""
    if not isinstance(replay_round, dict):
        return []
    signals: List[str] = []
    players = replay_round.get("players") or []
    players_by_id = {str(p.get("id")): p for p in players}
    kills = sorted(replay_round.get("kills") or [], key=lambda k: float(k.get("t", 0.0)))

    if kills:
        opener = next((k for k in kills if k.get("first")), kills[0])
        ot = float(opener.get("t", 0.0))
        killer_id = str(opener.get("kid") or "")
        victim_id = str(opener.get("vid") or "")
        killer = (players_by_id.get(killer_id) or {}).get("name") or killer_id or "?"
        victim = (players_by_id.get(victim_id) or {}).get("name") or victim_id or "?"

        opener_idx = kills.index(opener)
        traded_by: Optional[str] = None
        next_dt: Optional[float] = None
        for nxt in kills[opener_idx + 1 :]:
            dt = float(nxt.get("t", 0.0)) - ot
            if next_dt is None:
                next_dt = dt
            if str(nxt.get("vid") or "") == killer_id and dt <= TRADE_WINDOW_S + 1e-6:
                traded_by = (players_by_id.get(str(nxt.get("kid") or "")) or {}).get("name") or str(nxt.get("kid") or "?")
                next_dt = dt
                break

        if traded_by:
            signals.append(
                f"Opening duel: {killer} killed {victim} at {_fmt_clock(ot)} (traded by {traded_by} in {next_dt:.1f}s)."
            )
        elif next_dt is not None:
            signals.append(
                f"Opening duel: {killer} killed {victim} at {_fmt_clock(ot)} "
                f"(untraded within {TRADE_WINDOW_S:.1f}s; {next_dt:.1f}s to next kill)."
            )
        else:
            signals.append(f"Opening duel: {killer} killed {victim} at {_fmt_clock(ot)} (untraded).")

        traded_count = 0
        for i, k in enumerate(kills):
            kt = float(k.get("t", 0.0))
            kid = str(k.get("kid") or "")
            if any(
                str(nxt.get("vid") or "") == kid and (float(nxt.get("t", 0.0)) - kt) <= TRADE_WINDOW_S + 1e-6
                for nxt in kills[i + 1 :]
            ):
                traded_count += 1
        signals.append(f"Trade rate: {traded_count}/{len(kills)} kills traded within {TRADE_WINDOW_S:.1f}s.")

    plant = replay_round.get("plant")
    if isinstance(plant, dict) and players:
        pt = float(plant.get("t", 0.0))
        dead_before_plant = {str(k.get("vid") or "") for k in kills if float(k.get("t", 0.0)) <= pt + 1e-6}
        atk_alive = sum(
            1
            for p in players
            if _side_matches(p.get("side"), "atk")
            if str(p.get("id")) not in dead_before_plant
        )
        def_alive = sum(
            1
            for p in players
            if _side_matches(p.get("side"), "def")
            if str(p.get("id")) not in dead_before_plant
        )
        if atk_alive + def_alive > 0:
            signals.append(f"Post-plant at {_fmt_clock(pt)}: {atk_alive} attack vs {def_alive} defense alive.")

    defuse = replay_round.get("defuse")
    if isinstance(plant, dict) and isinstance(defuse, dict):
        pt = float(plant.get("t", 0.0))
        dt = float(defuse.get("t", 0.0))
        if dt >= pt:
            duration = int(round(dt - pt))
            signals.append(
                f"Post-plant duration: {duration} seconds ({_fmt_clock(pt)} -> {_fmt_clock(dt)})."
            )

    return signals


def _side_matches(side_raw: Any, side_prefix: str) -> bool:
    s = str(side_raw or "").lower()
    if side_prefix == "atk":
        return s.startswith("att") or s.startswith("atk")
    if side_prefix == "def":
        return s.startswith("def")
    return s.startswith(side_prefix)


def _fmt_positions(
    locs: Dict[str, str],
    players_by_id: Dict[str, Dict[str, Any]],
    side_filter: Optional[str] = None,
) -> str:
    parts: List[str] = []
    for pid, loc_name in locs.items():
        p = players_by_id.get(str(pid)) or {}
        if side_filter and not _side_matches(p.get("side"), side_filter):
            continue
        pname = p.get("name") or pid
        agent = p.get("agent")
        parts.append(f"{pname} ({agent}) at {loc_name}" if agent else f"{pname} at {loc_name}")
    return "; ".join(parts)


def _format_ability_line(label: str, casts: List[Dict[str, Any]], players_by_id: Dict[str, Dict[str, Any]], limit: int = 12) -> Optional[str]:
    if not casts:
        return None
    parts: List[str] = []
    for c in casts[:limit]:
        p = players_by_id.get(str(c.get("pid"))) or {}
        pname = p.get("name") or str(c.get("pid") or "?")
        ability = str(c.get("ability") or "ability").replace("-", " ")
        cat = c.get("cat")
        loc = f" at {c['loc']}" if c.get("loc") else ""
        t_val = float(c.get("t", 0.0))
        ts = f"{t_val:.0f}s" if t_val < 0 else _fmt_clock(t_val)
        tag = f" [{cat}]" if cat and cat != "other" else ""
        parts.append(f"{ts} {pname} {ability}{tag}{loc}")
    extra = f" (+{len(casts) - limit} more)" if len(casts) > limit else ""
    return f"{label}: " + "; ".join(parts) + extra + "."


def _replay_round_summary(replay_round: Dict[str, Any], replay_t: Optional[float]) -> List[str]:
    lines: List[str] = []
    lines.extend(compute_round_signals(replay_round))
    players = replay_round.get("players") or []
    players_by_id = {str(p.get("id")): p for p in players}

    # Economy / weapon / Operator summary (GRID pre-round loadout data).
    econ_parts: List[str] = []
    for side_key, side_label in (("atk", "Attack"), ("def", "Defense")):
        team_players = [p for p in players if _side_matches(p.get("side"), side_key)]
        if not team_players:
            continue
        loads = [int(p["loadout"]) for p in team_players if isinstance(p.get("loadout"), (int, float))]
        ops = [p.get("name") or "?" for p in team_players if p.get("op")]
        avg_str = f"avg loadout {round(sum(loads) / len(loads))}" if loads else ""
        op_str = f", Operator: {', '.join(ops)}" if ops else ""
        if avg_str or op_str:
            econ_parts.append(f"{side_label} ({avg_str}{op_str})")
    if econ_parts:
        lines.append("Round economy: " + "; ".join(econ_parts) + ".")

    frames = sorted(replay_round.get("frames") or [], key=lambda f: float(f.get("t", 0.0)))
    if frames:
        start_frame = frames[0]
        slocs = start_frame.get("locs") or {}
        if float(start_frame.get("t", 0.0)) <= 1.0 and slocs:
            atk_s = _fmt_positions(slocs, players_by_id, "atk")
            def_s = _fmt_positions(slocs, players_by_id, "def")
            if atk_s:
                lines.append(f"Barrier-drop attack setup (0:00): {atk_s}.")
            if def_s:
                lines.append(f"Barrier-drop defense setup (0:00): {def_s}.")

        early_frame = min(
            (f for f in frames if 5.0 <= float(f.get("t", 0.0)) <= 20.0 and (f.get("locs") or {})),
            key=lambda f: abs(float(f.get("t", 0.0)) - 15.0),
            default=None,
        )
        if early_frame is not None:
            elocs = early_frame.get("locs") or {}
            et = float(early_frame.get("t", 0.0))
            def_e = _fmt_positions(elocs, players_by_id, "def")
            atk_e = _fmt_positions(elocs, players_by_id, "atk")
            if def_e:
                lines.append(f"Early defense hold ({_fmt_clock(et)}): {def_e}.")
            if atk_e:
                lines.append(f"Early attack default ({_fmt_clock(et)}): {atk_e}.")

    casts = sorted(replay_round.get("casts") or [], key=lambda c: float(c.get("t", 0.0)))
    buy_casts = [c for c in casts if c.get("phase") == "buy" or float(c.get("t", 0.0)) < 0]
    live_casts = [c for c in casts if c.get("phase") != "buy" and float(c.get("t", 0.0)) >= 0]
    buy_line = _format_ability_line("Buy-phase setup utility", buy_casts, players_by_id, limit=12)
    if buy_line:
        lines.append(buy_line)
    if live_casts:
        plant = replay_round.get("plant")
        plant_t = float(plant.get("t", 9999.0)) if isinstance(plant, dict) else 9999.0
        pre_plant = [c for c in live_casts if float(c.get("t", 0.0)) <= plant_t]
        post_plant = [c for c in live_casts if float(c.get("t", 0.0)) > plant_t]
        pre_line = _format_ability_line("Pre-plant / execute utility", pre_plant, players_by_id, limit=12)
        if pre_line:
            lines.append(pre_line)
        post_line = _format_ability_line("Post-plant utility", post_plant, players_by_id, limit=8)
        if post_line:
            lines.append(post_line)

    kills = sorted(replay_round.get("kills") or [], key=lambda k: k.get("t", 0.0))
    if kills:
        kill_parts = []
        for k in kills:
            killer = (players_by_id.get(str(k.get("kid"))) or {}).get("name") or k.get("kid") or "?"
            victim = (players_by_id.get(str(k.get("vid"))) or {}).get("name") or k.get("vid") or "?"
            kloc, vloc = k.get("killer_loc"), k.get("victim_loc")
            where = f" ({kloc} -> {vloc})" if kloc and vloc else (f" at {vloc}" if vloc else "")
            weapon = f" with {k['weapon']}" if k.get("weapon") else ""
            fb = " (first blood)" if k.get("first") else ""
            kill_parts.append(f"{_fmt_clock(k.get('t'))} {killer} killed {victim}{weapon}{where}{fb}")
        lines.append("Spatial kill feed: " + "; ".join(kill_parts) + ".")

    plant = replay_round.get("plant")
    if isinstance(plant, dict):
        site = plant.get("site") or plant.get("loc") or "unknown site"
        lines.append(f"Spike planted at {site} ({_fmt_clock(plant.get('t'))}).")

    defuse = replay_round.get("defuse")
    if isinstance(defuse, dict):
        dloc = defuse.get("loc") or "plant site"
        lines.append(f"Spike defused at {dloc} ({_fmt_clock(defuse.get('t'))}).")

    if replay_t is not None and frames:
        active_frame = max(
            (f for f in frames if float(f.get("t", 0.0)) <= replay_t + 1e-3),
            default=frames[0],
            key=lambda f: float(f.get("t", 0.0)),
        )
        locs = active_frame.get("locs") or {}
        if locs:
            pos_parts = []
            for pid, loc_name in locs.items():
                p = players_by_id.get(str(pid)) or {}
                pname = p.get("name") or pid
                meta = ", ".join(x for x in (p.get("agent"), p.get("side")) if x)
                pos_parts.append(f"{pname} ({meta}) at {loc_name}" if meta else f"{pname} at {loc_name}")
            lines.append(f"Player positions near {_fmt_clock(replay_t)}: " + "; ".join(pos_parts) + ".")
    return lines


def _pin_summary(
    pin: Optional[Dict[str, Any]],
    map_name: Optional[str],
    coord_space: str,
    bounds: Optional[Dict[str, Any]],
) -> Optional[str]:
    if not isinstance(pin, dict):
        return None
    region = pin.get("region")
    if not region and pin.get("surface") == "map":
        if pin.get("world_x") is not None and pin.get("world_y") is not None:
            hit = callout_at_point(map_name, pin["world_x"], pin["world_y"], coord_space=coord_space, bounds=bounds)
            region = hit["name"] if hit else None
        elif pin.get("x") is not None and pin.get("y") is not None:
            hit = callout_at_radar(map_name, float(pin["x"]), float(pin["y"]))
            region = hit["name"] if hit else None
    label = pin.get("label") or ""
    if pin.get("surface") == "video":
        return f"Pinned VOD region: {region or label}."
    if region:
        suffix = f" ({label})" if label and region not in label else ""
        return f"Pinned map location: {region}{suffix}."
    return f"Pinned map marker: {label}." if label else None


def active_model_name() -> Optional[str]:
    return local_llm.active_model_name()


def model_configured() -> bool:
    return local_llm.is_configured()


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
    *,
    replay_round: Optional[Dict[str, Any]] = None,
    map_name: Optional[str] = None,
    coord_space: str = "world",
    bounds: Optional[Dict[str, Any]] = None,
    replay_t: Optional[float] = None,
    vod_t: Optional[float] = None,
    pin: Optional[Dict[str, Any]] = None,
    scouting_context: Optional[str] = None,
) -> str:
    game = _game(parsed, game_index)
    header = f"Match: {parsed.team1_name} vs {parsed.team2_name}"
    if not game:
        return header + ". No round data available."
    resolved_map = map_name or game.map_name
    parts = [f"{header} on {game.map_name} (map {game_index + 1}).", "Scoreboard:", _scoreboard(stats)]
    if round_number is not None:
        rnd = next((r for r in game.rounds if r.round_number == round_number), None)
        if rnd:
            parts.append(_round_detail(rnd))
        if replay_round:
            parts.extend(_replay_round_summary(replay_round, replay_t))
        if replay_t is not None or vod_t is not None:
            vod_part = f" (VOD {_fmt_clock(vod_t)})" if vod_t is not None else ""
            parts.append(f"Active moment: {_fmt_clock(replay_t)}{vod_part}.")
        pin_line = _pin_summary(pin, resolved_map, coord_space, bounds)
        if pin_line:
            parts.append(pin_line)
    else:
        parts.append("Rounds:")
        for r in game.rounds:
            fb = next((k for k in r.kills if k.is_first_blood), None)
            opener = (
                f", opener {fb.killer_name or fb.killer_id} over {fb.victim_name or fb.victim_id}" if fb else ""
            )
            parts.append(f"R{r.round_number} {r.round_winner_name} won ({r.win_condition or 'elimination'}){opener}")
        if replay_t is not None or vod_t is not None:
            vod_part = f" (VOD {_fmt_clock(vod_t)})" if vod_t is not None else ""
            parts.append(f"Active moment: {_fmt_clock(replay_t)}{vod_part}.")
        pin_line = _pin_summary(pin, resolved_map, coord_space, bounds)
        if pin_line:
            parts.append(pin_line)
    if scouting_context:
        parts.append(f"\n<opponent_scouting>\n{scouting_context}\n</opponent_scouting>")
    return "\n".join(parts)


def _missing_model_reason() -> str:
    if local_llm.active_backend() == "ollama":
        return "LOCAL_OLLAMA_MODEL is not set, so the local Ollama model is off"
    return "LOCAL_MODEL_PATH is not set, so the local model is off"


def _supports_history(fn: Any) -> bool:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return False
    return "history" in sig.parameters or any(
        p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()
    )


_MAP_HEADER_RE = re.compile(r"\bon\s+([A-Za-z]+)\s+\(map\s+\d+\)", re.IGNORECASE)


def _extract_map_from_context(context: str) -> Optional[str]:
    m = _MAP_HEADER_RE.search(context or "")
    return m.group(1).lower() if m else None


def _format_user_prompt(question: str, context: str, references: Optional[str] = None) -> str:
    refs = references if references is not None else retrieve_references(question, map_name=_extract_map_from_context(context))
    if refs:
        return f"{refs}\n\n<match_data>\n{context}\n</match_data>\n\nCoach question: {question}"
    return f"<match_data>\n{context}\n</match_data>\n\nCoach question: {question}"


def analyze(
    question: str,
    context: str,
    generate: Optional[Generate] = None,
    history: Optional[List[Dict[str, str]]] = None,
    references: Optional[str] = None,
) -> Dict[str, Any]:
    """Returns {"available": bool, "model"?, "text"?, "reason"?}. Never raises."""
    if not model_configured():
        return {"available": False, "reason": _missing_model_reason()}
    model_name = active_model_name()
    prompt = _format_user_prompt(question, context, references=references)
    # Resolve the default at call time so tests (and a hot-swapped model) can replace it on this module.
    gen = generate or globals()["airllm_generate"]
    try:
        if history and _supports_history(gen):
            text = gen(prompt, SYSTEM, history=history)
        else:
            text = gen(prompt, SYSTEM)
    except Exception as exc:  # missing weights, no GPU, out of memory
        return {"available": False, "model": model_name, "reason": f"local model failed ({type(exc).__name__})"}
    text = (text or "").strip()
    if not text:
        return {"available": False, "model": model_name, "reason": "local model returned an empty answer"}
    return {"available": True, "model": model_name, "text": text}


def analyze_stream(
    question: str,
    context: str,
    generate_stream: Optional[GenerateStream] = None,
    history: Optional[List[Dict[str, str]]] = None,
    references: Optional[str] = None,
) -> Iterator[Dict[str, Any]]:
    """Yield SSE-ready events: token chunks followed by done (or error). Never raises."""
    if not model_configured():
        yield {"type": "error", "available": False, "reason": _missing_model_reason()}
        return
    model_name = active_model_name()
    prompt = _format_user_prompt(question, context, references=references)
    gen_stream = generate_stream or globals()["local_generate_stream"]
    parts: List[str] = []
    try:
        stream_iter = (
            gen_stream(prompt, SYSTEM, history=history)
            if history and _supports_history(gen_stream)
            else gen_stream(prompt, SYSTEM)
        )
        for chunk in stream_iter:
            if chunk:
                parts.append(chunk)
                yield {"type": "token", "text": chunk}
    except Exception as exc:
        yield {"type": "error", "available": False, "model": model_name, "reason": f"local model failed ({type(exc).__name__})"}
        return
    full_text = "".join(parts).strip()
    if not full_text:
        yield {"type": "error", "available": False, "model": model_name, "reason": "local model returned an empty answer"}
        return
    yield {"type": "done", "available": True, "model": model_name, "text": full_text}


__all__ = [
    "active_model_name",
    "analyze",
    "analyze_stream",
    "build_match_context",
    "compute_round_signals",
    "model_configured",
    "local_llm",
    "local_generate",
    "local_generate_stream",
    "SYSTEM",
]
