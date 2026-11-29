"""Local-model wording layer for the timeout advisor (replaces the Gemini call)."""

import json
import sys
import types

import pytest
import torch

from src.ai import local_llm
from src.config import get_settings

ADVICE = {
    "map": "lotus",
    "opp_side": "attacker",
    "situation_text": "Lost last 2",
    "facts": ["41 attacking rounds after losing two or more in a row: attack won 41.5%, planted in 78.0%."],
    "adjustments": [
        {"kind": "site", "rounds": 15, "confidence": "low", "text": "Expect Site 3: 36.6% of their plants."}
    ],
}


def _settings(monkeypatch, path):
    s = get_settings()
    monkeypatch.setattr(s, "LOCAL_MODEL_PATH", path)
    return s


def test_off_without_a_model_path(monkeypatch):
    _settings(monkeypatch, None)
    out = local_llm.local_call(ADVICE, generate=lambda prompt, system: "{}")
    assert out["available"] is False
    assert "LOCAL_MODEL_PATH" in out["reason"]


def test_no_adjustments_means_nothing_to_word(monkeypatch):
    _settings(monkeypatch, "models/x")
    out = local_llm.local_call({**ADVICE, "adjustments": []}, generate=lambda p, s: "{}")
    assert out == {"available": False, "reason": "no adjustments to word"}


def test_returns_checked_text_and_sends_only_the_facts(monkeypatch):
    _settings(monkeypatch, "models/x")
    seen = {}

    def gen(prompt, system):
        seen["prompt"], seen["system"] = prompt, system
        return json.dumps({"call": "Expect Site 3, 36.6% of plants. It is a lead, 15 rounds.", "priorities": ["Hold Site 3"]})

    out = local_llm.local_call(ADVICE, generate=gen)
    assert out["available"] is True
    assert out["model"] == "models/x"
    assert out["priorities"] == ["Hold Site 3"]
    assert "36.6%" in seen["prompt"] and "lotus" in seen["prompt"]
    assert "ONLY the facts" in seen["system"]


def test_json_wrapped_in_prose_or_fences_is_still_read(monkeypatch):
    _settings(monkeypatch, "models/x")
    raw = 'Sure!\n```json\n{"call": "Expect Site 3, 36.6% of plants.", "priorities": []}\n```'
    out = local_llm.local_call(ADVICE, generate=lambda p, s: raw)
    assert out["available"] is True


def test_invented_numbers_and_failures_never_raise(monkeypatch):
    _settings(monkeypatch, "models/x")
    bad = local_llm.local_call(ADVICE, generate=lambda p, s: json.dumps({"call": "They win 80% there.", "priorities": []}))
    assert bad["available"] is False and "numbers not in the data" in bad["reason"]

    junk = local_llm.local_call(ADVICE, generate=lambda p, s: "not json at all")
    assert junk["available"] is False

    def boom(p, s):
        raise RuntimeError("cuda out of memory")

    err = local_llm.local_call(ADVICE, generate=boom)
    assert err["available"] is False and "RuntimeError" in err["reason"]


def test_relative_model_path_resolves_against_the_project_root(tmp_path, monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "PROJECT_ROOT", tmp_path)
    (tmp_path / "models" / "m").mkdir(parents=True)
    assert local_llm.resolve_model_path("models/m") == str((tmp_path / "models" / "m").resolve())
    assert local_llm.resolve_model_path("Qwen/Qwen2.5-7B-Instruct") == "Qwen/Qwen2.5-7B-Instruct"


def test_extract_json_finds_the_object():
    assert local_llm.extract_json('x {"a": 1} y') == {"a": 1}
    assert local_llm.extract_json("nothing") is None


def _reset_cache(monkeypatch):
    monkeypatch.setattr(local_llm, "_model", None)
    monkeypatch.setattr(local_llm, "_tokenizer", None)


def _install_fake_transformers(monkeypatch, calls):
    class FakeBnBConfig:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            calls["bnb_kwargs"] = kwargs

    class FakeTokenizer:
        pad_token_id = 151643
        eos_token_id = 151645
        eos_token = "<|im_end|>"
        pad_token = "<|endoftext|>"

        def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=True):
            calls["chat_messages"] = messages
            calls["tokenize"] = tokenize
            calls["add_generation_prompt"] = add_generation_prompt
            return "<prompt>"

        def __call__(self, texts, return_tensors="pt", truncation=True, max_length=2048):
            calls["tok_texts"] = texts
            calls["tok_kwargs"] = {
                "return_tensors": return_tensors,
                "truncation": truncation,
                "max_length": max_length,
            }
            return {
                "input_ids": torch.tensor([[10, 11, 12]], dtype=torch.long),
                "attention_mask": torch.tensor([[1, 1, 1]], dtype=torch.long),
            }

        def decode(self, token_ids, skip_special_tokens=True):
            calls["decoded_ids"] = token_ids.tolist()
            calls["skip_special_tokens"] = skip_special_tokens
            return "Hold Site 3."

    class FakeModel:
        def __init__(self):
            self.device = torch.device("cpu")
            self.eval_called = False

        def eval(self):
            self.eval_called = True
            return self

        def generate(self, **kwargs):
            calls["grad_enabled_during_generate"] = torch.is_grad_enabled()
            calls["generate_kwargs"] = kwargs
            return types.SimpleNamespace(
                sequences=torch.tensor([[10, 11, 12, 99, 100]], dtype=torch.long)
            )

    fake_tok = FakeTokenizer()
    fake_model = FakeModel()
    calls["tok_loads"] = 0
    calls["model_loads"] = 0

    class FakeAutoTokenizer:
        @staticmethod
        def from_pretrained(path, **kwargs):
            calls["tok_loads"] += 1
            calls["tok_path"] = path
            return fake_tok

    class FakeAutoModelForCausalLM:
        @staticmethod
        def from_pretrained(path, **kwargs):
            calls["model_loads"] += 1
            calls["model_path"] = path
            calls["model_kwargs"] = kwargs
            return fake_model

    fake_mod = types.ModuleType("transformers")
    fake_mod.AutoTokenizer = FakeAutoTokenizer
    fake_mod.AutoModelForCausalLM = FakeAutoModelForCausalLM
    fake_mod.BitsAndBytesConfig = FakeBnBConfig
    monkeypatch.setitem(sys.modules, "transformers", fake_mod)
    return fake_model, fake_tok


def test_load_model_4bit_configures_nf4_and_caches(monkeypatch):
    _reset_cache(monkeypatch)
    s = _settings(monkeypatch, "Qwen/Qwen2.5-7B-Instruct")
    monkeypatch.setattr(s, "LOCAL_MODEL_COMPRESSION", "4bit")
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(torch.cuda, "is_bf16_supported", lambda: True)

    calls = {}
    fake_model, fake_tok = _install_fake_transformers(monkeypatch, calls)

    m1, t1 = local_llm._load_model()
    m2, t2 = local_llm._load_model()

    assert (m1, t1) == (fake_model, fake_tok)
    assert (m2, t2) == (fake_model, fake_tok)
    assert calls["model_loads"] == 1
    assert calls["tok_loads"] == 1
    assert fake_model.eval_called is True
    assert calls["bnb_kwargs"] == {
        "load_in_4bit": True,
        "bnb_4bit_quant_type": "nf4",
        "bnb_4bit_use_double_quant": True,
        "bnb_4bit_compute_dtype": torch.bfloat16,
    }
    assert calls["model_kwargs"]["device_map"] == {"": 0}
    assert calls["model_kwargs"]["dtype"] == torch.bfloat16
    assert calls["model_kwargs"]["low_cpu_mem_usage"] is True
    assert "quantization_config" in calls["model_kwargs"]


def test_load_model_8bit_and_uncompressed_modes(monkeypatch):
    _reset_cache(monkeypatch)
    s = _settings(monkeypatch, "Qwen/Qwen2.5-7B-Instruct")
    monkeypatch.setattr(s, "LOCAL_MODEL_COMPRESSION", "8bit")
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(torch.cuda, "is_bf16_supported", lambda: False)

    calls = {}
    _install_fake_transformers(monkeypatch, calls)
    local_llm._load_model()
    assert calls["bnb_kwargs"] == {
        "load_in_8bit": True,
        "llm_int8_enable_fp32_cpu_offload": True,
    }
    assert calls["model_kwargs"]["device_map"] == "auto"
    assert calls["model_kwargs"]["dtype"] == torch.float16

    _reset_cache(monkeypatch)
    monkeypatch.setattr(s, "LOCAL_MODEL_COMPRESSION", None)
    calls.clear()
    _install_fake_transformers(monkeypatch, calls)
    local_llm._load_model()
    assert "quantization_config" not in calls["model_kwargs"]
    assert calls["model_kwargs"]["device_map"] == {"": 0}


def test_load_model_cpu_fallback_when_no_cuda(monkeypatch):
    _reset_cache(monkeypatch)
    s = _settings(monkeypatch, "Qwen/Qwen2.5-7B-Instruct")
    monkeypatch.setattr(s, "LOCAL_MODEL_COMPRESSION", None)
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)

    calls = {}
    _install_fake_transformers(monkeypatch, calls)
    local_llm._load_model()
    assert calls["model_kwargs"]["device_map"] == {"": "cpu"}
    assert calls["model_kwargs"]["dtype"] == torch.float32


def test_invalid_compression_raises_and_leaves_cache_empty(monkeypatch):
    _reset_cache(monkeypatch)
    s = _settings(monkeypatch, "Qwen/Qwen2.5-7B-Instruct")
    monkeypatch.setattr(s, "LOCAL_MODEL_COMPRESSION", "2bit")
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(torch.cuda, "is_bf16_supported", lambda: True)

    calls = {}
    _install_fake_transformers(monkeypatch, calls)

    with pytest.raises(ValueError, match="LOCAL_MODEL_COMPRESSION"):
        local_llm._load_model()

    assert local_llm._model is None
    assert local_llm._tokenizer is None

    out = local_llm.local_call(ADVICE)
    assert out["available"] is False
    assert "ValueError" in out["reason"]


def test_local_generate_uses_inference_mode_and_decodes_new_tokens(monkeypatch):
    _reset_cache(monkeypatch)
    s = _settings(monkeypatch, "Qwen/Qwen2.5-7B-Instruct")
    monkeypatch.setattr(s, "LOCAL_MODEL_COMPRESSION", "4bit")
    monkeypatch.setattr(s, "LOCAL_MAX_NEW_TOKENS", 160)
    monkeypatch.setattr(torch.cuda, "is_available", lambda: True)
    monkeypatch.setattr(torch.cuda, "is_bf16_supported", lambda: True)

    calls = {}
    _install_fake_transformers(monkeypatch, calls)

    reply = local_llm.local_generate("Facts:\n- x", "System prompt")

    assert reply == "Hold Site 3."
    assert calls["grad_enabled_during_generate"] is False
    assert calls["decoded_ids"] == [99, 100]
    assert calls["skip_special_tokens"] is True
    assert calls["chat_messages"] == [
        {"role": "system", "content": "System prompt"},
        {"role": "user", "content": "Facts:\n- x"},
    ]
    assert calls["generate_kwargs"]["max_new_tokens"] == 160
    assert calls["generate_kwargs"]["use_cache"] is True
    assert calls["generate_kwargs"]["pad_token_id"] == 151643
    assert "attention_mask" in calls["generate_kwargs"]
    assert local_llm.airllm_generate is local_llm.local_generate
