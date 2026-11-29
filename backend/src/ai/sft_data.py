"""Training examples for finetuning the local model on the timeout advisor's wording task.

Each example is a chat in exactly the form `local_llm` sends at runtime (same system prompt, same facts block) plus a
gold answer built deterministically from the advisor's own adjustment lines. The gold answer therefore contains only
numbers that are in the facts, says "lead" with the round count for thin samples, and respects the length limits, so
the model learns the format and the faithfulness rules. It does not learn new football knowledge: the content always
comes from the advisor, and the model only has to word it.
"""

import json
import re
from typing import Any, Dict, Optional

from src.ai.gemini import SYSTEM, build_facts

MAX_CALL_WORDS = 60
MAX_PRIORITY_WORDS = 12
THIN_ROUNDS = 20


def _first_sentence(text: str) -> str:
    return re.split(r"(?<=[a-z0-9%])\.\s", text.strip(), maxsplit=1)[0].rstrip(".")


def _piece(adj: Dict[str, Any]) -> str:
    text = adj["text"].strip()
    if not text.endswith("."):
        text += "."
    if adj["confidence"] == "low" or adj["rounds"] < THIN_ROUNDS:
        text += f" A lead, {adj['rounds']} rounds."
    return text


def target_for(advice: Dict[str, Any]) -> Dict[str, Any]:
    adjustments = advice["adjustments"][:3]
    pieces = [_piece(a) for a in adjustments]
    while len(pieces) > 1 and len(" ".join(pieces).split()) > MAX_CALL_WORDS:
        pieces.pop()
    call = " ".join(" ".join(pieces).split()[:MAX_CALL_WORDS])
    priorities = [" ".join(_first_sentence(a["text"]).split()[:MAX_PRIORITY_WORDS]) for a in adjustments]
    return {"call": call, "priorities": priorities}


def example_for(advice: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not advice["adjustments"]:
        return None
    user = "Facts:\n- " + "\n- ".join(build_facts(advice))
    return {
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": user},
            {"role": "assistant", "content": json.dumps(target_for(advice), ensure_ascii=False)},
        ]
    }
