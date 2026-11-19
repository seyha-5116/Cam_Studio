const TAG_WORDS =
  /(eng\s*sub|english\s*sub|sub(title)?|caption|中字|中文字幕|字幕|完整版|预告|花絮|official|lyrics?|mv|m\/?v|hd|4k|1080p?|720p?|full\s*video|audio|music\s*video|高清|超清|合集|更新)/i;
const BRACKETED = /\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）/g;
const BARE_TAG =
  /(?<![A-Za-z0-9])(eng\s*sub|english\s*sub|中文字幕|中字|字幕|完整版|预告|花絮|1080p|720p|4k|hd|full\s*video|official(?:\s*video)?)(?![A-Za-z0-9])/gi;
const HASHTAG = /(?<!\w)#[^\s#]+/g;
const EMOJI =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}\u{2190}-\u{21FF}\u{FE00}-\u{FE0F}\u{2B00}-\u{2BFF}]+/gu;
const SEPARATORS = /\s*[-–—|/]+\s*$/;

export function cleanTitle(raw: string | null | undefined, maxLen = 80): string {
  let text = (raw || "").trim();
  if (!text) return "";
  text = text.replace(BRACKETED, (match) => {
    const inner = match.slice(1, -1);
    const shortAscii = inner.trim().length <= 3 && !/[\u4e00-\u9fff]/.test(inner);
    return TAG_WORDS.test(inner) || shortAscii ? " " : match;
  });
  text = text.replace(BARE_TAG, " ").replace(HASHTAG, " ").replace(EMOJI, " ");
  text = text.replace(/[​‌‍⁠﻿]/g, "");
  text = text.replace(/\s+/g, " ").trim().replace(/^[-–—|/.,:;\s]+|[-–—|/.,:;\s]+$/g, "");
  text = text.replace(SEPARATORS, "").trim();
  if (text.length > maxLen) {
    const cut = text.slice(0, maxLen + 1);
    const space = cut.lastIndexOf(" ");
    text = space >= maxLen * 0.6 ? cut.slice(0, space) : text.slice(0, maxLen);
    text = text.replace(/[-–—|/.,:;\s]+$/g, "");
  }
  return text.trim();
}
