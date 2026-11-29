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
    monkeypatch.setattr(match_analyst, "model_configured", lambda: False)
    out = match_analyst.analyze("q", "ctx")
    assert out["available"] is False
    assert "LOCAL_MODEL_PATH" in out["reason"]


def test_chat_endpoint_uses_local_model(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    monkeypatch.setattr(match_analyst, "airllm_generate", lambda p, s: "Local answer.")
    resp = client.post(
        "/api/v1/chat",
        json={"message": "Summarize", "series_id": "475898", "game_index": 0},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is True and body["reply"] == "Local answer."


def test_chat_endpoint_surfaces_model_unavailable(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: False)
    resp = client.post("/api/v1/chat", json={"message": "hi", "series_id": "475898"})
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
        json={"series_id": "475898", "game_index": 0, "round_number": 4},
    )
    assert resp.status_code == 200
    assert resp.json()["text"] == "Round debrief."
    assert "Round 4" in captured["prompt"]


def test_round_analysis_unknown_round_is_404(monkeypatch):
    monkeypatch.setattr(match_analyst, "model_configured", lambda: True)
    resp = client.post(
        "/api/v1/analysis/round",
        json={"series_id": "475898", "game_index": 0, "round_number": 999},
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
