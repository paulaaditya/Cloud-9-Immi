# Wingman AI Streaming, Prompt & Context Upgrade, and VCT Analyst RAG Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver end-to-end token streaming in the Wingman AI sidebar, multi-turn conversation + pre-computed tactical context + structured analyst prompting in `match_analyst.py`, a zero-VRAM VCT caster/analyst transcript RAG + `yt-dlp` ingestion pipeline, and an offline Wingman evaluation harness.

**Architecture:** The backend extends `local_llm.py` and `match_analyst.py` to accept bounded multi-turn chat history (`max 4 turns`), enriches `build_match_context()` with pre-computed opening-duel trade windows (<= 3.0s) and post-plant player counts, caches compiled match contexts per `(series_id, game_index, round_number, replay_t, vod_t, pin)`, and injects up to 2 concise `<coaching_reference>` cards from a CPU-only BM25 tactical knowledge base (`tactical_rag.py`) built from cleaned VCT analyst YouTube `.vtt` transcripts (`ingest_vct_transcripts.py`). On the frontend, `api.ts` and `AiSidebar.tsx` consume `POST /api/v1/chat/stream` SSE events with graceful fallback to `POST /api/v1/chat` and forward recent chat turns.

**Tech Stack:** FastAPI + Pydantic v2 + httpx (Python 3.11), Next.js 15 + React 19 + TypeScript strict + Zustand, Ollama (`qwen3.5:9b`) / transformers, `yt-dlp`, pytest, Jest + React Testing Library.

**Spec:** User request in conversation `63f634a4-ccb3-4b34-99e7-3411d66fe1f8` ("explore ways we can make wingman ai even faster and have better responses", "building a rag system with vct caster or analyst transcripts", "start the backend swap", "continue").

## Global Constraints

- **No emojis** anywhere in code, comments, UI copy, docs, tests, or commit messages.
- **No unsolicited server starts:** Do NOT start/restart backend (`8000`), frontend (`3000`), or Ollama daemon processes unless explicitly asked by the user.
- **Strict TDD & Types:** Write failing tests before implementation, use Pydantic v2 explicit types in Python and strict TypeScript interfaces (no untyped `any`) in frontend code.
- **Fact vs. Style Separation:** Retrieved VCT analyst principles MUST be wrapped in `<coaching_reference>` and kept strictly separate from `<match_data>` so retrieved examples never pollute match statistics.
- **Repository Scope:** Run all git commands strictly inside `c9-oracle`.

---

### Task 1: Multi-Turn History, Pre-Computed Tactical Signals & Upgraded Analyst Prompt

**Files:**
- Modify: `c9-oracle/backend/src/ai/local_llm.py`
- Modify: `c9-oracle/backend/src/ai/match_analyst.py`
- Modify: `c9-oracle/backend/src/api/routes.py`
- Test: `c9-oracle/backend/tests/test_local_llm.py`
- Test: `c9-oracle/backend/tests/test_match_analyst.py`

**Interfaces:**
- Consumes: `ChatTurn(role: Literal["user", "assistant"], text: str)` on `ChatRequest`.
- Produces:
  - `local_llm.local_generate(prompt: str, system: str, history: Optional[List[Dict[str, str]]] = None) -> str` (keeps 2-arg call signature backward compatible!)
  - `local_llm.local_generate_stream(prompt: str, system: str, history: Optional[List[Dict[str, str]]] = None) -> Iterator[str]`
  - `match_analyst.analyze(question: str, context: str, generate: Optional[Generate] = None, history: Optional[List[Dict[str, str]]] = None) -> Dict[str, Any]`
  - `match_analyst.analyze_stream(question: str, context: str, generate_stream: Optional[GenerateStream] = None, history: Optional[List[Dict[str, str]]] = None) -> Iterator[Dict[str, Any]]`
  - `match_analyst.compute_round_signals(replay_round: Optional[Dict[str, Any]]) -> List[str]`

- [ ] **Step 1: Write failing tests in `backend/tests/test_local_llm.py` and `backend/tests/test_match_analyst.py`**

Add to `c9-oracle/backend/tests/test_local_llm.py`:

```python
def test_ollama_payload_includes_bounded_history(monkeypatch):
    import httpx

    s = get_settings()
    monkeypatch.setattr(s, "LOCAL_MODEL_BACKEND", "ollama")
    monkeypatch.setattr(s, "LOCAL_OLLAMA_MODEL", "qwen3.5:9b")

    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(200, json={"message": {"content": "Follow-up answer."}})

    history = [
        {"role": "user", "content": f"q{i}"} if i % 2 == 0 else {"role": "assistant", "content": f"a{i}"}
        for i in range(10)
    ]
    out = local_llm.ollama_generate(
        "Latest question",
        "System",
        transport=httpx.MockTransport(handler),
        history=history,
    )
    assert out == "Follow-up answer."
    msgs = seen["body"]["messages"]
    assert msgs[0] == {"role": "system", "content": "System"}
    assert msgs[-1] == {"role": "user", "content": "Latest question"}
    # Capped at last 8 messages (4 turns) + system + current user = 10
    assert len(msgs) == 10
```

Add to `c9-oracle/backend/tests/test_match_analyst.py`:

```python
def test_compute_round_signals_detects_untraded_opener_and_post_plant_advantage():
    replay_round = {
        "players": [
            {"id": "1", "name": "OXY", "side": "attack"},
            {"id": "2", "name": "Xeppaa", "side": "attack"},
            {"id": "3", "name": "zekken", "side": "defense"},
            {"id": "4", "name": "TenZ", "side": "defense"},
        ],
        "kills": [
            {"t": 18.0, "kid": "3", "vid": "1", "first": True, "killer_loc": "A Main", "victim_loc": "A Lobby"},
            {"t": 24.5, "kid": "2", "vid": "3", "killer_loc": "A Lobby", "victim_loc": "A Main"},
        ],
        "plant": {"t": 35.0, "site": "A"},
    }
    signals = match_analyst.compute_round_signals(replay_round)
    joined = " ".join(signals)
    assert "Opening duel: zekken killed OXY at 0:18 (untraded within 3.0s; 6.5s to next kill)" in joined
    assert "Post-plant at 0:35: 1 attack vs 1 defense alive" in joined


def test_chat_endpoint_forwards_history_to_model(monkeypatch):
    import json
    import httpx
    from src.config import get_settings

    s = get_settings()
    monkeypatch.setattr(s, "LOCAL_MODEL_BACKEND", "ollama")
    monkeypatch.setattr(s, "LOCAL_OLLAMA_MODEL", "qwen3.5:9b")

    seen = {}

    def fake_ollama(prompt: str, system: str, history=None):
        seen["history"] = history
        return "Follow-up reply."

    monkeypatch.setattr(local_llm, "ollama_generate", fake_ollama)
    resp = client.post(
        "/api/v1/chat",
        json={
            "message": "Who should have traded him?",
            "series_id": "475898",
            "game_index": 0,
            "history": [
                {"role": "user", "text": "Why did we lose R4?"},
                {"role": "assistant", "text": "OXY died untraded on A."},
            ],
        },
    )
    assert resp.status_code == 200
    assert resp.json()["reply"] == "Follow-up reply."
    assert seen["history"] == [
        {"role": "user", "content": "Why did we lose R4?"},
        {"role": "assistant", "content": "OXY died untraded on A."},
    ]
```

- [ ] **Step 2: Run tests to verify failure**

Run:
```powershell
Push-Location "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
.\.venv\Scripts\python.exe -m pytest tests/test_local_llm.py::test_ollama_payload_includes_bounded_history tests/test_match_analyst.py::test_compute_round_signals_detects_untraded_opener_and_post_plant_advantage tests/test_match_analyst.py::test_chat_endpoint_forwards_history_to_model -v
Pop-Location
```
Expected: FAIL (`AttributeError` / unexpected keyword argument `history`).

- [ ] **Step 3: Implement minimal changes in `local_llm.py`, `match_analyst.py`, and `routes.py`**

1. In `local_llm.py`:
   - Add `_build_messages(prompt: str, system: str, history: Optional[List[Dict[str, str]]] = None, max_history_messages: int = 8) -> List[Dict[str, str]]` normalizing `{"role": ..., "content": ...}` for `"user"`/`"assistant"` roles and keeping only the last `max_history_messages`.
   - Pass `history` optionally through `_ollama_payload`, `ollama_generate`, `ollama_generate_stream`, `_transformers_generate`, `local_generate`, and `local_generate_stream` (default `None` so 2-arg call sites and monkeypatches keep working).
2. In `match_analyst.py`:
   - Upgrade `SYSTEM` to enforce structured coaching format (`Call`, `Evidence`, `Fix`) under 120 words, strictly grounded in `<match_data>`, never inventing stats, no emojis.
   - Add `compute_round_signals(replay_round)` computing opening duel + trade timing (`<= 3.0s` trade window) and post-plant alive counts at plant timestamp `t`.
   - Call `compute_round_signals(replay_round)` inside `_replay_round_summary()` and wrap match data in `<match_data>...</match_data>` inside the prompt.
   - Support optional `history` in `analyze()` and `analyze_stream()` (using `inspect.signature` or passing `history` only when non-empty / supported by injected fake functions so 2-arg test lambdas never break!).
3. In `routes.py`:
   - Add `ChatTurn(BaseModel)` (`role: Literal["user", "assistant"]`, `text: str`) and `history: List[ChatTurn] = []` to `ChatRequest`.
   - Forward normalized `history` into `match_analyst.analyze()` and `match_analyst.analyze_stream()` in `/chat` and `/chat/stream`.

- [ ] **Step 4: Run tests to verify they pass**

Run:
```powershell
Push-Location "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
.\.venv\Scripts\python.exe -m pytest tests/test_local_llm.py tests/test_match_analyst.py tests/test_ai_callout_context.py -q
Pop-Location
```
Expected: PASS.

---

### Task 2: VCT Analyst Transcript RAG & `yt-dlp` Ingestion Pipeline

**Files:**
- Create: `c9-oracle/backend/src/ai/tactical_rag.py`
- Create: `c9-oracle/backend/data/vct_analyst_kb.jsonl`
- Create: `c9-oracle/backend/tools/ingest_vct_transcripts.py`
- Modify: `c9-oracle/backend/src/config.py`
- Modify: `c9-oracle/backend/src/ai/match_analyst.py`
- Modify: `c9-oracle/backend/src/api/routes.py`
- Create: `c9-oracle/backend/tests/test_tactical_rag.py`

**Interfaces:**
- Consumes: `c9-oracle/backend/data/vct_analyst_kb.jsonl` (JSONL rows with `id`, `title`, `map`, `phase`, `agents`, `speaker`, `source_url`, `text`).
- Produces:
  - `TacticalKnowledgeBase(kb_path: Path)` with `.retrieve(query: str, map_name: Optional[str] = None, phase: Optional[str] = None, top_k: int = 2) -> List[TacticalCard]` using pure-Python BM25 + metadata boost (zero GPU/VRAM, zero heavy ML deps).
  - `format_coaching_references(cards: List[TacticalCard]) -> str` returning `<coaching_reference>...</coaching_reference>` block.
  - `clean_vtt_text(vtt_content: str) -> str` and `chunk_transcript(text: str, meta: Dict[str, Any], target_words: int = 180) -> List[Dict[str, Any]]` in `ingest_vct_transcripts.py`.

- [ ] **Step 1: Write failing tests in `backend/tests/test_tactical_rag.py`**

```python
import json
from pathlib import Path

from src.ai.tactical_rag import TacticalKnowledgeBase, format_coaching_references, infer_tactical_phase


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
    assert "Ascent A Main Reclear" in block
    assert "</coaching_reference>" in block


def test_infer_tactical_phase_extracts_valorant_phases():
    assert infer_tactical_phase("How should we play the post-plant spike hold?") == "post_plant"
    assert infer_tactical_phase("Why did we lose the eco thrifty round?") == "anti_eco"
    assert infer_tactical_phase("Retake timing on B site?") == "retake"


def test_vtt_cleaning_and_chunking():
    import importlib.util

    tool = Path(__file__).resolve().parents[1] / "tools" / "ingest_vct_transcripts.py"
    spec = importlib.util.spec_from_file_location("ingest_vct_transcripts", tool)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)

    sample_vtt = """WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000
Wait so on Ascent A main

00:00:03.000 --> 00:00:05.000
Wait so on Ascent A main
you have to break the Sova dart first.
"""
    cleaned = mod.clean_vtt_text(sample_vtt)
    assert "WEBVTT" not in cleaned
    assert cleaned.count("Wait so on Ascent A main") == 1
    assert "Sova dart first." in cleaned
```

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
Push-Location "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
.\.venv\Scripts\python.exe -m pytest tests/test_tactical_rag.py -v
Pop-Location
```
Expected: FAIL (`ModuleNotFoundError: No module named 'src.ai.tactical_rag'`).

- [ ] **Step 3: Implement `tactical_rag.py`, `ingest_vct_transcripts.py`, starter `vct_analyst_kb.jsonl`, and wire RAG into `config.py`, `match_analyst.py`, and `routes.py`**

1. `backend/src/ai/tactical_rag.py`: Pure-Python BM25 scorer (`k1=1.5, b=0.75`) with map/phase metadata boost, tokenizer removing punctuation, cached `get_knowledge_base()`, `infer_tactical_phase(question)`, and `format_coaching_references(cards)`.
2. `backend/data/vct_analyst_kb.jsonl`: Curated starter set of 15 high-signal VCT tactical breakdown principles across Ascent, Lotus, Haven, Split, Bind, Abyss, Pearl, Sunset, Icebox, Breeze, and Corrode (covering opening defaults, anti-eco spacing, post-plant positioning, retake coordination, and mid-round timeouts).
3. `backend/tools/ingest_vct_transcripts.py`: CLI tool using `yt-dlp --write-auto-subs --write-subs --sub-lang en --skip-download` to turn VCT analyst/coach YouTube URLs or local `.vtt` files into deduplicated, map/phase-tagged JSONL chunks appended to `backend/data/vct_analyst_kb.jsonl`.
4. `backend/src/config.py`: Add `ENABLE_TACTICAL_RAG: bool = True`, `TACTICAL_RAG_KB_PATH: str = "backend/data/vct_analyst_kb.jsonl"`, `TACTICAL_RAG_TOP_K: int = 2`.
5. `backend/src/ai/match_analyst.py` & `routes.py`: Retrieve up to `TACTICAL_RAG_TOP_K` cards for the question + `map_name` and inject `<coaching_reference>...</coaching_reference>` separately from `<match_data>...</match_data>` (only when `ENABLE_TACTICAL_RAG` is enabled and KB exists).

- [ ] **Step 4: Run tests to verify they pass**

Run:
```powershell
Push-Location "c:\Users\adity\OneDrive\Desktop\Desktop\College\c9 Hackathon\c9-oracle\backend"
.\.venv\Scripts\python.exe -m pytest tests/test_tactical_rag.py tests/test_match_analyst.py -q
Pop-Location
```
Expected: PASS.

---

### Task 3: Frontend SSE Streaming & Multi-Turn History in `api.ts` and `AiSidebar.tsx`

**Files:**
- Modify: `c9-oracle/frontend/src/lib/api.ts`
- Modify: `c9-oracle/frontend/src/store/coachStore.ts`
- Modify: `c9-oracle/frontend/src/components/AiSidebar.tsx`
- Modify: `c9-oracle/frontend/src/lib/api.test.ts`
- Modify: `c9-oracle/frontend/src/components/AiSidebar.test.tsx`

**Interfaces:**
- Consumes: `POST /api/v1/chat/stream` SSE events (`{"type": "token"|"done"|"error", ...}`) and fallback `POST /api/v1/chat`.
- Produces:
  - `streamChatMessage(message, seriesId, gameIndex, moment, options?: { history?: ChatMessage[]; onToken?: (chunk: string) => void; signal?: AbortSignal }) => Promise<string>` in `api.ts`.
  - `updateLastAssistantMessage: (text: string) => void` in `coachStore.ts`.

- [ ] **Step 1: Write failing tests in `frontend/src/lib/api.test.ts` and `frontend/src/components/AiSidebar.test.tsx`**

Add to `frontend/src/lib/api.test.ts`:
- Test `streamChatMessage` parses SSE `token` + `done` lines via `ReadableStream` and invokes `onToken` incrementally.
- Test `streamChatMessage` falls back cleanly when server returns standard JSON (`application/json`) instead of SSE (`text/event-stream`) so existing mocks keep working.

Add to `frontend/src/components/AiSidebar.test.tsx`:
- Update/add test verifying `AiSidebar` streams tokens incrementally into the assistant bubble and sends prior turns as `history` on follow-up questions.
- Preserve existing `global.fetch` JSON mock tests (verified via fallback path!).

- [ ] **Step 2: Run Jest tests to verify failure**

Run:
```powershell
Push-Location "c9-oracle\frontend"
npm test -- --watchAll=false src/lib/api.test.ts src/components/AiSidebar.test.tsx
Pop-Location
```
Expected: FAIL (`streamChatMessage is not exported`).

- [ ] **Step 3: Implement `streamChatMessage` in `api.ts`, `updateLastAssistantMessage` in `coachStore.ts`, and wire `AiSidebar.tsx`**

1. In `coachStore.ts`: add `updateLastAssistantMessage(text: string)` updating the final assistant message in place during streaming.
2. In `api.ts`: add `streamChatMessage(...)` targeting `POST /api/v1/chat/stream` with `history` payload; if `res.body?.getReader` is present and content-type includes `text/event-stream`, read SSE lines and invoke `onToken`; if content-type is JSON (e.g. non-streaming server or Jest mock), parse `{ reply }` directly; if `/chat/stream` returns `404`/`405`, fall back to `sendChatMessage(...)`.
3. In `AiSidebar.tsx`: capture recent `messages.slice(-8)` as `history`, append an empty assistant placeholder when streaming begins, update it live as tokens arrive, and render the typing indicator only while waiting for the first token (`isSending && !hasStreamedFirstToken`).

- [ ] **Step 4: Run Jest tests & TypeScript typecheck to verify**

Run:
```powershell
Push-Location "c9-oracle\frontend"
npm test -- --watchAll=false src/lib/api.test.ts src/components/AiSidebar.test.tsx
npx tsc --noEmit
Pop-Location
```
Expected: PASS and 0 TypeScript errors.

---

### Task 4: Offline Wingman Evaluation Harness

**Files:**
- Create: `c9-oracle/backend/tools/eval_wingman.py`
- Create: `c9-oracle/backend/tests/test_eval_wingman.py`

**Interfaces:**
- Produces: `evaluate_cases(cases, analyzer) -> Dict[str, Any]` computing `total`, `available_rate`, `avg_ttft_ms`, `avg_total_ms`, `numeric_faithfulness_rate`, and `format_pass_rate` (plus CLI entrypoint supporting `--backend ollama|transformers|mock`).

- [ ] **Step 1: Write failing test in `backend/tests/test_eval_wingman.py`**

```python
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
        {"id": "c1", "question": "Summarize", "context": "Round 4: Cloud9 won. OXY ACS 245.", "expected_keywords": ["OXY", "Round 4"]},
    ]
    report = mod.evaluate_cases(
        cases,
        analyzer=lambda q, ctx: iter([
            {"type": "token", "text": "OXY led Round 4 with 245 ACS."},
            {"type": "done", "available": True, "model": "mock", "text": "OXY led Round 4 with 245 ACS."},
        ]),
    )
    assert report["total"] == 1
    assert report["available_rate"] == 1.0
    assert report["numeric_faithfulness_rate"] == 1.0
    assert report["keyword_hit_rate"] == 1.0
```

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
Push-Location "c9-oracle\backend"
.\.venv\Scripts\python.exe -m pytest tests/test_eval_wingman.py -v
Pop-Location
```
Expected: FAIL (`FileNotFoundError`).

- [ ] **Step 3: Implement `backend/tools/eval_wingman.py`**

Implement `numeric_faithfulness(answer, context)`, `DEFAULT_CASES` (spanning factual lookup, round debrief, opening-duel trade question, unanswerable missing-data check, and follow-up), `evaluate_cases(...)`, and `main()` CLI (`--backend`, `--model`, `--json`).

- [ ] **Step 4: Run test & full test suites**

Run:
```powershell
Push-Location "c9-oracle\backend"
.\.venv\Scripts\python.exe -m pytest -q
Pop-Location
Push-Location "c9-oracle\frontend"
npm test -- --watchAll=false --silent
npx tsc --noEmit
Pop-Location
```
Expected: All backend and frontend tests pass with 0 TypeScript errors.
