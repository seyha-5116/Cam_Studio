"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export function AutoTextarea({
  value,
  onChange,
  onBlur,
  placeholder,
  disabled,
  className,
  minHeight = 56,
}: {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  minHeight?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(minHeight, el.scrollHeight)}px`;
  }, [value, minHeight]);

  return (
    <textarea
      ref={ref}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      placeholder={placeholder}
      disabled={disabled}
      style={{ minHeight }}
      className={cn(
        "textarea resize-none overflow-hidden font-khmer leading-relaxed",
        disabled && "cursor-not-allowed opacity-60",
        className
      )}
    />
  );
}
