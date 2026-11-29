"""Split a Hugging Face checkpoint into per-layer shards compressed with AirLLM, then run one smoke generation.

Usage (from c9-oracle):
    backend/.venv/Scripts/python.exe backend/tools/quantize_airllm.py models/Qwen2.5-7B-Instruct --compression 4bit

AirLLM writes the compressed shards next to the model (a `splitted_model.4bit` folder) on first load; later loads reuse them.
"""

import argparse
import time

from airllm import AutoModel


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("model_path")
    ap.add_argument("--compression", default="4bit", choices=["4bit", "8bit", "none"])
    ap.add_argument("--max-new-tokens", type=int, default=24)
    args = ap.parse_args()

    kwargs = {} if args.compression == "none" else {"compression": args.compression}
    t0 = time.time()
    model = AutoModel.from_pretrained(args.model_path, **kwargs)
    print(f"loaded and sharded in {time.time() - t0:.0f}s", flush=True)

    tok = model.tokenizer
    text = tok.apply_chat_template(
        [{"role": "user", "content": "Reply with one short sentence: say hello to the team."}],
        tokenize=False,
        add_generation_prompt=True,
    )
    ids = tok([text], return_tensors="pt")["input_ids"]
    t1 = time.time()
    out = model.generate(ids.cuda(), max_new_tokens=args.max_new_tokens, use_cache=True, return_dict_in_generate=True)
    reply = tok.decode(out.sequences[0][ids.shape[1]:], skip_special_tokens=True)
    print(f"generated {args.max_new_tokens} tokens in {time.time() - t1:.0f}s: {reply!r}", flush=True)


if __name__ == "__main__":
    main()
