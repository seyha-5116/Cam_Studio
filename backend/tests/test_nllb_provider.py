"""Unit tests for the NLLB provider (no model download needed).

The translator is stubbed: these tests cover prompt parsing, the JSON
shape the pipeline expects, the single-line path, and the fallback
behaviour for non-translate prompts. A live-model check lives in
verify_nllb.py (run manually), not in the suite.
"""
import asyncio
import re

import pytest

from providers import llm_nllb
from providers.llm_errors import LLMError
from pipeline.translate import SYSTEM, SINGLE_LINE_SYSTEM, _prompt

KHMER_RE = re.compile(r"[\u1780-\u17ff]")


def _segments():
    return [
        {"idx": 0, "text_zh": "你好，我是厨师。", "start": 0.0, "end": 2.0, "speaker_id": "s1"},
        {"idx": 1, "text_zh": "今天我们做一道好菜。", "start": 2.0, "end": 4.5, "speaker_id": "s1"},
    ]


def _speakers():
    return [{"id": "s1", "label": "Chef", "gender": "male", "age_group": "adult"}]


def test_parse_targets_extracts_targets_and_glossary():
    prompt = _prompt({}, _segments(), _speakers(), [{"term": "厨师", "translation": "ចុងភៅ"}], {0, 1})
    targets, glossary = llm_nllb._parse_targets(prompt)
    assert [t["id"] for t in targets] == [0, 1]
    assert glossary == {"厨师": "ចុងភៅ"}


def test_apply_glossary_replaces_verbatim_term():
    assert llm_nllb._apply_glossary("ខ្ញុំជា厨师។", {"厨师": "ចុងភៅ"}) == "ខ្ញុំជាចុងភៅ។"
    assert llm_nllb._apply_glossary("គ្មានពាក្យនេះទេ", {"厨师": "ចុងភៅ"}) == "គ្មានពាក្យនេះទេ"


def test_complete_returns_json_for_batch_prompt(monkeypatch):
    def fake_translate(lines, device="cpu", **_kwargs):
        return ["សួស្តី ខ្ញុំជាចុងភៅ។", "យើងនឹងធ្វើអាហារដ៏ល្អមួយនៅថ្ងៃនេះ"]

    monkeypatch.setattr(llm_nllb, "translate_lines", fake_translate)
    prompt = _prompt({}, _segments(), _speakers(), [], {0, 1})
    reply = asyncio.run(llm_nllb.complete(prompt, SYSTEM, {}))
    assert '"segments"' in reply
    assert "សួស្តី" in reply
    assert KHMER_RE.search(reply)


def test_complete_single_line_returns_plain_text(monkeypatch):
    def fake_translate(lines, device="cpu", **_kwargs):
        return ["តើអ្នកមកពីណា?"]

    monkeypatch.setattr(llm_nllb, "translate_lines", fake_translate)
    prompt = _prompt({}, _segments(), _speakers(), [], {1})
    reply = asyncio.run(llm_nllb.complete(prompt, SINGLE_LINE_SYSTEM, {}))
    assert reply == "តើអ្នកមកពីណា?"
    assert "{" not in reply


def test_complete_non_translate_prompt_raises_model_error():
    with pytest.raises(LLMError) as excinfo:
        asyncio.run(llm_nllb.complete("refine this", "You edit Khmer subtitles.", {}))
    assert excinfo.value.kind == "model"


def test_is_available_matches_transformers_presence():
    import importlib.util

    assert llm_nllb.is_available() == (importlib.util.find_spec("transformers") is not None)


def test_resolve_model_uses_settings_or_default():
    assert llm_nllb._resolve_model({}) == "facebook/nllb-200-distilled-600M"
    assert llm_nllb._resolve_model({"nllb_model": "facebook/nllb-200-3.3B"}) == "facebook/nllb-200-3.3B"
    assert llm_nllb._resolve_model({"nllb_model": "  "}) == "facebook/nllb-200-distilled-600M"


def test_resolve_dtype_big_models_use_float16():
    assert llm_nllb._resolve_dtype({}, "facebook/nllb-200-distilled-600M") == "float32"
    assert llm_nllb._resolve_dtype({}, "facebook/nllb-200-distilled-1.3B") == "float16"
    assert llm_nllb._resolve_dtype({}, "facebook/nllb-200-3.3B") == "float16"
    assert llm_nllb._resolve_dtype({"nllb_dtype": "float32"}, "facebook/nllb-200-3.3B") == "float32"
    assert llm_nllb._resolve_dtype({"nllb_dtype": "float16"}, "facebook/nllb-200-distilled-600M") == "float16"
