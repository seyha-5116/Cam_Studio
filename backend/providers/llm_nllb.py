"""Local NLLB-200 provider: Chinese -> Khmer translation, no API key.

Meta's NLLB-200 (distilled 600M) translates directly zh -> km, offline
after the first download (~1.2 GB from Hugging Face). No key, no account,
no per-day quota — the only cost is local compute (~6 s/line on CPU).

This provider handles TRANSLATE prompts only (the batch / single-line
prompts built by ``pipeline/translate.py``). It parses the ``"target"``
JSON lines out of the prompt, translates them with NLLB, and returns the
strict JSON the pipeline expects: ``{"segments": {"<id>": "<Khmer>"}}``
(batch) or plain Khmer text (single line).

Every other prompt (glossary building, Refine, Verify, story titles) raises
``LLMError(kind="model")`` so ``providers.llm.complete`` falls back to the
next configured provider (Gemini / Ollama / ...). Refine already catches
LLMError per batch and keeps the draft, so an NLLB-only setup degrades
gracefully there instead of failing the stage.

Device: CPU by default (safe while Whisper/Demucs use the GPU). Set
``nllb_device`` to ``"cuda"`` in Settings for GPU inference, or ``"auto"``.
"""
from __future__ import annotations

import asyncio
import json
import re
import threading
from typing import Any

from providers.llm_errors import LLMError

MODEL_ID = "facebook/nllb-200-distilled-600M"
DEFAULT_MODEL_ID = MODEL_ID  # the small, fast default (verified behaviour)
SRC_LANG = "zho_Hans"  # Simplified Chinese
TGT_LANG = "khm_Khmr"  # Khmer
KHMER_RE = re.compile(r"[\u1780-\u17ff]")
BATCH_SIZE = 8

# Markers of the two Translate systems (pipeline/translate.py).
_BATCH_SYSTEM_MARKER = "Mandarin-to-Khmer dubbing translator"
_SINGLE_SYSTEM_MARKER = "Output only the Khmer translation"

_MODEL_LOCK = threading.Lock()
_GENERATE_LOCK = threading.Lock()
_STATE: dict[str, Any] = {
    "tokenizer": None,
    "model": None,
    "device": None,
    "model_id": None,
    "dtype": None,
}


def _resolve_model(settings: dict[str, Any]) -> str:
    """Model id from Settings (``nllb_model``), else the 600M default."""
    model_id = str(settings.get("nllb_model") or "").strip()
    return model_id or DEFAULT_MODEL_ID


def _resolve_dtype(settings: dict[str, Any], model_id: str):
    """Precision for the model weights.

    Explicit ``nllb_dtype`` ("float16"/"float32") wins. Otherwise the big
    models (1.3B/3.3B) run in float16 so they fit in RAM — 3.3B needs
    6.6 GB in fp16 vs 13.2 GB in fp32 — while the 600M default keeps its
    verified float32 behaviour. NLLB loses almost nothing in fp16.
    """
    want = str(settings.get("nllb_dtype") or "").strip().lower()
    if want in ("float16", "fp16", "half"):
        return "float16"
    if want in ("float32", "fp32", "float"):
        return "float32"
    return "float16" if ("3.3B" in model_id or "1.3B" in model_id) else "float32"


def is_available() -> bool:
    """True when the NLLB libraries are installed (no model load)."""
    try:
        import sentencepiece  # noqa: F401
        import transformers  # noqa: F401

        return True
    except Exception:
        return False


def _resolve_device(settings: dict[str, Any]) -> str:
    want = str(settings.get("nllb_device") or "cpu").lower()
    if want == "auto":
        try:
            import torch

            return "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:
            return "cpu"
    return "cuda" if want == "cuda" else "cpu"


def _load(device: str, model_id: str, dtype: str) -> tuple[Any, Any]:
    """Load (once) and return (tokenizer, model) for ``device``.

    Reloads when the model id, dtype or device changes (e.g. the user
    switches 600M -> 3.3B in Settings).
    """
    with _MODEL_LOCK:
        if (
            _STATE["model"] is not None
            and _STATE["device"] == device
            and _STATE.get("model_id") == model_id
            and _STATE.get("dtype") == dtype
        ):
            return _STATE["tokenizer"], _STATE["model"]
        try:
            import torch
            from transformers import AutoModelForSeq2SeqLM, AutoTokenizer
        except Exception as exc:
            raise LLMError(
                "model",
                "NLLB មិនទាន់បានដំឡើងទេ។ សូមដំឡើង transformers + sentencepiece នៅក្នុង backend venv។",
                provider="nllb",
            ) from exc
        torch_dtype = torch.float16 if dtype == "float16" else torch.float32
        try:
            tokenizer = AutoTokenizer.from_pretrained(model_id)
            try:
                model = AutoModelForSeq2SeqLM.from_pretrained(model_id, dtype=torch_dtype)
            except TypeError:
                # transformers < 4.56 uses the old keyword name.
                model = AutoModelForSeq2SeqLM.from_pretrained(model_id, torch_dtype=torch_dtype)
        except Exception as exc:
            raise LLMError(
                "network",
                f"មិនអាចទាញយក model NLLB បានទេ (ត្រូវការ internet លើកដំបូង): {exc}",
                provider="nllb",
            ) from exc
        if device == "cuda":
            try:
                model = model.to("cuda")
            except Exception:
                device = "cpu"
        _STATE.update(
            {"tokenizer": tokenizer, "model": model, "device": device, "model_id": model_id, "dtype": dtype}
        )
        return tokenizer, model


def translate_lines(
    lines: list[str],
    *,
    device: str = "cpu",
    src: str = SRC_LANG,
    tgt: str = TGT_LANG,
    model_id: str = DEFAULT_MODEL_ID,
    dtype: str = "float32",
) -> list[str]:
    """Translate Chinese lines to Khmer (sync; run in a thread)."""
    tokenizer, model = _load(device, model_id, dtype)
    tokenizer.src_lang = src
    # transformers 5.x removed lang_code_to_id; language codes are vocab tokens.
    bos = tokenizer.convert_tokens_to_ids(tgt)
    out: list[str] = []
    with _GENERATE_LOCK:
        for i in range(0, len(lines), BATCH_SIZE):
            chunk = lines[i : i + BATCH_SIZE]
            inputs = tokenizer(chunk, return_tensors="pt", padding=True)
            if device == "cuda":
                inputs = {k: v.to("cuda") for k, v in inputs.items()}
            gen = model.generate(
                **inputs,
                forced_bos_token_id=bos,
                max_length=128,
            )
            out.extend(tokenizer.batch_decode(gen, skip_special_tokens=True))
    return out


def _parse_targets(prompt: str) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Extract ``target=true`` JSON lines + glossary from a Translate prompt.

    Returns (targets, glossary) where targets are ``{"id": int, "zh": str}``
    and glossary maps a Chinese term to its fixed Khmer translation.
    """
    targets: list[dict[str, Any]] = []
    glossary: dict[str, str] = {}
    in_glossary = False
    for raw in prompt.splitlines():
        line = raw.strip()
        if line.startswith("Glossary (use exactly):"):
            in_glossary = True
            continue
        if line.startswith("Lines:"):
            in_glossary = False
            continue
        if in_glossary and "=>" in line:
            term, _, translation = line.partition("=>")
            term, translation = term.strip(), translation.strip()
            if term and translation:
                glossary[term] = translation
            continue
        if line.startswith("{") and '"target"' in line:
            try:
                obj = json.loads(line)
            except Exception:
                continue
            if obj.get("target") is True and obj.get("zh"):
                targets.append({"id": obj.get("id"), "zh": str(obj["zh"])})
    return targets, glossary


def _apply_glossary(text: str, glossary: dict[str, str]) -> str:
    """Replace any untranslated glossary term left in the Khmer output."""
    for term, translation in glossary.items():
        if term in text:
            text = text.replace(term, translation)
    return text


async def complete(
    prompt: str,
    system: str | None,
    settings: dict[str, Any],
    **_kwargs: Any,
) -> str | None:
    """Translate a Translate-stage prompt; anything else falls back."""
    system = system or ""
    is_batch = _BATCH_SYSTEM_MARKER in system
    is_single = _SINGLE_SYSTEM_MARKER in system
    if not (is_batch or is_single):
        # Glossary / Refine / Verify / titles need a chat LLM, not NLLB.
        raise LLMError(
            "model",
            "NLLB បកប្រែតែប្រយោគចិនទៅខ្មែរ។ សូមឱ្យ provider ផ្សេង (Gemini/Ollama) ធ្វើ Refine/Verify។",
            provider="nllb",
        )
    targets, glossary = _parse_targets(prompt)
    if not targets:
        raise LLMError("empty", "រកមិនឃើញប្រយោគចិនសម្រាប់បកប្រែ។", provider="nllb")
    device = _resolve_device(settings)
    model_id = _resolve_model(settings)
    dtype = _resolve_dtype(settings, model_id)
    try:
        translated = await asyncio.to_thread(
            translate_lines,
            [t["zh"] for t in targets],
            device=device,
            model_id=model_id,
            dtype=dtype,
        )
    except LLMError:
        raise
    except Exception as exc:
        raise LLMError("unknown", f"NLLB បរាជ័យ: {exc}", provider="nllb") from exc
    segments: dict[str, str] = {}
    for target, khmer in zip(targets, translated):
        khmer = _apply_glossary((khmer or "").strip(), glossary)
        if not khmer:
            raise LLMError("empty", "NLLB ឆ្លើយតបទទេ។", provider="nllb")
        segments[str(target["id"])] = khmer
    if is_single:
        # Single-line system wants plain Khmer text only, no JSON.
        return next(iter(segments.values()))
    return json.dumps({"segments": segments}, ensure_ascii=False)


async def test(settings: dict[str, Any]) -> str:
    """Translate one line; raises LLMError when the model is unusable."""
    lines = await asyncio.to_thread(
        translate_lines,
        ["你好，我是厨师。"],
        device=_resolve_device(settings),
        model_id=_resolve_model(settings),
        dtype=_resolve_dtype(settings, _resolve_model(settings)),
    )
    text = (lines[0] if lines else "").strip()
    if not text or not KHMER_RE.search(text):
        raise LLMError("empty", "NLLB ឆ្លើយតបមិនមែនជាភាសាខ្មែរ។", provider="nllb")
    return text
