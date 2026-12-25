import importlib.util
import json
from pathlib import Path

from src.ai.tactical_rag import (
    TacticalKnowledgeBase,
    format_coaching_references,
    infer_tactical_phase,
)


def test_bm25_retriever_prefers_matching_map_and_phase(tmp_path: Path):
    kb_path = tmp_path / "kb.jsonl"
    rows = [
        {
            "id": "1",
            "title": "Ascent A Main Reclear vs Sova Dart",
            "map": "ascent",
            "phase": "default",
            "agents": ["sova", "omen"],
            "speaker": "VCT Analyst",
            "source_url": "https://example.com/1",
            "text": "When defenders lose A Main early on Ascent, avoid solo dry-peeking into Sova recon; pair flash with paranoia to reclear wine.",
        },
        {
            "id": "2",
            "title": "Lotus C Mound Anti-Eco Spacing",
            "map": "lotus",
            "phase": "anti_eco",
            "agents": ["raze", "omen"],
            "speaker": "VCT Analyst",
            "source_url": "https://example.com/2",
            "text": "Against thrifty buys on Lotus C Mound, keep trade distance under 8 meters and clear close right cubby with paint shells.",
        },
    ]
    kb_path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")

    kb = TacticalKnowledgeBase(kb_path)
    hits = kb.retrieve("Why did we lose A Main early to Sova?", map_name="Ascent", phase="default", top_k=1)
    assert len(hits) == 1
    assert hits[0].id == "1"

    block = format_coaching_references(hits)
    assert "<coaching_reference>" in block
    assert "Ascent A Main Reclear vs Sova Dart" in block
    assert "</coaching_reference>" in block


def test_infer_tactical_phase_extracts_valorant_phases():
    assert infer_tactical_phase("How should we play the post-plant spike hold?") == "post_plant"
    assert infer_tactical_phase("Why did we lose the eco thrifty round?") == "anti_eco"
    assert infer_tactical_phase("Retake timing on B site?") == "retake"
    assert infer_tactical_phase("Why did we lose pistol?") == "pistol"


def test_vtt_cleaning_and_chunking():
    tool = Path(__file__).resolve().parents[1] / "tools" / "ingest_vct_transcripts.py"
    spec = importlib.util.spec_from_file_location("ingest_vct_transcripts", tool)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)

    sample_vtt = """WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000 align:start position:0%
Wait so on Ascent A main

00:00:03.000 --> 00:00:05.000
Wait so on Ascent A main
you have to break the Sova <00:00:04.200><c>dart</c> first.
"""
    cleaned = mod.clean_vtt_text(sample_vtt)
    assert "WEBVTT" not in cleaned
    assert "<00:00:" not in cleaned
    assert cleaned.count("Wait so on Ascent A main") == 1
    assert "Sova dart first." in cleaned

    chunks = mod.chunk_transcript(
        cleaned,
        meta={"speaker": "Thinking Man's VALORANT", "source_url": "https://youtu.be/abc", "title": "Ascent Breakdown"},
        target_words=8,
    )
    assert len(chunks) >= 1
    assert chunks[0]["map"] == "ascent"
    assert chunks[0]["speaker"] == "Thinking Man's VALORANT"


def test_match_analyst_injects_coaching_reference_separately_from_match_data(monkeypatch):
    from src.ai import match_analyst

    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "active_model_name", lambda: "qwen3.5:9b")
    seen = {}

    def fake_gen(prompt: str, system: str) -> str:
        seen["prompt"] = prompt
        seen["system"] = system
        return "Pair paranoia with a swing."

    out = match_analyst.analyze(
        "Why did we lose A Main early to Sova?",
        "Match: Cloud9 vs Sentinels on Ascent (map 1).\nRound 4: Sentinels won.",
        generate=fake_gen,
    )
    assert out["available"] is True
    assert "<coaching_reference>" in seen["prompt"]
    assert "<match_data>" in seen["prompt"]
    assert seen["prompt"].index("</coaching_reference>") < seen["prompt"].index("<match_data>")


def test_strict_phase_gate_blocks_pistol_and_wrong_phase_cards(tmp_path: Path):
    kb_path = tmp_path / "kb.jsonl"
    rows = [
        {
            "id": "pistol-card",
            "title": "Pistol Trade Spacing",
            "map": "any",
            "phase": "pistol",
            "agents": [],
            "speaker": "VCT Analyst",
            "source_url": "seed",
            "text": "In pistol rounds trade spacing matters.",
        },
        {
            "id": "lotus-default",
            "title": "Lotus A Rubble Default",
            "map": "lotus",
            "phase": "default",
            "agents": [],
            "speaker": "VCT Analyst",
            "source_url": "seed",
            "text": "Stay within 8 meters fighting A Rubble.",
        },
        {
            "id": "lotus-eco",
            "title": "Lotus C Mound Anti-Eco",
            "map": "lotus",
            "phase": "anti_eco",
            "agents": [],
            "speaker": "VCT Analyst",
            "source_url": "seed",
            "text": "Clear C Mound with utility against thrifty buys.",
        },
    ]
    kb_path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    kb = TacticalKnowledgeBase(kb_path)

    # Pistol card must not bleed into a general rifle/trade question.
    assert kb.retrieve("What cost us Round 4 untraded kill?", map_name="Ascent", top_k=2) == []

    # Default and anti-eco Lotus cards must not bleed into a Lotus post-plant question.
    assert kb.retrieve("How should we adjust this Lotus post-plant?", map_name="Lotus", top_k=2) == []

    # Pistol card still appears when the user explicitly asks about pistol.
    pistol_hits = kb.retrieve("How should we space in pistol rounds?", map_name="Ascent", top_k=2)
    assert [h.id for h in pistol_hits] == ["pistol-card"]


def test_speaker_priority_and_compact_formatting(tmp_path: Path):
    kb_path = tmp_path / "kb.jsonl"
    long_text = " ".join(
        ["Rotate timing on Haven C depends on keeping passive Garage info before over-rotating."] * 12
    )
    rows = [
        {
            "id": "broadcast-card",
            "title": "Broadcast Call",
            "map": "haven",
            "phase": "default",
            "agents": [],
            "speaker": "VCT Broadcast",
            "source_url": "yt:b",
            "text": "On Haven defense keep Garage info before rotating early to A Lobby.",
        },
        {
            "id": "sliggy-card",
            "title": "Sliggy Review",
            "map": "haven",
            "phase": "default",
            "agents": [],
            "speaker": "Sliggy",
            "source_url": "yt:s",
            "text": "On Haven defense keep Garage info before rotating early to A Lobby.",
        },
        {
            "id": "long-card",
            "title": "Long Breakdown",
            "map": "haven",
            "phase": "default",
            "agents": [],
            "speaker": "Thinking Man's VALORANT",
            "source_url": "yt:t",
            "text": long_text,
        },
    ]
    kb_path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
    kb = TacticalKnowledgeBase(kb_path)

    hits = kb.retrieve("Haven defense Garage info rotating", map_name="Haven", phase="default", top_k=2)
    assert hits[0].speaker == "Sliggy"
    assert hits[0].id == "sliggy-card"

    long_card = next(c for c in kb.cards if c.id == "long-card")
    block = format_coaching_references([long_card], max_words=60)
    assert "Thinking Man's VALORANT" in block
    assert "..." in block
    # Inner snippet text should be capped to ~60 words (plus header tokens)
    content_line = block.splitlines()[1].split(": ", 1)[1]
    assert len(content_line.split()) <= 60


def test_distill_card_strips_sponsors_and_cross_match_names():
    tool = Path(__file__).resolve().parents[1] / "tools" / "distill_rag_kb.py"
    spec = importlib.util.spec_from_file_location("distill_rag_kb", tool)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)

    sponsor_card = {
        "id": "s1",
        "map": "ascent",
        "phase": "default",
        "speaker": "VCT Broadcast",
        "source_url": "yt:1",
        "text": "Going to the Coinbase win condition because they need to rotate mid and trade utility.",
    }
    assert mod.distill_card(sponsor_card) is None

    noisy_card = {
        "id": "n1",
        "map": "ascent",
        "phase": "default",
        "speaker": "Sliggy",
        "source_url": "yt:2",
        "text": (
            "Yeah uh crazy clip bro. When defenders lose A Main early on Ascent, "
            "you should never let Kane solo swing without utility or a teammate holding the trade."
        ),
    }
    distilled = mod.distill_card(noisy_card)
    assert distilled is not None
    assert "Kane" not in distilled["text"]
    assert "A Main" in distilled["text"]
    assert "trade" in distilled["text"].lower()
    assert len(distilled["text"].split()) <= 55
