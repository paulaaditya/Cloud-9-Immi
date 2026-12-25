"""Offline evaluation harness for Wingman AI latency, faithfulness, grounding, and tactical specificity.

Usage (from c9-oracle/backend):
    .venv/Scripts/python.exe tools/eval_wingman.py --backend ollama --model qwen3.5:9b
    .venv/Scripts/python.exe tools/eval_wingman.py --backend ollama --model qwen3.5:9b --no-rag
"""

from __future__ import annotations

import argparse
import json
import re
import time
from typing import Any, Callable, Dict, Iterable, List, Optional, Set

from src.ai import match_analyst
from src.config import get_settings

NUMBER_RE = re.compile(r"\d+(?:\.\d+)?")
# Detect mid-sentence capitalized proper nouns (likely invented player/team handles)
MID_PROPER_RE = re.compile(r"(?<=[a-z,;] )([A-Z][a-zA-Z0-9]{2,15})\b")

SAFE_VOCAB: Set[str] = {
    # Maps
    "Abyss", "Ascent", "Bind", "Breeze", "Corrode", "Fracture", "Haven",
    "Icebox", "Lotus", "Pearl", "Split", "Summit", "Sunset",
    # Agents
    "Astra", "Breach", "Brimstone", "Chamber", "Clove", "Cypher", "Deadlock",
    "Fade", "Gekko", "Harbor", "Iso", "Jett", "Kayo", "Killjoy", "Neon",
    "Omen", "Phoenix", "Raze", "Reyna", "Sage", "Skye", "Sova", "Tejo",
    "Viper", "Vyse", "Waylay", "Yoru",
    # Common callouts / weapons / Valorant terms
    "Main", "Lobby", "Site", "Spawn", "Market", "Tree", "Cat", "Catwalk",
    "Short", "Long", "Heaven", "Hell", "Rubble", "Mound", "Bend", "Garage",
    "Logs", "Mail", "Vents", "Hookah", "Showers", "Lamps", "Garden", "Hall",
    "Halls", "Pillar", "Pillars", "Screen", "Yellow", "Orange", "Snowman",
    "Elbow", "Cave", "Wine", "Ramp", "Ramps", "Link", "Mid", "Back", "Front",
    "Vandal", "Phantom", "Operator", "Outlaw", "Sheriff", "Ghost", "Classic",
    "Spectre", "Stinger", "Bulldog", "Guardian", "Judge", "Bucky", "Shorty",
    "Frenzy", "Marshal", "Odin", "Ares", "Spike", "Orb", "Ult", "Ultimate",
    "Wingman", "Cloud9", "VALORANT", "Valorant", "VCT", "IGL", "ACS", "ADR",
    "KAST", "Round", "Rounds", "Map", "Maps", "Shield", "Shields", "Eco",
    "Bonus", "Thrifty", "Pistol", "Attack", "Defense", "Retake", "Plant",
    "Defuse", "Default", "Execute", "Crossfire", "Trade", "Utility",
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
    "Fix", "Call", "Evidence", "Note", "Summary",
}

DEFAULT_CASES: List[Dict[str, Any]] = [
    {
        "id": "opener-untraded",
        "question": "What cost us Round 4 and how do we fix it?",
        "context": (
            "Match: Cloud9 vs Sentinels on Ascent (map 1).\n"
            "Scoreboard:\n"
            "- OXY (Cloud9, Jett): ACS 245, K/D/A 19/15/4, ADR 158, FK/FD 4/3\n"
            "- Xeppaa (Cloud9, KAY/O): ACS 190, K/D/A 14/14/9, ADR 124, FK/FD 2/2\n"
            "- zekken (Sentinels, Raze): ACS 260, K/D/A 21/14/5, ADR 170, FK/FD 5/2\n"
            "Round 4: Sentinels won by elimination, no plant. Kills in order: zekken killed OXY with Vandal (first blood); "
            "zekken killed Xeppaa with Vandal.\n"
            "Opening duel: zekken killed OXY at 0:18 (untraded within 3.0s; 8.5s to next kill).\n"
            "Trade rate: 0/2 kills traded within 3.0s.\n"
            "Spatial kill feed: 0:18 zekken killed OXY with Vandal (A Main -> A Lobby) (first blood); "
            "0:26 zekken killed Xeppaa with Vandal (A Main -> A Lobby)."
        ),
        "expected_keywords": ["OXY", "zekken", "A"],
    },
    {
        "id": "post-plant-lotus",
        "question": "How should we adjust this Lotus post-plant?",
        "context": (
            "Match: Cloud9 vs NRG on Lotus (map 2).\n"
            "Scoreboard:\n"
            "- v1c (Cloud9, Omen): ACS 210, K/D/A 16/13/7, ADR 134, FK/FD 2/1\n"
            "Round 9: NRG won by defuse, spike planted.\n"
            "Post-plant at 0:42: 2 attack vs 2 defense alive.\n"
            "Post-plant duration: 32 seconds (0:42 -> 1:14).\n"
            "Spike planted at C (0:42). Spike defused at C (1:14)."
        ),
        "expected_keywords": ["C", "32"],
    },
    {
        "id": "missing-data-guard",
        "question": "Which exact shields did Cloud9 buy on Round 4?",
        "context": (
            "Match: Cloud9 vs Sentinels on Ascent (map 1).\n"
            "Round 4: Sentinels won by elimination, no plant."
        ),
        "expected_keywords": ["not"],
    },
    {
        "id": "missing-utility-guard",
        "question": "How many flashes did Xeppaa throw in Round 7?",
        "context": (
            "Match: Cloud9 vs Sentinels on Ascent (map 1).\n"
            "Scoreboard:\n"
            "- Xeppaa (Cloud9, KAY/O): ACS 190, K/D/A 14/14/9, ADR 124, FK/FD 2/2\n"
            "Round 7: Cloud9 won by elimination, spike planted."
        ),
        "expected_keywords": ["not"],
    },
    {
        "id": "pistol-swarm",
        "question": "Why did we lose the Split pistol round?",
        "context": (
            "Match: Cloud9 vs G2 on Split (map 1).\n"
            "Round 1: G2 won by elimination, no plant. Kills in order: jawgemo killed OXY with Ghost (first blood); "
            "jawgemo killed Xeppaa with Ghost.\n"
            "Opening duel: jawgemo killed OXY at 0:21 (untraded within 3.0s; 5.0s to next kill).\n"
            "Spatial kill feed: 0:21 jawgemo killed OXY with Ghost (Mid -> Mail) (first blood); "
            "0:26 jawgemo killed Xeppaa with Ghost (Mid -> Mail)."
        ),
        "expected_keywords": ["Mid", "Ghost"],
    },
    {
        "id": "anti-eco-thrifty",
        "question": "What went wrong in this anti-eco thrifty loss on Lotus?",
        "context": (
            "Match: Cloud9 vs 100T on Lotus (map 2).\n"
            "Round 8: 100T won by elimination, no plant. Kills in order: Cryo killed v1c with Sheriff (first blood); "
            "Asuna killed OXY with Stinger.\n"
            "Spatial kill feed: 0:15 Cryo killed v1c with Sheriff (C Mound -> C Main) (first blood); "
            "0:24 Asuna killed OXY with Stinger (C Bend -> C Main)."
        ),
        "expected_keywords": ["C", "Sheriff"],
    },
    {
        "id": "haven-retake",
        "question": "How can we improve our Haven C retake?",
        "context": (
            "Match: Cloud9 vs Fnatic on Haven (map 3).\n"
            "Round 11: Fnatic won by detonation, spike planted.\n"
            "Post-plant at 0:38: 3 attack vs 3 defense alive.\n"
            "Spike planted at C (0:38).\n"
            "Spatial kill feed: 0:52 Boaster killed Mitch with Phantom (C Long -> C Site)."
        ),
        "expected_keywords": ["C", "0:38"],
    },
    {
        "id": "man-advantage-throw",
        "question": "Why did we throw the 4v2 on Bind Round 15?",
        "context": (
            "Match: Cloud9 vs LOUD on Bind (map 1).\n"
            "Round 15: LOUD won by elimination, spike planted.\n"
            "Post-plant at 0:45: 4 attack vs 2 defense alive.\n"
            "Trade rate: 0/4 kills traded within 3.0s.\n"
            "Spatial kill feed: 0:50 cauanzin killed OXY (Hookah -> B Site); 0:58 cauanzin killed v1c (Garden -> B Site)."
        ),
        "expected_keywords": ["4", "2"],
    },
    {
        "id": "traded-opener-positive",
        "question": "Did Cloud9 recover well after losing the opening duel in Round 6?",
        "context": (
            "Match: Cloud9 vs Leviatan on Abyss (map 2).\n"
            "Round 6: Cloud9 won by elimination, spike planted.\n"
            "Opening duel: aspas killed OXY at 0:20 (traded by Xeppaa in 1.4s).\n"
            "Trade rate: 3/4 kills traded within 3.0s."
        ),
        "expected_keywords": ["Xeppaa", "1.4"],
    },
    {
        "id": "follow-up-trade",
        "question": "Who should have traded him?",
        "context": (
            "Match: Cloud9 vs Sentinels on Ascent (map 1).\n"
            "Round 4: Sentinels won by elimination, no plant.\n"
            "Opening duel: zekken killed OXY at 0:18 (untraded within 3.0s; 8.5s to next kill).\n"
            "Spatial kill feed: 0:18 zekken killed OXY with Vandal (A Main -> A Lobby) (first blood); "
            "0:26 zekken killed Xeppaa with Vandal (A Main -> A Lobby)."
        ),
        "history": [
            {"role": "user", "content": "What happened to OXY in Round 4?"},
            {"role": "assistant", "content": "OXY died untraded to zekken at 0:18 in A Lobby."},
        ],
        "expected_keywords": ["Xeppaa"],
    },
]


def numeric_faithfulness(answer: str, context: str, allowed_extra: Iterable[str] = ("3.0", "1", "2", "3")) -> float:
    """Fraction of numeric tokens in `answer` that appear in `context` (or safe structural numbers)."""
    ans_nums = NUMBER_RE.findall(answer or "")
    if not ans_nums:
        return 1.0
    ctx_nums = set(NUMBER_RE.findall(context or "")) | set(allowed_extra)
    matched = sum(1 for n in ans_nums if n in ctx_nums)
    return matched / len(ans_nums)


def hallucinated_names(answer: str, context: str, history: Optional[List[Dict[str, str]]] = None) -> List[str]:
    """Flag unexpected mid-sentence capitalized tokens that do not appear in context, history, or SAFE_VOCAB."""
    allowed_blob = (context or "") + " " + " ".join(m.get("content", "") for m in (history or []))
    allowed_tokens = set(re.findall(r"[A-Za-z0-9]{2,}", allowed_blob))
    allowed_lower = {t.lower() for t in allowed_tokens} | {w.lower() for w in SAFE_VOCAB}

    found: List[str] = []
    for tok in MID_PROPER_RE.findall(answer or ""):
        if tok.lower() in allowed_lower:
            continue
        if tok not in found:
            found.append(tok)
    return found


def evaluate_cases(
    cases: List[Dict[str, Any]],
    analyzer: Optional[Callable[..., Iterable[Dict[str, Any]]]] = None,
) -> Dict[str, Any]:
    run_stream = analyzer or (
        lambda q, ctx, history=None: match_analyst.analyze_stream(q, ctx, history=history)
    )
    accepts_hist = match_analyst._supports_history(run_stream)
    results: List[Dict[str, Any]] = []

    for case in cases:
        t0 = time.perf_counter()
        ttft_ms: Optional[float] = None
        chunks: List[str] = []
        available = False
        reason: Optional[str] = None
        final_text = ""
        history = case.get("history")

        stream_iter = (
            run_stream(case["question"], case["context"], history=history)
            if history and accepts_hist
            else run_stream(case["question"], case["context"])
        )
        for evt in stream_iter:
            etype = evt.get("type")
            if etype == "token":
                if ttft_ms is None:
                    ttft_ms = (time.perf_counter() - t0) * 1000.0
                chunks.append(str(evt.get("text") or ""))
            elif etype == "done":
                available = bool(evt.get("available"))
                final_text = str(evt.get("text") or "".join(chunks))
            elif etype == "error":
                available = False
                reason = str(evt.get("reason") or "error")

        total_ms = (time.perf_counter() - t0) * 1000.0
        if ttft_ms is None:
            ttft_ms = total_ms
        if not final_text:
            final_text = "".join(chunks)

        faithfulness = numeric_faithfulness(final_text, case["context"]) if available else 0.0
        suspect_names = hallucinated_names(final_text, case["context"], history=history) if available else []
        expected = [str(k).lower() for k in (case.get("expected_keywords") or [])]
        lowered = final_text.lower()
        kw_hit = 1.0 if (not expected or all(k in lowered for k in expected)) else 0.0

        results.append(
            {
                "id": case["id"],
                "available": available,
                "reason": reason,
                "ttft_ms": round(ttft_ms, 2),
                "total_ms": round(total_ms, 2),
                "word_count": len(final_text.split()),
                "numeric_faithfulness": round(faithfulness, 3),
                "hallucinated_names": suspect_names,
                "keyword_hit": kw_hit,
                "answer": final_text,
            }
        )

    n = max(1, len(results))
    return {
        "total": len(results),
        "available_rate": round(sum(1 for r in results if r["available"]) / n, 3),
        "avg_ttft_ms": round(sum(r["ttft_ms"] for r in results) / n, 2),
        "avg_total_ms": round(sum(r["total_ms"] for r in results) / n, 2),
        "numeric_faithfulness_rate": round(sum(r["numeric_faithfulness"] for r in results) / n, 3),
        "no_hallucinated_name_rate": round(
            sum(1 for r in results if r["available"] and not r["hallucinated_names"]) / n, 3
        ),
        "keyword_hit_rate": round(sum(r["keyword_hit"] for r in results) / n, 3),
        "cases": results,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Evaluate Wingman AI latency, faithfulness, and grounding.")
    ap.add_argument("--backend", choices=["ollama", "transformers"], default=None)
    ap.add_argument("--model", default=None)
    ap.add_argument("--no-rag", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    s = get_settings()
    if args.backend:
        s.LOCAL_MODEL_BACKEND = args.backend
    if args.model:
        if (s.LOCAL_MODEL_BACKEND or "").lower() == "ollama":
            s.LOCAL_OLLAMA_MODEL = args.model
        else:
            s.LOCAL_MODEL_PATH = args.model
    if args.no_rag:
        s.ENABLE_TACTICAL_RAG = False

    report = evaluate_cases(DEFAULT_CASES)
    if args.json:
        print(json.dumps(report, indent=2))
        return

    print(
        f"Eval ({s.LOCAL_MODEL_BACKEND} / {match_analyst.active_model_name()} | RAG={s.ENABLE_TACTICAL_RAG}): "
        f"{report['total']} cases, available={report['available_rate']:.0%}, "
        f"avg_ttft={report['avg_ttft_ms']}ms, avg_total={report['avg_total_ms']}ms, "
        f"faithfulness={report['numeric_faithfulness_rate']:.0%}, "
        f"clean_names={report['no_hallucinated_name_rate']:.0%}, "
        f"keywords={report['keyword_hit_rate']:.0%}"
    )
    for r in report["cases"]:
        flags = f" names={r['hallucinated_names']}" if r["hallucinated_names"] else ""
        print(
            f"- [{r['id']}] avail={r['available']} ttft={r['ttft_ms']}ms total={r['total_ms']}ms "
            f"faith={r['numeric_faithfulness']}{flags} :: {r['answer'][:100]}"
        )


if __name__ == "__main__":
    main()
