"""Ingest VCT caster/analyst YouTube transcripts (via yt-dlp) or local .vtt files into the tactical RAG KB.

Usage (from c9-oracle/backend):
    .venv/Scripts/python.exe tools/ingest_vct_transcripts.py --url "https://www.youtube.com/watch?v=..." --speaker "Sliggy"
    .venv/Scripts/python.exe tools/ingest_vct_transcripts.py --vtt path/to/captions.en.vtt --title "Ascent VOD Review"
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
from pathlib import Path
import re
import subprocess
import tempfile
from typing import Any, Dict, List

from src.ai.tactical_rag import infer_tactical_phase

TIMESTAMP_LINE_RE = re.compile(r"^\d{2}:\d{2}:\d{2}[.,]\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}[.,]\d{3}")
INLINE_TAG_RE = re.compile(r"<[^>]+>")
BRACKET_NOISE_RE = re.compile(r"\[(?:music|applause|laughter|inaudible)\]", re.IGNORECASE)

VALORANT_MAPS = (
    "abyss",
    "ascent",
    "bind",
    "breeze",
    "corrode",
    "fracture",
    "haven",
    "icebox",
    "lotus",
    "pearl",
    "split",
    "summit",
    "sunset",
)

VALORANT_AGENTS = (
    "astra",
    "breach",
    "brimstone",
    "chamber",
    "clove",
    "cypher",
    "deadlock",
    "fade",
    "gekko",
    "harbor",
    "iso",
    "jett",
    "kayo",
    "kay/o",
    "killjoy",
    "neon",
    "omen",
    "phoenix",
    "raze",
    "reyna",
    "sage",
    "skye",
    "sova",
    "tejo",
    "viper",
    "vyse",
    "waylay",
    "yoru",
)


def _strip_non_ascii(text: str) -> str:
    cleaned = text.encode("ascii", errors="ignore").decode("ascii")
    return re.sub(r"\s+", " ", cleaned).strip()


def clean_vtt_text(vtt_content: str) -> str:
    """Strip WebVTT headers/timestamps/inline cue tags and deduplicate rolling caption lines."""
    lines: List[str] = []
    prev_norm = ""
    for raw in (vtt_content or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith(("WEBVTT", "Kind:", "Language:", "NOTE")):
            continue
        if line.isdigit() or TIMESTAMP_LINE_RE.match(line):
            continue
        line = html.unescape(INLINE_TAG_RE.sub("", line))
        line = BRACKET_NOISE_RE.sub("", line)
        line = line.replace(">>", " ")
        line = _strip_non_ascii(line)
        if not line:
            continue
        norm = line.lower()
        if norm == prev_norm:
            continue
        # Rolling auto-captions often emit prefix + new suffix; keep only the longer extension.
        if prev_norm and norm.startswith(prev_norm) and lines:
            lines[-1] = line
            prev_norm = norm
            continue
        if prev_norm and prev_norm.endswith(norm):
            continue
        prev_norm = norm
        lines.append(line)
    return " ".join(lines)


def _detect_map(text: str) -> str:
    lowered = text.lower()
    for m in VALORANT_MAPS:
        if re.search(rf"\b{re.escape(m)}\b", lowered):
            return m
    return "any"


def _detect_agents(text: str) -> List[str]:
    lowered = text.lower()
    found: List[str] = []
    for agent in VALORANT_AGENTS:
        if re.search(rf"\b{re.escape(agent)}\b", lowered):
            canon = "kay/o" if agent == "kayo" else agent
            if canon not in found:
                found.append(canon)
    return found


def chunk_transcript(
    text: str,
    meta: Dict[str, Any],
    *,
    target_words: int = 180,
    overlap_words: int = 30,
) -> List[Dict[str, Any]]:
    words = (text or "").split()
    if not words:
        return []
    step = max(1, target_words - min(overlap_words, max(0, target_words // 2)))
    chunks: List[Dict[str, Any]] = []
    title = str(meta.get("title") or "VCT Analyst Breakdown")
    speaker = str(meta.get("speaker") or "VCT Analyst")
    source_url = str(meta.get("source_url") or "")

    for idx, start in enumerate(range(0, len(words), step)):
        segment = " ".join(words[start : start + target_words]).strip()
        if not segment:
            continue
        digest = hashlib.sha1(f"{source_url}:{idx}:{segment[:80]}".encode("utf-8")).hexdigest()[:12]
        chunks.append(
            {
                "id": f"yt-{digest}",
                "title": f"{title} (Part {idx + 1})" if len(words) > target_words else title,
                "map": str(meta.get("map") or _detect_map(f"{title} {segment}")),
                "phase": str(meta.get("phase") or infer_tactical_phase(segment) or "general"),
                "agents": _detect_agents(segment),
                "speaker": speaker,
                "source_url": source_url,
                "text": segment,
            }
        )
        if start + target_words >= len(words):
            break
    return chunks


def fetch_youtube_vtt(url: str, out_dir: Path) -> Path:
    cmd = [
        "yt-dlp",
        "--skip-download",
        "--write-auto-subs",
        "--write-subs",
        "--sub-lang",
        "en",
        "--sub-format",
        "vtt",
        "-o",
        str(out_dir / "%(title)s.%(ext)s"),
        url,
    ]
    subprocess.run(cmd, check=True)
    vtts = sorted(out_dir.glob("*.vtt"))
    if not vtts:
        raise FileNotFoundError(f"No English .vtt subtitle file downloaded for {url}")
    return vtts[0]


def append_cards(kb_path: Path, cards: List[Dict[str, Any]]) -> int:
    kb_path.parent.mkdir(parents=True, exist_ok=True)
    existing_ids = set()
    if kb_path.exists():
        for line in kb_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                try:
                    existing_ids.add(json.loads(line).get("id"))
                except ValueError:
                    pass
    added = 0
    with kb_path.open("a", encoding="utf-8") as fh:
        for card in cards:
            if card["id"] in existing_ids:
                continue
            fh.write(json.dumps(card, ensure_ascii=False) + "\n")
            existing_ids.add(card["id"])
            added += 1
    return added


def main() -> None:
    ap = argparse.ArgumentParser(description="Ingest VCT caster/analyst transcripts into tactical RAG KB.")
    ap.add_argument("--url", help="YouTube URL to fetch English captions via yt-dlp")
    ap.add_argument("--vtt", help="Local .vtt subtitle file path")
    ap.add_argument("--title", default="VCT Analyst Breakdown")
    ap.add_argument("--speaker", default="VCT Analyst")
    ap.add_argument("--map", default="")
    ap.add_argument("--phase", default="")
    ap.add_argument("--kb", default="data/vct_analyst_kb.jsonl")
    ap.add_argument("--target-words", type=int, default=180)
    args = ap.parse_args()

    if not args.url and not args.vtt:
        ap.error("Provide --url or --vtt")

    if args.vtt:
        vtt_path = Path(args.vtt)
        raw_vtt = vtt_path.read_text(encoding="utf-8")
        source_url = args.url or str(vtt_path)
    else:
        with tempfile.TemporaryDirectory() as tmp:
            vtt_path = fetch_youtube_vtt(args.url, Path(tmp))
            raw_vtt = vtt_path.read_text(encoding="utf-8")
            source_url = args.url

    cleaned = clean_vtt_text(raw_vtt)
    meta: Dict[str, Any] = {
        "title": args.title,
        "speaker": args.speaker,
        "source_url": source_url,
    }
    if args.map:
        meta["map"] = args.map.lower()
    if args.phase:
        meta["phase"] = args.phase.lower()

    cards = chunk_transcript(cleaned, meta, target_words=args.target_words)
    added = append_cards(Path(args.kb), cards)
    print(f"Cleaned {len(cleaned.split())} words into {len(cards)} chunks; appended {added} new cards to {args.kb}.")


if __name__ == "__main__":
    main()
