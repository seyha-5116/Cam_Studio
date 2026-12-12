"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { CheckCircle2, Copy, Info, TriangleAlert, X } from "lucide-react";
import { cn } from "@/lib/utils";

type ToastKind = "success" | "error" | "info";

export interface ToastOptions {
  action?: { label: string; onClick: () => void };
  details?: string;
  persist?: boolean;
}

export interface Toast {
  id: number;
  /** Epoch ms when the toast fired (Phase 8) — the notification log shows it. */
  at: number;
  kind: ToastKind;
  title?: string;
  message: string;
  action?: ToastOptions["action"];
  details?: string;
}

interface ToastContextValue {
  toast: (kind: ToastKind, message: string, title?: string, options?: ToastOptions) => void;
  dismiss: (id: number) => void;
  /** Append-only log of every toast (newest last), for the editor status-bar bell. */
  log: Toast[];
  clearLog: () => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const ICONS = {
  success: CheckCircle2,
  error: TriangleAlert,
  info: Info,
};

const TONES = {
  success: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
  error: "border-rose-400/30 bg-rose-400/10 text-rose-300",
  info: "border-cyan-400/30 bg-cyan-400/10 text-cyan-300",
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [log, setLog] = useState<Toast[]>([]);
  const counter = useRef(0);

  const clearLog = useCallback(() => setLog([]), []);

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (kind: ToastKind, message: string, title?: string, options?: ToastOptions) => {
      const id = ++counter.current;
      const item: Toast = {
        id,
        at: Date.now(),
        kind,
        message,
        title,
        action: options?.action,
        details: options?.details,
      };
      setToasts((current) => [...current.slice(-3), item]);
      setLog((current) => [...current.slice(-49), item]);
      // Only success auto-dismisses; errors and setup notices stay until dismissed.
      if (kind === "success" && !options?.persist) {
        window.setTimeout(() => dismiss(id), 4800);
      }
    },
    [dismiss]
  );

  const copy = (item: Toast) => {
    const text = [item.title, item.message, item.details].filter(Boolean).join("\n");
    if (navigator.clipboard) navigator.clipboard.writeText(text);
  };

  const value = useMemo(() => ({ toast, dismiss, log, clearLog }), [toast, dismiss, log, clearLog]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed right-5 top-[76px] z-[10000] flex w-[min(92vw,400px)] flex-col gap-2.5">
        {toasts.map((item) => {
          const Icon = ICONS[item.kind];
          return (
            <div
              key={item.id}
              role={item.kind === "error" ? "alert" : "status"}
              className="pointer-events-auto flex items-start gap-3 rounded-2xl border border-white/10 bg-[#0b1015]/95 p-3.5 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.95)] backdrop-blur-xl [animation:rise_0.35s_cubic-bezier(0.22,1,0.36,1)_both]"
            >
              <span className={cn("mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl border", TONES[item.kind])}>
                <Icon size={16} />
              </span>
              <div className="min-w-0 flex-1">
                {item.title && (
                  <div className="font-khmer text-[14px] font-semibold text-white">{item.title}</div>
                )}
                <div className="font-khmer text-[13px] leading-relaxed text-white/70">
                  {item.message}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {item.action && (
                    <button
                      onClick={() => {
                        item.action?.onClick();
                        dismiss(item.id);
                      }}
                      className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 font-khmer text-[12.5px] text-emerald-200 transition hover:bg-emerald-400/20"
                    >
                      {item.action.label}
                    </button>
                  )}
                  {item.details && (
                    <button
                      onClick={() => copy(item)}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 font-khmer text-[11.5px] text-white/45 transition hover:text-white"
                    >
                      <Copy size={11} />
                      ចម្លងព័ត៌មាន
                    </button>
                  )}
                </div>
              </div>
              <button
                onClick={() => dismiss(item.id)}
                aria-label="បិទ"
                className="rounded-lg p-1 text-white/35 transition hover:bg-white/10 hover:text-white"
              >
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used within ToastProvider");
  return context;
}
