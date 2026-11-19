"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play, Volume2 } from "lucide-react";
import { assetUrl } from "@/lib/api";
import { cn } from "@/lib/utils";

export function AudioButton({
  src,
  label,
  className,
  compact = false,
  onError,
}: {
  src?: string | null;
  label?: string;
  className?: string;
  compact?: boolean;
  onError?: (message: string) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  useEffect(() => {
    setPlaying(false);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
  }, [src]);

  const toggle = async () => {
    if (!src) return;
    try {
      if (!audioRef.current) {
        audioRef.current = new Audio(assetUrl(src));
        audioRef.current.addEventListener("ended", () => setPlaying(false));
        audioRef.current.addEventListener("pause", () => setPlaying(false));
        audioRef.current.addEventListener("error", () => {
          setLoading(false);
          setPlaying(false);
          onError?.("មិនអាចលេងសំឡេងនេះបានទេ");
        });
      }
      const audio = audioRef.current;
      if (playing) {
        audio.pause();
        setPlaying(false);
        return;
      }
      setLoading(true);
      await audio.play();
      setPlaying(true);
    } catch {
      onError?.("ការលេងសំឡេងត្រូវបានរារាំងដោយ browser");
    } finally {
      setLoading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={!src}
      title={label}
      className={cn(
        "btn btn-ghost",
        compact ? "btn-sm" : "",
        playing && "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
        className
      )}
    >
      {loading ? (
        <Loader2 size={15} className="animate-spin" />
      ) : playing ? (
        <Pause size={15} />
      ) : (
        <Play size={15} className="translate-x-[1px]" />
      )}
      {label && <span className="font-khmer">{label}</span>}
      {playing ? (
        <span className="ml-0.5 flex h-3 items-end gap-[2px] text-emerald-300">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="wave-bar h-3"
              style={{ animationDelay: `${i * 0.12}s` }}
            />
          ))}
        </span>
      ) : (
        !label && <Volume2 size={13} className="opacity-50" />
      )}
    </button>
  );
}
