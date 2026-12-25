"""Local-model layer for the timeout advisor and match analyst.

Supports two backends selected by `LOCAL_MODEL_BACKEND`:
- "ollama": calls a local Ollama server's `/api/chat` endpoint (fast GGUF/CUDA inference, KV-cache prefix reuse,
  and true token streaming).
- "transformers": loads weights directly into GPU memory via `transformers` + `bitsandbytes` (4-bit NF4 / 8-bit /
  unquantized) and keeps them resident across requests.

Same contract: the timeout advisor model only words and prioritises the advisor's aggregated lines. Its answer is
rejected if it contains a number that was not in those lines, and any failure returns {"available": False, ...} so
the page shows the plain advice. Nothing leaves the machine. `generate` can be injected so tests never touch weights
or network sockets.
"""

import json
import threading
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple

import httpx

from src.ai.gemini import SYSTEM, build_facts, validate
from src.config import get_settings

Generate = Callable[[str, str], str]
GenerateStream = Callable[[str, str], Iterator[str]]

_model = None
_tokenizer = None
_lock = threading.Lock()


def active_backend() -> str:
    return (get_settings().LOCAL_MODEL_BACKEND or "transformers").strip().lower()


def active_model_name() -> Optional[str]:
    s = get_settings()
    if active_backend() == "ollama":
        return (s.LOCAL_OLLAMA_MODEL or "").strip() or None
    return (s.LOCAL_MODEL_PATH or "").strip() or None


def is_configured() -> bool:
    return bool(active_model_name())


def extract_json(text: str) -> Optional[Dict[str, Any]]:
    """The first JSON object in the text, tolerating code fences and chatter around it."""
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        obj = json.loads(text[start : end + 1])
    except ValueError:
        return None
    return obj if isinstance(obj, dict) else None


def resolve_model_path(path: str) -> str:
    """A folder relative to the project root if it exists there, otherwise the value unchanged (a Hub repo id)."""
    candidate = (get_settings().PROJECT_ROOT / path).resolve()
    return str(candidate) if candidate.exists() else path


def _build_quantization_config(compression: Optional[str], bnb_config_cls: Any, compute_dtype: Any) -> Any:
    comp = (compression or "").strip().lower()
    if comp in ("", "none"):
        return None
    if comp == "4bit":
        return bnb_config_cls(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=compute_dtype,
        )
    if comp == "8bit":
        return bnb_config_cls(
            load_in_8bit=True,
            llm_int8_enable_fp32_cpu_offload=True,
        )
    raise ValueError(f"Unsupported LOCAL_MODEL_COMPRESSION: {compression!r}")


def _load_model() -> Tuple[Any, Any]:
    global _model, _tokenizer
    if _model is None or _tokenizer is None:
        import torch  # heavy import, only when the local model is actually used
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

        s = get_settings()
        model_path = resolve_model_path(s.LOCAL_MODEL_PATH)
        has_cuda = torch.cuda.is_available()
        if has_cuda:
            compute_dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        else:
            compute_dtype = torch.float32

        comp = (s.LOCAL_MODEL_COMPRESSION or "").strip().lower()
        quant_config = _build_quantization_config(s.LOCAL_MODEL_COMPRESSION, BitsAndBytesConfig, compute_dtype)

        kwargs: Dict[str, Any] = {
            "dtype": compute_dtype,
            "low_cpu_mem_usage": True,
        }
        if has_cuda:
            # 4-bit layers cannot be split cleanly across CPU/disk by accelerate; keep 4-bit resident on GPU 0.
            kwargs["device_map"] = "auto" if comp == "8bit" else {"": 0}
        else:
            kwargs["device_map"] = {"": "cpu"}
        if quant_config is not None:
            kwargs["quantization_config"] = quant_config

        tok = AutoTokenizer.from_pretrained(model_path)
        if tok.pad_token_id is None and tok.eos_token_id is not None:
            tok.pad_token = tok.eos_token

        model = AutoModelForCausalLM.from_pretrained(model_path, **kwargs)
        model.eval()

        _tokenizer = tok
        _model = model
    return _model, _tokenizer


def _model_device(model: Any, torch_mod: Any) -> Any:
    device = getattr(model, "device", None)
    if device is not None:
        return device
    try:
        return next(model.parameters()).device
    except (StopIteration, AttributeError):
        return torch_mod.device("cuda" if torch_mod.cuda.is_available() else "cpu")


def _build_messages(
    prompt: str,
    system: str,
    history: Optional[List[Dict[str, str]]] = None,
    max_history_messages: int = 8,
) -> List[Dict[str, str]]:
    messages: List[Dict[str, str]] = [{"role": "system", "content": system}]
    if history:
        cleaned: List[Dict[str, str]] = []
        for msg in history:
            role = (msg.get("role") or "").strip().lower()
            content = (msg.get("content") or msg.get("text") or "").strip()
            if role in ("user", "assistant") and content:
                cleaned.append({"role": role, "content": content})
        messages.extend(cleaned[-max_history_messages:])
    messages.append({"role": "user", "content": prompt})
    return messages


def _ollama_payload(
    prompt: str,
    system: str,
    stream: bool,
    history: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    s = get_settings()
    model = (s.LOCAL_OLLAMA_MODEL or "").strip()
    if not model:
        raise ValueError("LOCAL_OLLAMA_MODEL is not set")
    return {
        "model": model,
        "messages": _build_messages(prompt, system, history=history),
        "stream": stream,
        "think": bool(s.LOCAL_OLLAMA_THINK),
        "keep_alive": s.LOCAL_OLLAMA_KEEP_ALIVE,
        "options": {
            "num_predict": s.LOCAL_MAX_NEW_TOKENS,
            "temperature": s.LOCAL_TEMPERATURE,
        },
    }


def ollama_generate(
    prompt: str,
    system: str,
    transport: Optional[httpx.BaseTransport] = None,
    history: Optional[List[Dict[str, str]]] = None,
) -> str:
    """Run one non-streaming chat turn against a local Ollama server."""
    s = get_settings()
    url = s.LOCAL_OLLAMA_URL.rstrip("/") + "/api/chat"
    payload = _ollama_payload(prompt, system, stream=False, history=history)
    with httpx.Client(timeout=s.LOCAL_OLLAMA_TIMEOUT, transport=transport) as client:
        resp = client.post(url, json=payload)
        resp.raise_for_status()
        data = resp.json()
    return str((data.get("message") or {}).get("content") or "")


def ollama_generate_stream(
    prompt: str,
    system: str,
    transport: Optional[httpx.BaseTransport] = None,
    history: Optional[List[Dict[str, str]]] = None,
) -> Iterator[str]:
    """Stream text chunks from a local Ollama server's NDJSON `/api/chat` endpoint."""
    s = get_settings()
    url = s.LOCAL_OLLAMA_URL.rstrip("/") + "/api/chat"
    payload = _ollama_payload(prompt, system, stream=True, history=history)
    with httpx.Client(timeout=s.LOCAL_OLLAMA_TIMEOUT, transport=transport) as client:
        with client.stream("POST", url, json=payload) as resp:
            resp.raise_for_status()
            for line in resp.iter_lines():
                if not line:
                    continue
                chunk = json.loads(line)
                if chunk.get("error"):
                    raise RuntimeError(str(chunk["error"]))
                token = (chunk.get("message") or {}).get("content")
                if token:
                    yield str(token)
                if chunk.get("done"):
                    break


def _transformers_generate(
    prompt: str,
    system: str,
    history: Optional[List[Dict[str, str]]] = None,
) -> str:
    """Run one chat turn through the in-process transformers model and return only newly generated text."""
    import torch

    s = get_settings()
    with _lock:
        try:
            model, tok = _load_model()
            text = tok.apply_chat_template(
                _build_messages(prompt, system, history=history),
                tokenize=False,
                add_generation_prompt=True,
            )
            inputs = tok([text], return_tensors="pt", truncation=True, max_length=2048)
            device = _model_device(model, torch)
            inputs = {k: v.to(device) for k, v in inputs.items()}
            gen_kwargs: Dict[str, Any] = {
                "max_new_tokens": s.LOCAL_MAX_NEW_TOKENS,
                "use_cache": True,
                "return_dict_in_generate": True,
            }
            if s.LOCAL_TEMPERATURE <= 0:
                gen_kwargs["do_sample"] = False
            else:
                gen_kwargs["do_sample"] = True
                gen_kwargs["temperature"] = s.LOCAL_TEMPERATURE
            pad_id = tok.pad_token_id if tok.pad_token_id is not None else getattr(tok, "eos_token_id", None)
            if pad_id is not None:
                gen_kwargs["pad_token_id"] = pad_id
            with torch.inference_mode():
                out = model.generate(**inputs, **gen_kwargs)
            sequences = out.sequences if hasattr(out, "sequences") else out
            prompt_len = inputs["input_ids"].shape[1]
            return tok.decode(sequences[0][prompt_len:], skip_special_tokens=True)
        except Exception:
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            raise


def local_generate(
    prompt: str,
    system: str,
    history: Optional[List[Dict[str, str]]] = None,
) -> str:
    """Run one chat turn through the configured local backend (ollama or transformers)."""
    backend = active_backend()
    if backend == "ollama":
        return ollama_generate(prompt, system, history=history) if history else ollama_generate(prompt, system)
    if backend == "transformers":
        return _transformers_generate(prompt, system, history=history) if history else _transformers_generate(prompt, system)
    raise ValueError(f"Unsupported LOCAL_MODEL_BACKEND: {backend!r}")


def local_generate_stream(
    prompt: str,
    system: str,
    history: Optional[List[Dict[str, str]]] = None,
) -> Iterator[str]:
    """Stream text chunks from the configured local backend (single chunk fallback for transformers)."""
    backend = active_backend()
    if backend == "ollama":
        yield from (
            ollama_generate_stream(prompt, system, history=history)
            if history
            else ollama_generate_stream(prompt, system)
        )
        return
    if backend == "transformers":
        text = _transformers_generate(prompt, system, history=history) if history else _transformers_generate(prompt, system)
        if text:
            yield text
        return
    raise ValueError(f"Unsupported LOCAL_MODEL_BACKEND: {backend!r}")


# Backwards-compatible alias for callers and tests that reference the previous symbol name.
airllm_generate = local_generate


def local_call(advice: Dict[str, Any], generate: Optional[Generate] = None) -> Dict[str, Any]:
    """Returns {"available": bool, "model": str, "call"?, "priorities"?, "reason"?}. Never raises."""
    model_name = active_model_name()
    if not model_name:
        return {
            "available": False,
            "reason": "LOCAL_OLLAMA_MODEL is not set" if active_backend() == "ollama" else "LOCAL_MODEL_PATH is not set",
        }
    if not advice["adjustments"]:
        return {"available": False, "reason": "no adjustments to word"}
    facts = build_facts(advice)
    prompt = "Facts:\n- " + "\n- ".join(facts)
    try:
        raw = (generate or local_generate)(prompt, SYSTEM)
    except Exception as exc:  # a model failure (missing weights, out of memory) must never break the advice
        return {"available": False, "model": model_name, "reason": f"model failed ({type(exc).__name__})"}
    checked = validate(extract_json(raw), facts)
    if checked is None:
        return {"available": False, "model": model_name, "reason": "answer rejected: it was not valid or contained numbers not in the data"}
    return {"available": True, "model": model_name, **checked}
