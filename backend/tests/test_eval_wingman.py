import importlib.util
from pathlib import Path


def _load_eval():
    tool = Path(__file__).resolve().parents[1] / "tools" / "eval_wingman.py"
    spec = importlib.util.spec_from_file_location("eval_wingman", tool)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def test_numeric_faithfulness_and_summary_metrics():
    mod = _load_eval()
    assert mod.numeric_faithfulness("OXY had 245 ACS in Round 4.", "OXY ACS 245, Round 4") == 1.0
    assert mod.numeric_faithfulness("OXY had 999 ACS in Round 4.", "OXY ACS 245, Round 4") < 1.0

    cases = [
        {
            "id": "c1",
            "question": "Summarize Round 4",
            "context": "Match: Cloud9 vs Sentinels on Ascent (map 1).\nRound 4: Cloud9 won. OXY ACS 245.",
            "expected_keywords": ["OXY", "Round 4"],
        },
        {
            "id": "c2",
            "question": "How much armor did Xeppaa buy?",
            "context": "Match: Cloud9 vs Sentinels on Ascent (map 1).\nRound 4: Cloud9 won.",
            "expected_keywords": ["not"],
        },
    ]

    def fake_analyzer(q: str, ctx: str):
        if "armor" in q:
            text = "The match data does not show armor buys."
        else:
            text = "OXY led Round 4 with 245 ACS."
        yield {"type": "token", "text": text}
        yield {"type": "done", "available": True, "model": "mock", "text": text}

    report = mod.evaluate_cases(cases, analyzer=fake_analyzer)
    assert report["total"] == 2
    assert report["available_rate"] == 1.0
    assert report["numeric_faithfulness_rate"] == 1.0
    assert report["no_hallucinated_name_rate"] == 1.0
    assert report["keyword_hit_rate"] == 1.0
    assert report["avg_ttft_ms"] >= 0.0
    assert report["avg_total_ms"] >= 0.0


def test_hallucinated_names_and_expanded_default_cases():
    mod = _load_eval()
    assert len(mod.DEFAULT_CASES) >= 10
    ctx = "Match: Cloud9 vs Sentinels on Ascent. zekken killed OXY at 0:18."
    assert mod.hallucinated_names("Pair Xeppaa with OXY on Ascent.", ctx) == ["Xeppaa"]
    assert mod.hallucinated_names("zekken caught OXY on Ascent A Main.", ctx) == []
    assert mod.hallucinated_names("It was like Kane died.", ctx) == ["Kane"]
