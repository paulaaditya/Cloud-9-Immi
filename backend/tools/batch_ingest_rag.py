"""Batch-ingest YouTube captions (no video downloads) into the tactical RAG KB.

Sources configured for this run:
- VCT Champions Shanghai 2026 VODs (all items in PLJsPKOgGMvnM)
- tdawgg (@tdawggwow/videos, latest 15)
- Sliggy (@Sliggytv/videos, latest 15)
- Thinking Man's VALORANT (@ThinkingMansValorant/videos, latest 15)
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from typing import Dict, List, Optional, Tuple

from tools.ingest_vct_transcripts import (
    _strip_non_ascii,
    append_cards,
    chunk_transcript,
    clean_vtt_text,
)

SOURCES: List[Dict[str, object]] = [
    {
        "name": "VCT Champions Shanghai 2026",
        "speaker": "VCT Broadcast",
        "url": "https://www.youtube.com/playlist?list=PLJsPKOgGMvnM",
        "limit": 0,  # 0 = all
    },
    {
        "name": "tdawgg",
        "speaker": "tdawgg",
        "url": "https://www.youtube.com/@tdawggwow/videos",
        "limit": 15,
    },
    {
        "name": "Sliggy",
        "speaker": "Sliggy",
        "url": "https://www.youtube.com/@Sliggytv/videos",
        "limit": 15,
    },
    {
        "name": "TMV",
        "speaker": "Thinking Man's VALORANT",
        "url": "https://www.youtube.com/@ThinkingMansValorant/videos",
        "limit": 15,
    },
]


def _yt_dlp_bin() -> str:
    candidate = Path(sys.executable).resolve().parent / ("yt-dlp.exe" if sys.platform == "win32" else "yt-dlp")
    return str(candidate) if candidate.exists() else "yt-dlp"


def _list_videos(url: str, limit: int) -> List[Tuple[str, str]]:
    cmd = [_yt_dlp_bin(), "--flat-playlist", "--no-warnings"]
    if limit > 0:
        cmd.extend(["--playlist-end", str(limit)])
    cmd.extend(["--print", "%(id)s\t%(title)s", url])
    proc = subprocess.run(cmd, capture_output=True, text=True, check=True, encoding="utf-8", errors="replace")
    items: List[Tuple[str, str]] = []
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line or "\t" not in line:
            continue
        vid, title = line.split("\t", 1)
        vid = vid.strip()
        if re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            items.append((vid, _strip_non_ascii(title) or f"Video {vid}"))
    return items


def _existing_source_urls(kb_path: Path) -> set[str]:
    urls: set[str] = set()
    if not kb_path.exists():
        return urls
    for line in kb_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            u = json.loads(line).get("source_url")
            if u:
                urls.add(str(u))
        except ValueError:
            pass
    return urls


def _fetch_and_chunk(
    vid: str,
    title: str,
    speaker: str,
    target_words: int,
) -> Tuple[str, str, List[Dict[str, object]], Optional[str]]:
    url = f"https://www.youtube.com/watch?v={vid}"
    with tempfile.TemporaryDirectory() as tmp:
        out_tpl = str(Path(tmp) / "%(id)s.%(ext)s")
        cmd = [
            _yt_dlp_bin(),
            "--no-warnings",
            "--skip-download",
            "--write-auto-subs",
            "--write-subs",
            "--sub-langs",
            "en-orig,en",
            "--sub-format",
            "vtt",
            "--sleep-requests",
            "0.75",
            "--retries",
            "3",
            "-o",
            out_tpl,
            url,
        ]
        try:
            subprocess.run(cmd, capture_output=True, text=True, timeout=90, check=False)
        except subprocess.TimeoutExpired:
            return vid, title, [], "timeout"

        vtts = sorted(Path(tmp).glob("*.vtt"))
        if not vtts:
            return vid, title, [], "no_en_captions"

        # Prefer plain manual English (.en.vtt) over auto-translated variants if multiple exist.
        chosen = next((p for p in vtts if p.name.endswith(".en.vtt")), vtts[0])
        raw_vtt = chosen.read_text(encoding="utf-8", errors="replace")
        cleaned = clean_vtt_text(raw_vtt)
        if len(cleaned.split()) < 30:
            return vid, title, [], "too_short"

        cards = chunk_transcript(
            cleaned,
            meta={"title": title, "speaker": speaker, "source_url": url},
            target_words=target_words,
        )
        return vid, title, cards, None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--kb", default="data/vct_analyst_kb.jsonl")
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--target-words", type=int, default=180)
    args = ap.parse_args()

    kb_path = Path(args.kb)
    existing = _existing_source_urls(kb_path)
    total_added = 0
    summary: List[str] = []

    for src in SOURCES:
        name = str(src["name"])
        speaker = str(src["speaker"])
        url = str(src["url"])
        limit = int(src["limit"])
        print(f"=== Listing {name} ===", flush=True)
        try:
            videos = _list_videos(url, limit)
        except Exception as exc:
            msg = f"{name}: LIST_FAILED ({type(exc).__name__}: {exc})"
            print(msg, flush=True)
            summary.append(msg)
            continue

        todo = [(vid, title) for vid, title in videos if f"https://www.youtube.com/watch?v={vid}" not in existing]
        skipped = len(videos) - len(todo)
        ok = 0
        failed = 0
        added_src = 0
        print(f"{name}: {len(videos)} found, {skipped} already in KB, {len(todo)} to fetch", flush=True)

        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            futs = [pool.submit(_fetch_and_chunk, vid, title, speaker, args.target_words) for vid, title in todo]
            for fut in as_completed(futs):
                vid, title, cards, err = fut.result()
                if err:
                    failed += 1
                    print(f"  [SKIP] {vid} ({err}) | {title[:60]}", flush=True)
                    continue
                n_added = append_cards(kb_path, cards)
                existing.add(f"https://www.youtube.com/watch?v={vid}")
                ok += 1
                added_src += n_added
                total_added += n_added
                print(f"  [OK]   {vid} (+{n_added} chunks) | {title[:60]}", flush=True)

        line = f"{name}: ok={ok}, skipped_existing={skipped}, no_caps_or_err={failed}, chunks_added={added_src}"
        print(line, flush=True)
        summary.append(line)

    kb_lines = sum(1 for ln in kb_path.read_text(encoding="utf-8").splitlines() if ln.strip()) if kb_path.exists() else 0
    print("=== SUMMARY ===", flush=True)
    for line in summary:
        print(line, flush=True)
    print(f"TOTAL new chunks added: {total_added} | Total KB cards: {kb_lines}", flush=True)


if __name__ == "__main__":
    main()
