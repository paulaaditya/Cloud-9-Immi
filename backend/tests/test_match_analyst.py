from fastapi.testclient import TestClient

from src.ai import match_analyst
from src.main import app
import asyncio

from src.data.vlr_client import VLRClient
from src.data.vlr_parser import normalize_vlr_series

client = TestClient(app)


def _parsed(match_id: str = "475898"):
    """Sentinels vs Cloud9, VCT 2025 Americas Stage 1 (real vlr.gg pages from tests/fixtures)."""
    c = VLRClient()
    details = asyncio.run(c.get_match_details(match_id))
    logs = asyncio.run(c.get_match_logs(match_id, "1"))
    return normalize_vlr_series(logs, details), details


def _stats(details):
    return {s.player: s for s in details.data.maps[0].stats}


def test_context_contains_scoreboard_and_round_events():
    parsed, details = _parsed()
    ctx = match_analyst.build_match_context(parsed, 0, _stats(details), round_number=3)
    assert "Cloud9" in ctx and "Sentinels" in ctx
    assert "OXY" in ctx
    assert "Round 3" in ctx


def test_context_without_round_lists_every_round_compactly():
    parsed, details = _parsed()
    ctx = match_analyst.build_match_context(parsed, 0, _stats(details))
    assert ctx.count("R1 ") >= 1
    assert len(ctx) < 6000


def test_analyze_uses_injected_generator_and_returns_text():
    seen = {}

    def fake(prompt: str, system: str) -> str:
        seen["prompt"], seen["system"] = prompt, system
        return "  Hold crossfires on A.  "

    out = match_analyst.analyze("What went wrong?", "CTX-LINE", generate=fake)
    assert out["available"] is True
    assert out["text"] == "Hold crossfires on A."
    assert "CTX-LINE" in seen["prompt"] and "What went wrong?" in seen["prompt"]
    assert "no emojis" in seen["system"].lower()


def test_analyze_reports_unavailable_when_model_fails():
    def boom(prompt: str, system: str) -> str:
        raise RuntimeError("no gpu")

    out = match_analyst.analyze("q", "ctx", generate=boom)
    assert out["available"] is False
    assert "RuntimeError" in out["reason"]


def test_analyze_unavailable_when_no_model_configured(monkeypatch):
    from src.config import get_settings

    s = get_settings()
    monkeypatch.setattr(match_analyst, "model_configured", lambda: False)

    monkeypatch.setattr(s, "LOCAL_MODEL_BACKEND", "transformers")
    out = match_analyst.analyze("q", "ctx")
    assert out["available"] is False
    assert "LOCAL_MODEL_PATH" in out["reason"]

    monkeypatch.setattr(s, "LOCAL_MODEL_BACKEND", "ollama")
    out_ollama = match_analyst.analyze("q", "ctx")
    assert out_ollama["available"] is False
    assert "LOCAL_OLLAMA_MODEL" in out_ollama["reason"]


def test_chat_endpoint_uses_local_model(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "airllm_generate", lambda p, s: "Local answer.")
    resp = client.post(
        "/api/v1/chat",
        json={"message": "Summarize", "series_id": "2819676", "game_index": 0},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is True and body["reply"] == "Local answer."


def test_chat_endpoint_surfaces_model_unavailable(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: False)
    resp = client.post("/api/v1/chat", json={"message": "hi", "series_id": "2819676"})
    assert resp.status_code == 200
    assert resp.json()["available"] is False
    assert resp.json()["reply"]


def test_round_analysis_endpoint(monkeypatch):
    captured = {}

    def fake(prompt: str, system: str) -> str:
        captured["prompt"] = prompt
        return "Round debrief."

    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "airllm_generate", fake)
    resp = client.post(
        "/api/v1/analysis/round",
        json={"series_id": "2819676", "game_index": 0, "round_number": 4},
    )
    assert resp.status_code == 200
    assert resp.json()["text"] == "Round debrief."
    assert "Round 4" in captured["prompt"]


def test_round_analysis_unknown_round_is_404(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    resp = client.post(
        "/api/v1/analysis/round",
        json={"series_id": "2819676", "game_index": 0, "round_number": 999},
    )
    assert resp.status_code == 404


def test_analyze_falls_back_to_module_airllm_generate_symbol(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    called = {}

    def fake(prompt: str, system: str) -> str:
        called["prompt"] = prompt
        called["system"] = system
        return "Direct 4-bit answer."

    monkeypatch.setattr(match_analyst, "airllm_generate", fake)
    out = match_analyst.analyze("Who had first blood?", "Round 1: Cloud9 won.")
    assert out["available"] is True
    assert out["text"] == "Direct 4-bit answer."
    assert "Who had first blood?" in called["prompt"]


def test_analyze_stream_emits_tokens_and_done(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "active_model_name", lambda: "qwen3.5:9b")

    def fake_stream(prompt: str, system: str):
        yield "First "
        yield "blood on A."

    events = list(match_analyst.analyze_stream("Who opened?", "R1 ctx", generate_stream=fake_stream))
    assert events == [
        {"type": "token", "text": "First "},
        {"type": "token", "text": "blood on A."},
        {"type": "done", "available": True, "model": "qwen3.5:9b", "text": "First blood on A."},
    ]


def test_analyze_stream_reports_errors(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "active_model_name", lambda: "qwen3.5:9b")

    def boom(prompt: str, system: str):
        yield "partial"
        raise ConnectionError("ollama down")

    events = list(match_analyst.analyze_stream("q", "ctx", generate_stream=boom))
    assert events[0] == {"type": "token", "text": "partial"}
    assert events[1]["type"] == "error"
    assert events[1]["available"] is False
    assert "ConnectionError" in events[1]["reason"]


def test_chat_stream_endpoint_emits_sse(monkeypatch):
    import json

    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "active_model_name", lambda: "qwen3.5:9b")
    monkeypatch.setattr(match_analyst, "local_generate_stream", lambda p, s: iter(["Hold ", "crossfire."]))

    resp = client.post(
        "/api/v1/chat/stream",
        json={"message": "Summarize", "series_id": "2819676", "game_index": 0},
    )
    assert resp.status_code == 200
    assert "text/event-stream" in resp.headers["content-type"]
    payloads = [
        json.loads(line[len("data: "):])
        for line in resp.text.splitlines()
        if line.startswith("data: ")
    ]
    assert payloads == [
        {"type": "token", "text": "Hold "},
        {"type": "token", "text": "crossfire."},
        {"type": "done", "available": True, "model": "qwen3.5:9b", "text": "Hold crossfire."},
    ]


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


def test_compute_round_signals_includes_post_plant_duration():
    replay_round = {
        "players": [],
        "kills": [],
        "plant": {"t": 42.0, "site": "C"},
        "defuse": {"t": 74.0, "loc": "C"},
    }
    signals = match_analyst.compute_round_signals(replay_round)
    assert "Post-plant duration: 32 seconds (0:42 -> 1:14)." in signals
    assert "never print xml tag names" in match_analyst.SYSTEM.lower()


def test_match_context_cache_reuses_built_context(monkeypatch):
    from src.api import routes

    routes._MATCH_CTX_CACHE.clear()
    calls = {"count": 0}
    orig = routes.match_analyst.build_match_context

    def counting_build(*args, **kwargs):
        calls["count"] += 1
        return orig(*args, **kwargs)

    monkeypatch.setattr(routes.match_analyst, "build_match_context", counting_build)
    first = asyncio.run(routes._match_context("2819676", 0))
    second = asyncio.run(routes._match_context("2819676", 0))
    assert first == second
    assert calls["count"] == 1


def test_round_analysis_stream_endpoint_emits_sse(monkeypatch):
    import json

    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "active_model_name", lambda: "qwen3.5:9b")
    monkeypatch.setattr(match_analyst, "local_generate_stream", lambda p, s: iter(["Round 4 ", "debrief."]))

    resp = client.post(
        "/api/v1/analysis/round/stream",
        json={"series_id": "2819676", "game_index": 0, "round_number": 4},
    )
    assert resp.status_code == 200
    assert "text/event-stream" in resp.headers["content-type"]
    payloads = [
        json.loads(line[len("data: "):])
        for line in resp.text.splitlines()
        if line.startswith("data: ")
    ]
    assert payloads == [
        {"type": "token", "text": "Round 4 "},
        {"type": "token", "text": "debrief."},
        {"type": "done", "available": True, "model": "qwen3.5:9b", "text": "Round 4 debrief."},
    ]


def test_chat_endpoint_forwards_history_to_model(monkeypatch):
    from src.ai import local_llm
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
            "series_id": "2819676",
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
