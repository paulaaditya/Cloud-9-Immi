"""VOD entry type and team-name matching helpers (used to recognise a match's VOD on YouTube).

VODs themselves come from each vlr.gg match page (src.vlr.vod_scraper) or a YouTube search
(src.vod.discovery); nothing is listed here by hand.
"""

import re
import unicodedata
from typing import Any, Dict, List, NotRequired, Optional, Tuple, TypedDict



class VodEntry(TypedDict):
    url: str
    title: str
    channel: str
    r1_start_s: float
    round_nudges: NotRequired[Dict[int, float]]
    minimap_windows: NotRequired[List[Tuple[float, float]]]
    round_timestamps: NotRequired[List[Dict[str, Any]]]


_TEAM_ALIAS_GROUPS: Tuple[Tuple[str, ...], ...] = (
    ("cloud9", "c9"),
    ("sentinels", "sen"),
    ("nrg", "nrg esports"),
    ("g2", "g2 esports"),
    ("100 thieves", "100t", "100"),
    ("loud",),
    ("leviatan", "lev"),
    ("paper rex", "prx"),
    ("fnatic", "fnc"),
    ("furia", "fur"),
    ("team heretics", "th"),
    ("gen.g", "geng", "gen g"),
    ("nongshim redforce", "nongshim", "ns"),
    ("team vitality", "vitality", "vit"),
    ("kru", "kru esports"),
    ("team envy", "envy", "nv"),
    ("mibr",),
    ("evil geniuses", "eg"),
    ("team liquid", "liquid", "tl"),
)


def normalize_team_text(text: str) -> str:
    """Lowercase, strip accents, and collapse punctuation/whitespace."""
    decomposed = unicodedata.normalize("NFKD", text or "")
    ascii_text = "".join(ch for ch in decomposed if not unicodedata.combining(ch))
    cleaned = re.sub(r"[^\w\s.]", " ", ascii_text.lower())
    return " ".join(cleaned.split())


_ALIAS_MAP: Dict[str, Tuple[str, ...]] = {}
for _group in _TEAM_ALIAS_GROUPS:
    _norm_group = tuple(dict.fromkeys(normalize_team_text(a) for a in _group))
    for _alias in _norm_group:
        _ALIAS_MAP[_alias] = _norm_group


def get_team_aliases(team_name: str) -> Tuple[str, ...]:
    """Return normalized alias variants for a team name."""
    norm = normalize_team_text(team_name)
    if not norm:
        return ()
    if norm in _ALIAS_MAP:
        return _ALIAS_MAP[norm]
    stripped = re.sub(r"\b(esports|team|gaming)\b", "", norm).strip()
    variants = [norm]
    if stripped and stripped != norm:
        if stripped in _ALIAS_MAP:
            return _ALIAS_MAP[stripped]
        variants.append(stripped)
    return tuple(dict.fromkeys(variants))


def text_matches_team(text: str, team_name: str) -> bool:
    """Return True if any alias for team_name appears as a word-bounded token in text."""
    norm_text = normalize_team_text(text)
    if not norm_text:
        return False
    for alias in get_team_aliases(team_name):
        if re.search(rf"(?<!\w){re.escape(alias)}(?!\w)", norm_text):
            return True
    return False
