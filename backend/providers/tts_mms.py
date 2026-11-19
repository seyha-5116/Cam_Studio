"""Meta MMS-TTS fallback hooks.

Kept as an explicit integration point: install `transformers` + `torch` and
download `facebook/mms-tts-khm` to generate local Khmer audio. Until then the
pipeline falls back to the bundled demo tone generator.
"""
from __future__ import annotations

from pathlib import Path


def available() -> bool:
    try:
        import transformers  # noqa: F401
        import torch  # noqa: F401
    except Exception:
        return False
    return True


async def synthesize(text: str, out_path: Path) -> bool:  # pragma: no cover
    if not available() or not text.strip():
        return False
    try:
        from transformers import VitsModel, AutoTokenizer  # type: ignore
        import torch  # type: ignore
        import scipy.io.wavfile  # type: ignore

        model = VitsModel.from_pretrained("facebook/mms-tts-khm")
        tokenizer = AutoTokenizer.from_pretrained("facebook/mms-tts-khm")
        inputs = tokenizer(text, return_tensors="pt")
        with torch.no_grad():
            output = model(**inputs).waveform
        out_path.parent.mkdir(parents=True, exist_ok=True)
        scipy.io.wavfile.write(str(out_path), rate=model.config.sampling_rate, data=output.numpy().squeeze())
        return out_path.exists()
    except Exception:
        return False
