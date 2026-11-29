"""The finetune script trains on the assistant answer only and pads batches correctly."""

import importlib.util
import json
import pathlib

import pytest

pytest.importorskip("peft")

TOOL = pathlib.Path(__file__).resolve().parents[1] / "tools" / "finetune_qlora.py"
spec = importlib.util.spec_from_file_location("finetune_qlora", TOOL)
ft = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ft)


class FakeTok:
    eos_token = "<eos>"

    def apply_chat_template(self, msgs, tokenize=False, add_generation_prompt=True):
        return "".join(m["content"] for m in msgs) + "|"

    def __call__(self, text, add_special_tokens=False):
        return {"input_ids": [ord(c) % 97 + 1 for c in text]}


def test_only_the_answer_is_in_the_labels(tmp_path):
    path = tmp_path / "t.jsonl"
    msgs = [{"role": "system", "content": "sys"}, {"role": "user", "content": "q"}, {"role": "assistant", "content": "ans"}]
    path.write_text(json.dumps({"messages": msgs}) + "\n", encoding="utf-8")
    ds = ft.ChatDataset(path, FakeTok(), max_len=1000)
    row = ds[0]
    n_prompt = len("sysq|")
    assert all(x == -100 for x in row["labels"][:n_prompt])
    assert row["labels"][n_prompt:] == row["input_ids"][n_prompt:]
    assert len(row["labels"]) > n_prompt


def test_collate_pads_and_masks():
    batch = [{"input_ids": [1, 2, 3], "labels": [-100, 2, 3]}, {"input_ids": [4], "labels": [4]}]
    out = ft.collate(batch, pad_id=0)
    assert out["input_ids"].tolist() == [[1, 2, 3], [4, 0, 0]]
    assert out["labels"].tolist() == [[-100, 2, 3], [4, -100, -100]]
    assert out["attention_mask"].tolist() == [[1, 1, 1], [1, 0, 0]]
