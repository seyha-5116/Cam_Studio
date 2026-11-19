"use client";

import { useEffect } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  size?: "sm" | "md" | "lg";
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[9998] flex items-center justify-center p-4">
      <button
        aria-label="បិទ"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/65 backdrop-blur-md [animation:rise_0.25s_ease_both]"
      />
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          "panel relative w-full overflow-hidden [animation:rise_0.35s_cubic-bezier(0.22,1,0.36,1)_both]",
          size === "sm" && "max-w-md",
          size === "md" && "max-w-lg",
          size === "lg" && "max-w-2xl"
        )}
      >
        <div className="pointer-events-none absolute -right-20 -top-24 h-56 w-56 rounded-full bg-emerald-400/10 blur-3xl" />
        <div className="relative flex items-start justify-between gap-4 border-b border-white/[0.06] px-5 py-4">
          <div>
            {title && <h2 className="font-khmer text-[16px] font-semibold text-white">{title}</h2>}
            {description && (
              <p className="mt-1 font-khmer text-[12px] leading-relaxed text-white/45">{description}</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="btn btn-ghost btn-icon btn-sm shrink-0"
            aria-label="បិទ"
          >
            <X size={15} />
          </button>
        </div>
        <div className="relative max-h-[65vh] overflow-y-auto px-5 py-5">{children}</div>
        {footer && (
          <div className="relative flex flex-wrap items-center justify-end gap-2 border-t border-white/[0.06] bg-white/[0.015] px-5 py-3.5">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
