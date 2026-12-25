"""Offline distillation pipeline for turning raw YouTube caption chunks into compact tactical principle cards.

Runs deterministically in pure Python by default (zero GPU/VRAM), prioritizing analyst/coach transcripts
(VCT Analyst, Sliggy, Thinking Man's VALORANT, tdawgg), stripping sponsor reads/banter/noisy play-by-play,
masking cross-match proper-noun chatter, and deduplicating near-identical cards.

Usage (from c9-oracle/backend):
    .venv/Scripts/python.exe tools/distill_rag_kb.py --in data/vct_analyst_kb.jsonl --out data/vct_analyst_kb_distilled.jsonl
"""

from __future__ import annotations

import argparse
from collections import Counter
import json
from pathlib import Path
import re
from typing import Any, Dict, List, Set

from src.ai.tactical_rag import TACTICAL_TERMS, infer_tactical_phase

SPONSOR_NOISE_RE = re.compile(
    r"\b(?:coinbase|red ?bull|secretlab|verizon|mastercard|aws|prime gaming|subscrib\w*|merch|sponsor\w*|"
    r"giveaway|promo code|use code|link in description|smash that like|drop a like|twitch prime|"
    r"patreon|pick'?ems?|vfl|fantasy league|watch party|chat\b|donat\w*|follow me)\b",
    re.IGNORECASE,
)

CONVERSATIONAL_NOISE_RE = re.compile(
    r"\b(?:uh+|um+|yeah+|bro|dude|insane|crazy|unbelievable|oh my god|what the|holy|let'?s go|"
    r"haha+|lol|clip that|cooked|diffed|mogg\w*|troll\w*|int\w*|cuz|gonna|wanna|kinda|sorta|maybe|"
    r"i think|i guess|i mean|you know|screw|mates|guys)\b",
    re.IGNORECASE,
)

SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+")
WORD_RE = re.compile(r"[a-z0-9]+")

COACHING_VERBS_RE = re.compile(
    r"\b(?:should|need to|have to|must|avoid|don't|do not|always|never|instead|better to|want to|"
    r"make sure|key is|problem is|because|when|against|if you|if they|pair|hold|clear|contest|force|"
    r"delay|punish|reset|rotate|anchor|trade|space|stack|split|fake|reclear|deny|bait|save|eco|exec\w*)\b",
    re.IGNORECASE,
)

SAFE_PROPER_NOUNS: Set[str] = {
    # Maps
    "Abyss", "Ascent", "Bind", "Breeze", "Corrode", "Fracture", "Haven",
    "Icebox", "Lotus", "Pearl", "Split", "Summit", "Sunset",
    # Agents
    "Astra", "Breach", "Brimstone", "Chamber", "Clove", "Cypher", "Deadlock",
    "Fade", "Gekko", "Harbor", "Iso", "Jett", "Kayo", "Killjoy", "Neon",
    "Omen", "Phoenix", "Raze", "Reyna", "Sage", "Skye", "Sova", "Tejo",
    "Viper", "Vyse", "Waylay", "Yoru",
    # Callouts / tactical nouns commonly capitalized
    "A", "B", "C", "Mid", "Main", "Lobby", "Site", "Spawn", "Market", "Tree",
    "Cat", "Catwalk", "Short", "Long", "Heaven", "Hell", "Rubble", "Mound",
    "Bend", "Garage", "Logs", "Mail", "Vents", "Hookah", "Showers", "Lamps",
    "Garden", "Hall", "Halls", "Pillar", "Pillars", "Screen", "Yellow", "Orange",
    "Snowman", "Elbow", "Cave", "Wine", "Ramp", "Ramps", "Link", "Art", "Tubes",
    "Vandal", "Phantom", "Operator", "Outlaw", "Sheriff", "Ghost", "Classic",
    "Spectre", "Stinger", "Bulldog", "Guardian", "Judge", "Bucky", "Shorty",
    "Frenzy", "Marshal", "Odin", "Ares", "Spike", "Orb", "Ult", "Ultimate",
    "Valorant", "VALORANT", "VCT", "IGL", "Eco", "Bonus", "Thrifty", "Pistol",
    # Common sentence-start words
    "When", "Where", "What", "Why", "How", "If", "After", "Before", "Against",
    "During", "Avoid", "Keep", "Hold", "Pair", "Clear", "Contest", "Force",
    "Attack", "Attacking", "Defense", "Defending", "Defenders", "Attackers",
    "Retake", "Retakers", "Post", "Plant", "Planting", "Default", "Execute",
    "Never", "Always", "Stop", "Start", "Make", "Use", "Play", "Stay", "Push",
    "Pull", "Drop", "Swap", "Save", "Give", "Take", "Trade", "Crossfire",
    "First", "Second", "Third", "Both", "One", "Two", "Three", "Four", "Five",
    "Round", "Rounds", "Map", "Maps", "Team", "Teams", "Player", "Players",
    "The", "This", "That", "These", "Those", "They", "Their", "There", "Here",
    "In", "On", "At", "To", "For", "From", "With", "Without", "Into", "Over",
    "Under", "Because", "Instead", "Rather", "Even", "Still", "Only", "Just",
    "Most", "More", "Less", "Many", "Some", "Any", "No", "Not", "Yes", "Good",
    "Bad", "Best", "Better", "Key", "Main", "Early", "Late", "Slow", "Fast",
}

# Match standalone mid-sentence capitalized tokens that look like player handles or team tags
PROPER_NAME_RE = re.compile(r"(?<=[a-z,;] )([A-Z][a-zA-Z0-9]{2,14})\b")


def _tactical_score(sentence: str) -> float:
    words = WORD_RE.findall(sentence.lower())
    if len(words) < 10 or len(words) > 48:
        return 0.0
    if SPONSOR_NOISE_RE.search(sentence):
        return 0.0
    tactical_hits = sum(1 for w in set(words) if w in TACTICAL_TERMS)
    if tactical_hits < 2:
        return 0.0
    verb_hits = len(COACHING_VERBS_RE.findall(sentence))
    if verb_hits == 0:
        return 0.0
    noise_hits = len(CONVERSATIONAL_NOISE_RE.findall(sentence))
    if noise_hits >= 2:
        return 0.0
    return (tactical_hits * 1.4) + (verb_hits * 0.6) - (noise_hits * 1.5)


def anonymize_cross_match_names(text: str) -> str:
    """Replace likely mid-sentence cross-match player/team names with neutral role wording."""
    def _sub(match: re.Match[str]) -> str:
        tok = match.group(1)
        if tok in SAFE_PROPER_NOUNS:
            return tok
        return "a player"

    cleaned = PROPER_NAME_RE.sub(_sub, text)
    cleaned = re.sub(r"\ba player(?:'s)?\s+(?:and|or)\s+a player\b", "two teammates", cleaned)
    cleaned = re.sub(r"\b(?:a player\s+){2,}", "a player ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def distill_card(card: Dict[str, Any], *, min_score: float = 3.4, max_words: int = 55) -> Dict[str, Any] | None:
    """Return a distilled, player-agnostic tactical card or None if the raw chunk lacks coaching signal."""
    speaker = str(card.get("speaker") or "VCT Analyst")
    raw_text = str(card.get("text") or "").strip()
    if not raw_text:
        return None

    # Always preserve curated seed cards verbatim.
    if speaker.strip().lower() == "vct analyst" and str(card.get("source_url") or "").startswith("seed:"):
        return {**card, "text": re.sub(r"\s+", " ", raw_text)}

    # Reject sponsor-heavy chunks outright for raw broadcast/YouTube captions.
    if SPONSOR_NOISE_RE.search(raw_text):
        return None

    sentences = [s.strip() for s in SENTENCE_SPLIT_RE.split(raw_text) if s.strip()]
    if not sentences:
        return None

    scored = [(_tactical_score(s), s) for s in sentences]
    scored = [(sc, s) for sc, s in scored if sc >= min_score]
    if not scored:
        return None

    scored.sort(key=lambda item: item[0], reverse=True)
    chosen: List[str] = []
    word_total = 0
    for _, sent in scored[:2]:
        anon = anonymize_cross_match_names(sent)
        # Skip sentences that degraded into repeated placeholders
        if anon.count("a player") >= 3:
            continue
        wcount = len(anon.split())
        if chosen and word_total + wcount > max_words:
            break
        if wcount > max_words:
            anon = " ".join(anon.split()[:max_words]).rstrip(",;:") + "."
            wcount = max_words
        chosen.append(anon if anon.endswith((".", "!", "?")) else anon + ".")
        word_total += wcount

    if not chosen:
        return None

    distilled_text = " ".join(chosen)
    phase = str(card.get("phase") or infer_tactical_phase(distilled_text) or "general").lower()
    if phase == "general":
        inferred = infer_tactical_phase(distilled_text)
        if inferred:
            phase = inferred

    return {
        "id": str(card.get("id") or ""),
        "title": f"{str(card.get('map') or 'any').title()} {phase.replace('_', ' ').title()} Principle ({speaker})",
        "map": str(card.get("map") or "any").lower(),
        "phase": phase,
        "agents": list(card.get("agents") or []),
        "speaker": speaker,
        "source_url": str(card.get("source_url") or ""),
        "text": distilled_text,
    }


def _dedup_fingerprint(text: str) -> str:
    tokens = [w for w in WORD_RE.findall(text.lower()) if len(w) > 3]
    return " ".join(sorted(set(tokens))[:12])


def distill_kb(in_path: Path, out_path: Path, *, min_score: float = 3.4, max_per_source_bucket: int = 80) -> Dict[str, Any]:
    rows: List[Dict[str, Any]] = []
    for line in in_path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            try:
                rows.append(json.loads(line))
            except ValueError:
                continue

    # Process higher-value analyst voices before raw broadcast play-by-play.
    priority = {"vct analyst": 0, "sliggy": 1, "thinking man's valorant": 2, "tdawgg": 3, "vct broadcast": 4}
    rows.sort(key=lambda r: priority.get(str(r.get("speaker") or "").strip().lower(), 5))

    kept: List[Dict[str, Any]] = []
    seen_fps: Set[str] = set()
    seen_sentences: Set[str] = set()
    bucket_counts: Counter[tuple[str, str, str]] = Counter()
    speaker_counts: Counter[str] = Counter()

    for row in rows:
        card = distill_card(row, min_score=min_score)
        if card is None:
            continue
        is_seed = card["speaker"].lower() == "vct analyst" and card["source_url"].startswith("seed:")
        if not is_seed:
            sents = [s.strip() for s in SENTENCE_SPLIT_RE.split(card["text"]) if s.strip()]
            unique_sents = [s for s in sents if _dedup_fingerprint(s) not in seen_sentences]
            if not unique_sents:
                continue
            card["text"] = " ".join(unique_sents)
            for s in unique_sents:
                seen_sentences.add(_dedup_fingerprint(s))
        fp = _dedup_fingerprint(card["text"])
        if fp and fp in seen_fps:
            continue
        bucket = (card["speaker"], card["map"], card["phase"])
        if not is_seed and bucket_counts[bucket] >= max_per_source_bucket:
            continue
        seen_fps.add(fp)
        bucket_counts[bucket] += 1
        speaker_counts[card["speaker"]] += 1
        kept.append(card)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(json.dumps(c, ensure_ascii=False) for c in kept) + "\n", encoding="utf-8")
    return {
        "input_cards": len(rows),
        "output_cards": len(kept),
        "by_speaker": dict(speaker_counts),
        "out_path": str(out_path),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Distill raw YouTube transcript RAG chunks into compact tactical cards.")
    ap.add_argument("--in", dest="in_path", default="data/vct_analyst_kb.jsonl")
    ap.add_argument("--out", dest="out_path", default="data/vct_analyst_kb_distilled.jsonl")
    ap.add_argument("--min-score", type=float, default=3.4)
    ap.add_argument("--max-per-bucket", type=int, default=80)
    args = ap.parse_args()

    stats = distill_kb(
        Path(args.in_path),
        Path(args.out_path),
        min_score=args.min_score,
        max_per_source_bucket=args.max_per_bucket,
    )
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
