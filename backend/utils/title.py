"""Project title cleaning (G4).

Removes platform noise ([ENG SUB], 【中字】, #hashtags, emoji), collapses
whitespace and trims on a word boundary to 80 characters.
"""
from __future__ import annotations

import re

MAX_LEN = 80

_TAG_WORDS = re.compile(
    r"(eng\s*sub|english\s*sub|sub(title)?|caption|中字|中文字幕|字幕|"
    r"完整版|预告|花絮|official|lyrics?|mv|m/?v|hd|4k|1080p?|720p?|"
    r"full\s*video|audio|music\s*video|高清|超清|合集|更新)",
    re.IGNORECASE,
)
_BRACKETED = re.compile(r"\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）")
_BARE_TAG = re.compile(
    r"(?<![A-Za-z0-9])(eng\s*sub|english\s*sub|中文字幕|中字|字幕|完整版|预告|花絮|"
    r"1080p|720p|4k|hd|full\s*video|official(?:\s*video)?)(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_HASHTAG = re.compile(r"(?<!\w)#[^\s#]+")
_EMOJI = re.compile(
    "[" 
    "\U0001F300-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0001F000-\U0001F2FF"
    "\U00002190-\U000021FF"
    "\U0000FE00-\U0000FE0F"
    "\U00002B00-\U00002BFF"
    "]+",
    flags=re.UNICODE,
)
_SEPARATORS = re.compile(r"\s*[-–—|/]+\s*$")


def clean_title(raw: str | None, *, max_len: int = MAX_LEN) -> str:
    text = (raw or "").strip()
    if not text:
        return ""

    def strip_bracket(match: re.Match[str]) -> str:
        inner = match.group(0)[1:-1]
        short_ascii = len(inner.strip()) <= 3 and not re.search(r"[\u4e00-\u9fff]", inner)
        if _TAG_WORDS.search(inner) or short_ascii:
            return " "
        return match.group(0)

    text = _BRACKETED.sub(strip_bracket, text)
    text = _BARE_TAG.sub(" ", text)
    text = _HASHTAG.sub(" ", text)
    text = _EMOJI.sub(" ", text)
    text = re.sub(r"[​‌‍⁠﻿]", "", text)
    text = re.sub(r"\s+", " ", text).strip(" -–—|/.,:;")
    text = _SEPARATORS.sub("", text).strip()

    if len(text) > max_len:
        cut = text[: max_len + 1]
        space = cut.rfind(" ")
        if space >= max_len * 0.6:
            text = cut[:space]
        else:
            text = text[:max_len]
        text = text.rstrip(" -–—|/.,:;")
    return text.strip()
