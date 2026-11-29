"""Training examples for finetuning the local model on the timeout advisor's wording task."""

import json

from src.ai import gemini, sft_data

ADVICE = {
    "map": "lotus",
    "opp_side": "attacker",
    "situation_text": "Lost last 2",
    "facts": ["41 attacking rounds after losing two or more in a row: attack won 41.5%, planted in 78.0%."],
    "adjustments": [
        {"kind": "site", "rounds": 15, "confidence": "low", "text": "Expect Site 3: 36.6% of their plants, median plant at 55.4s. Hold it with two."},
        {"kind": "economy", "rounds": 41, "confidence": "high", "text": "They full buy in 70.0% of these rounds."},
    ],
}


def test_target_only_uses_numbers_from_the_facts_and_follows_the_limits():
    target = sft_data.target_for(ADVICE)
    facts = gemini.build_facts(ADVICE)
    assert gemini.validate(target, facts) is not None
    assert len(target["call"].split()) <= 60
    assert 1 <= len(target["priorities"]) <= 3
    assert all(len(p.split()) <= 12 for p in target["priorities"])


def test_low_confidence_adjustment_is_called_a_lead_with_its_rounds():
    call = sft_data.target_for(ADVICE)["call"]
    assert "lead" in call.lower() and "15 rounds" in call


def test_example_is_a_chat_with_the_same_system_prompt_and_facts_the_model_sees_at_runtime():
    ex = sft_data.example_for(ADVICE)
    roles = [m["role"] for m in ex["messages"]]
    assert roles == ["system", "user", "assistant"]
    assert ex["messages"][0]["content"] == gemini.SYSTEM
    assert ex["messages"][1]["content"] == "Facts:\n- " + "\n- ".join(gemini.build_facts(ADVICE))
    assert json.loads(ex["messages"][2]["content"])["call"]


def test_no_adjustments_gives_no_example():
    assert sft_data.example_for({**ADVICE, "adjustments": []}) is None
