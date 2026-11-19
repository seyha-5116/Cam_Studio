import { clsx, type ClassValue } from "clsx";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

export function formatTime(seconds: number, withMs = false): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const base =
    h > 0
      ? `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`
      : `${m}:${s.toString().padStart(2, "0")}`;
  if (!withMs) return base;
  const ms = Math.floor((safe % 1) * 1000);
  return `${base}.${ms.toString().padStart(3, "0")}`;
}

export function formatTimestamp(seconds: number): string {
  return formatTime(seconds, true).replace(".", ",");
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(value: string): string {
  try {
    const date = new Date(value);
    return date.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return value;
  }
}

export function timeAgo(value: string): string {
  try {
    const diff = Date.now() - new Date(value).getTime();
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return "ឥឡូវនេះ";
    if (minutes < 60) return `${minutes} នាទីមុន`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} ម៉ោងមុន`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days} ថ្ងៃមុន`;
    return formatDate(value);
  } catch {
    return value;
  }
}

export function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

const ACCENTS = [
  "from-emerald-400/30 via-teal-400/10 to-cyan-400/20",
  "from-cyan-400/30 via-sky-400/10 to-indigo-400/20",
  "from-amber-400/30 via-orange-400/10 to-rose-400/20",
  "from-violet-400/30 via-fuchsia-400/10 to-cyan-400/20",
  "from-lime-400/30 via-emerald-400/10 to-teal-400/20",
];

export function accentFor(value: string, index = 0): string {
  return ACCENTS[(hashString(value) + index) % ACCENTS.length];
}

export function statusLabel(status: string): string {
  switch (status) {
    case "queued":
      return "រងចាំ";
    case "processing":
      return "កំពុងដំណើរការ";
    case "paused":
      return "ផ្អាក";
    case "ready":
      return "រួចរាល់";
    case "failed":
      return "បរាជ័យ";
    case "cancelled":
      return "បានបោះបង់";
    case "exported":
      return "បាននាំចេញ";
    default:
      return status;
  }
}

export function statusTone(status: string): string {
  switch (status) {
    case "ready":
    case "exported":
      return "chip-jade";
    case "processing":
    case "queued":
      return "chip-aqua";
    case "paused":
      return "chip-gold";
    case "failed":
      return "chip-rose";
    default:
      return "";
  }
}

export function speakerColor(seed: string | number): string {
  const palette = ["#34d399", "#22d3ee", "#fbbf24", "#a78bfa", "#fb7185", "#60a5fa"];
  const n = typeof seed === "number" ? seed : hashString(seed);
  return palette[Math.abs(n) % palette.length];
}

export function estimateRemaining(progress: number, startedAt: number): string {
  if (progress <= 1) return "កំពុងប៉ាន់ស្មាន…";
  const elapsed = (Date.now() - startedAt) / 1000;
  const remaining = (elapsed / progress) * (100 - progress);
  if (remaining > 90) return `~${Math.ceil(remaining / 60)} នាទី`;
  return `~${Math.max(1, Math.ceil(remaining))} វិនាទី`;
}
