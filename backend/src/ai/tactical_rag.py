"""Zero-VRAM BM25 retriever for VCT caster/analyst tactical breakdown principles."""

from __future__ import annotations

from collections import Counter
from functools import lru_cache
import json
import math
from pathlib import Path
import re
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field

from src.config import get_settings

TOKEN_RE = re.compile(r"[a-z0-9]+")

PHASE_KEYWORDS: Dict[str, tuple[str, ...]] = {
    "pistol": ("pistol", "round 1", "round 13", "r1", "r13", "classic", "ghost", "frenzy"),
    "anti_eco": ("eco", "thrifty", "bonus", "save", "force", "stinger", "spectre", "sheriff", "marshal"),
    "post_plant": ("post-plant", "post plant", "planted", "spike", "lineup", "ping", "delay"),
    "retake": ("retake", "defuse", "flood", "pinch", "tap"),
    "default": ("default", "opener", "opening", "first blood", "lurk", "mid", "reclear", "space", "trade"),
    "execute": ("execute", "hit", "split", "entry", "choke", "smoke", "flash"),
}


class TacticalCard(BaseModel):
    id: str
    title: str
    map: str = "any"
    phase: str = "general"
    agents: List[str] = Field(default_factory=list)
    speaker: str = "VCT Analyst"
    source_url: str = ""
    text: str


STRICT_PHASES = frozenset({"pistol", "anti_eco"})
MIN_BM25_SCORE = 1.25
DEFAULT_MAX_REF_WORDS = 65

SPEAKER_BOOST: Dict[str, float] = {
    "vct analyst": 1.2,
    "sliggy": 1.0,
    "thinking man's valorant": 0.9,
    "tdawgg": 0.75,
    "vct broadcast": 0.0,
}

TACTICAL_TERMS = frozenset(
    {
        "trade",
        "traded",
        "untraded",
        "spacing",
        "crossfire",
        "timing",
        "utility",
        "rotate",
        "rotation",
        "default",
        "anchor",
        "retake",
        "plant",
        "recon",
        "flash",
        "smoke",
        "execute",
        "exec",
        "lurk",
        "swing",
        "info",
        "mid",
        "choke",
        "orb",
        "thrifty",
        "eco",
        "bonus",
        "timeout",
    }
)


def _tokenize(text: str) -> List[str]:
    return TOKEN_RE.findall((text or "").lower())


def infer_tactical_phase(text: str) -> Optional[str]:
    lowered = (text or "").lower()
    for phase, terms in PHASE_KEYWORDS.items():
        if any(re.search(rf"\b{re.escape(term)}\b", lowered) for term in terms):
            return phase
    return None


class TacticalKnowledgeBase:
    """Pure-Python BM25 + metadata-boosted retriever over JSONL tactical principle cards."""

    def __init__(self, kb_path: Path, k1: float = 1.5, b: float = 0.75) -> None:
        self.kb_path = kb_path
        self.k1 = k1
        self.b = b
        self.cards: List[TacticalCard] = []
        self._doc_freqs: List[Counter[str]] = []
        self._doc_lens: List[int] = []
        self._idf: Dict[str, float] = {}
        self._avg_dl: float = 1.0
        self._load()

    def _load(self) -> None:
        if not self.kb_path.exists():
            return
        for idx, raw in enumerate(self.kb_path.read_text(encoding="utf-8").splitlines()):
            line = raw.strip()
            if not line:
                continue
            try:
                data: Dict[str, Any] = json.loads(line)
                card = TacticalCard(
                    id=str(data.get("id") or f"card-{idx}"),
                    title=str(data.get("title") or "Tactical Note"),
                    map=str(data.get("map") or "any").strip().lower(),
                    phase=str(data.get("phase") or "general").strip().lower(),
                    agents=[str(a).strip().lower() for a in (data.get("agents") or [])],
                    speaker=str(data.get("speaker") or "VCT Analyst"),
                    source_url=str(data.get("source_url") or ""),
                    text=str(data.get("text") or "").strip(),
                )
            except (ValueError, TypeError):
                continue
            if not card.text:
                continue
            tokens = _tokenize(f"{card.title} {card.map} {card.phase} {' '.join(card.agents)} {card.text}")
            self.cards.append(card)
            self._doc_freqs.append(Counter(tokens))
            self._doc_lens.append(len(tokens))

        if not self.cards:
            return
        n_docs = len(self.cards)
        self._avg_dl = sum(self._doc_lens) / max(1, n_docs)
        df: Counter[str] = Counter()
        for counts in self._doc_freqs:
            for term in counts:
                df[term] += 1
        self._idf = {
            term: math.log(1.0 + (n_docs - freq + 0.5) / (freq + 0.5))
            for term, freq in df.items()
        }

    def retrieve(
        self,
        query: str,
        *,
        map_name: Optional[str] = None,
        phase: Optional[str] = None,
        top_k: int = 2,
        min_bm25: float = MIN_BM25_SCORE,
    ) -> List[TacticalCard]:
        if not self.cards or top_k <= 0:
            return []
        q_tokens = _tokenize(query)
        target_map = (map_name or "").strip().lower()
        target_phase = (phase or infer_tactical_phase(query) or "").strip().lower()

        scored: List[tuple[float, TacticalCard]] = []
        for idx, card in enumerate(self.cards):
            # Strict phase gate: never inject economy-specific cards (pistol/anti_eco) unless requested.
            if card.phase in STRICT_PHASES and card.phase != target_phase:
                continue
            # When the caller asks about a specific phase, skip cards written for a different non-general phase.
            if target_phase and card.phase not in (target_phase, "general"):
                continue

            counts = self._doc_freqs[idx]
            dl = max(1, self._doc_lens[idx])
            bm25 = 0.0
            for term in q_tokens:
                tf = counts.get(term, 0)
                if tf == 0:
                    continue
                idf = self._idf.get(term, 0.0)
                denom = tf + self.k1 * (1.0 - self.b + self.b * (dl / self._avg_dl))
                bm25 += idf * ((tf * (self.k1 + 1.0)) / max(1e-9, denom))

            # Never pull a card on metadata boost alone; require real lexical relevance first.
            if bm25 < min_bm25:
                continue

            boost = 0.0
            if target_map:
                if card.map == target_map:
                    boost += 2.0
                elif card.map != "any":
                    continue
            if target_phase and card.phase == target_phase:
                boost += 1.25

            speaker_key = card.speaker.strip().lower()
            boost += SPEAKER_BOOST.get(speaker_key, 0.25)

            tactical_hits = sum(1 for t in TACTICAL_TERMS if counts.get(t, 0) > 0)
            boost += min(0.6, 0.1 * tactical_hits)

            scored.append((bm25 + boost, card))

        scored.sort(key=lambda item: item[0], reverse=True)
        return [card for _, card in scored[:top_k]]


def _compact_text(text: str, max_words: int) -> str:
    words = (text or "").split()
    if max_words <= 0 or len(words) <= max_words:
        return " ".join(words)
    return " ".join(words[:max_words]).rstrip(",;:") + "..."


def format_coaching_references(cards: List[TacticalCard], max_words: int = DEFAULT_MAX_REF_WORDS) -> str:
    if not cards:
        return ""
    lines = ["<coaching_reference>"]
    for c in cards:
        snippet = _compact_text(c.text, max_words)
        lines.append(f"- [{c.speaker} | {c.map}/{c.phase}] {c.title}: {snippet}")
    lines.append("</coaching_reference>")
    return "\n".join(lines)


@lru_cache(maxsize=4)
def _cached_kb(resolved_path: str) -> TacticalKnowledgeBase:
    return TacticalKnowledgeBase(Path(resolved_path))


def retrieve_references(
    query: str,
    *,
    map_name: Optional[str] = None,
    phase: Optional[str] = None,
    top_k: Optional[int] = None,
) -> str:
    s = get_settings()
    if not s.ENABLE_TACTICAL_RAG:
        return ""
    raw_path = Path(s.TACTICAL_RAG_KB_PATH)
    kb_path = raw_path if raw_path.is_absolute() else (s.PROJECT_ROOT / raw_path).resolve()
    if not kb_path.exists():
        return ""
    kb = _cached_kb(str(kb_path))
    cards = kb.retrieve(
        query,
        map_name=map_name,
        phase=phase,
        top_k=top_k if top_k is not None else s.TACTICAL_RAG_TOP_K,
    )
    return format_coaching_references(cards)
