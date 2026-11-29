"""QLoRA finetune of the local model on the timeout-advisor wording task (fits an 8 GB GPU for a 7B model).

Usage (from c9-oracle):
    backend/.venv/Scripts/python.exe backend/tools/build_sft_data.py --out models/sft
    backend/.venv/Scripts/python.exe backend/tools/finetune_qlora.py --max-steps 20          # smoke run
    backend/.venv/Scripts/python.exe backend/tools/finetune_qlora.py --epochs 2              # full run
    backend/.venv/Scripts/python.exe backend/tools/finetune_qlora.py --merge-to models/Qwen2.5-7B-timeout

The base model is loaded in 4-bit (NF4) and only LoRA adapters are trained. Loss is computed on the assistant answer only.
AirLLM cannot apply an adapter, so after training merge it into a full-precision copy (--merge-to), run
quantize_airllm.py on that folder, and point LOCAL_MODEL_PATH at it.
For a larger base (e.g. 32B) pass --base and run on a GPU with enough memory; nothing else changes.
"""

import argparse
import json
import pathlib

import torch
from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
from torch.utils.data import Dataset
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, Trainer, TrainingArguments


class ChatDataset(Dataset):
    """Tokenised chats where only the final assistant message is trained on."""

    def __init__(self, path: pathlib.Path, tok, max_len: int):
        self.rows = []
        for line in open(path, encoding="utf-8"):
            msgs = json.loads(line)["messages"]
            prompt = tok.apply_chat_template(msgs[:-1], tokenize=False, add_generation_prompt=True)
            answer = msgs[-1]["content"] + tok.eos_token
            p_ids = tok(prompt, add_special_tokens=False)["input_ids"]
            a_ids = tok(answer, add_special_tokens=False)["input_ids"]
            ids = (p_ids + a_ids)[:max_len]
            labels = ([-100] * len(p_ids) + a_ids)[:max_len]
            self.rows.append({"input_ids": ids, "labels": labels})

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, i):
        return self.rows[i]


def collate(batch, pad_id: int):
    n = max(len(b["input_ids"]) for b in batch)
    ids = torch.full((len(batch), n), pad_id, dtype=torch.long)
    labels = torch.full((len(batch), n), -100, dtype=torch.long)
    mask = torch.zeros((len(batch), n), dtype=torch.long)
    for i, b in enumerate(batch):
        k = len(b["input_ids"])
        ids[i, :k] = torch.tensor(b["input_ids"])
        labels[i, :k] = torch.tensor(b["labels"])
        mask[i, :k] = 1
    return {"input_ids": ids, "labels": labels, "attention_mask": mask}


def train(args) -> None:
    tok = AutoTokenizer.from_pretrained(args.base)
    tok.pad_token = tok.pad_token or tok.eos_token
    bnb = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.bfloat16,
    )
    model = AutoModelForCausalLM.from_pretrained(args.base, quantization_config=bnb, device_map={"": 0}, dtype=torch.bfloat16)
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    model = get_peft_model(
        model,
        LoraConfig(
            r=16,
            lora_alpha=32,
            lora_dropout=0.05,
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
            task_type="CAUSAL_LM",
        ),
    )
    model.print_trainable_parameters()

    data = pathlib.Path(args.data)
    train_ds = ChatDataset(data / "train.jsonl", tok, args.max_len)
    val_path = data / "val.jsonl"
    val_ds = ChatDataset(val_path, tok, args.max_len) if val_path.exists() and val_path.stat().st_size else None
    targs = TrainingArguments(
        output_dir=args.out,
        per_device_train_batch_size=1,
        gradient_accumulation_steps=8,
        num_train_epochs=args.epochs,
        max_steps=args.max_steps,
        learning_rate=2e-4,
        lr_scheduler_type="cosine",
        warmup_steps=10,
        bf16=True,
        logging_steps=1,
        eval_strategy="epoch" if val_ds else "no",
        save_strategy="no",
        optim="paged_adamw_8bit",
        gradient_checkpointing=True,
        report_to="none",
        remove_unused_columns=False,
    )
    trainer = Trainer(model=model, args=targs, train_dataset=train_ds, eval_dataset=val_ds, data_collator=lambda b: collate(b, tok.pad_token_id))
    trainer.train()
    model.save_pretrained(args.out)
    tok.save_pretrained(args.out)
    print(f"adapter saved to {args.out}")


def merge(args) -> None:
    """Merge the trained adapter into a full-precision copy of the base (on CPU, needs ~16 GB RAM for a 7B model)."""
    base = AutoModelForCausalLM.from_pretrained(args.base, dtype=torch.bfloat16, device_map={"": "cpu"})
    merged = PeftModel.from_pretrained(base, args.out).merge_and_unload()
    merged.save_pretrained(args.merge_to, safe_serialization=True)
    AutoTokenizer.from_pretrained(args.base).save_pretrained(args.merge_to)
    print(f"merged model saved to {args.merge_to}; now run quantize_airllm.py on it")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="models/Qwen2.5-7B-Instruct")
    ap.add_argument("--data", default="models/sft")
    ap.add_argument("--out", default="models/timeout-lora")
    ap.add_argument("--epochs", type=float, default=2)
    ap.add_argument("--max-steps", type=int, default=-1)
    ap.add_argument("--max-len", type=int, default=1024)
    ap.add_argument("--merge-to", default=None, help="after training, write a merged full-precision model here")
    args = ap.parse_args()
    train(args)
    if args.merge_to:
        torch.cuda.empty_cache()
        merge(args)


if __name__ == "__main__":
    main()
