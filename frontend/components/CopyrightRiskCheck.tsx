"use client";

import { AlertTriangle, Check, Loader2, RefreshCw, ShieldAlert, ShieldCheck, XCircle } from "lucide-react";
import type { CopyrightCheck } from "@/lib/types";
import { cn } from "@/lib/utils";

const RISK_META = {
  low: {
    label: "ទាប",
    labelEn: "Low risk",
    badge: "border-emerald-400/35 bg-emerald-400/10 text-emerald-300",
    bar: "bg-gradient-to-r from-emerald-400 to-cyan-400",
    icon: ShieldCheck,
    iconColor: "text-emerald-300",
  },
  medium: {
    label: "មធ្យម",
    labelEn: "Medium risk",
    badge: "border-amber-400/35 bg-amber-400/10 text-amber-300",
    bar: "bg-gradient-to-r from-amber-400 to-orange-400",
    icon: ShieldAlert,
    iconColor: "text-amber-300",
  },
  high: {
    label: "ខ្ពស់",
    labelEn: "High risk",
    badge: "border-rose-400/35 bg-rose-400/10 text-rose-300",
    bar: "bg-gradient-to-r from-rose-400 to-red-400",
    icon: ShieldAlert,
    iconColor: "text-rose-300",
  },
} as const;

const STATUS_META = {
  pass: { icon: Check, color: "text-emerald-300", label: "ល្អ" },
  warn: { icon: AlertTriangle, color: "text-amber-300", label: "ប្រុងប្រយ័ត្ន" },
  fail: { icon: XCircle, color: "text-rose-300", label: "ហានិភ័យ" },
} as const;

interface CopyrightRiskCheckProps {
  check: CopyrightCheck | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}

/** Phase 1 — Copyright Risk Check card.
 *
 * Renders only what the backend assessment returns — no fake data, no
 * guessed risk. The check can never guarantee no copyright strike:
 * dubbing does not remove the original owner's copyright on the
 * footage/audio, and the disclaimer below says so in Khmer.
 */
export function CopyrightRiskCheck({ check, loading, error, onRefresh }: CopyrightRiskCheckProps) {
  return (
    <div className="panel p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck size={15} className="text-cyan-300" />
          <span className="font-khmer text-[13px] font-medium text-white/75">
            ពិនិត្យហានិភ័យរក្សាសិទ្ធិ
          </span>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="btn btn-ghost btn-sm"
        >
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          <span className="font-khmer">ពិនិត្យម្តងទៀត</span>
        </button>
      </div>

      {loading && !check && (
        <div className="mt-4 flex items-center gap-2 text-[12px] text-white/50">
          <Loader2 size={14} className="animate-spin" />
          <span className="font-khmer">កំពុងពិនិត្យហានិភ័យរក្សាសិទ្ធិ…</span>
        </div>
      )}

      {error && !check && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-3 py-2.5">
          <AlertTriangle size={13} className="mt-0.5 shrink-0 text-rose-300" />
          <p className="font-khmer text-[12.5px] leading-relaxed text-rose-100/80">{error}</p>
        </div>
      )}

      {check && (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {(() => {
              const meta = RISK_META[check.risk_level];
              const Icon = meta.icon;
              return (
                <>
                  <span className={cn("chip text-[12px]", meta.badge)}>
                    <Icon size={12} className={meta.iconColor} />
                    ហានិភ័យ{meta.label}
                  </span>
                  <span className="text-[11.5px] tabular-nums text-white/40">
                    ពិន្ទុ {check.score}/100 · {meta.labelEn}
                  </span>
                </>
              );
            })()}
          </div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className={cn("h-full rounded-full", RISK_META[check.risk_level].bar)}
              style={{ width: `${Math.max(2, Math.min(100, check.score))}%` }}
            />
          </div>

          <ul className="mt-4 space-y-2">
            {check.checks.map((item) => {
              const meta = STATUS_META[item.status];
              const Icon = meta.icon;
              return (
                <li
                  key={item.id}
                  className="flex items-start gap-2.5 rounded-xl border border-white/[0.06] bg-black/20 px-3 py-2.5"
                >
                  <Icon size={14} className={cn("mt-0.5 shrink-0", meta.color)} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-khmer text-[12.5px] text-white/75">{item.label_km}</span>
                      <span className={cn("shrink-0 font-khmer text-[11px]", meta.color)}>{meta.label}</span>
                    </div>
                    <p className="mt-0.5 font-khmer text-[12px] leading-relaxed text-white/45">
                      {item.detail_km}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>

          {check.reasons_km.length > 0 && (
            <div className="mt-3">
              <div className="font-khmer text-[11.5px] text-white/40">ហេតុផល៖</div>
              <ul className="mt-1 space-y-0.5">
                {check.reasons_km.map((reason) => (
                  <li key={reason} className="font-khmer text-[12px] leading-relaxed text-white/60">
                    • {reason}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {check.guidance_km.length > 0 && (
            <div className="mt-3">
              <div className="font-khmer text-[11.5px] text-white/40">គួរធ្វើអ្វី៖</div>
              <ul className="mt-1 space-y-0.5">
                {check.guidance_km.map((tip) => (
                  <li key={tip} className="font-khmer text-[12px] leading-relaxed text-white/60">
                    • {tip}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] px-3 py-2.5">
            <p className="font-khmer text-[12px] leading-relaxed text-amber-100/80">
              {check.disclaimer_km}
            </p>
          </div>
        </>
      )}
    </div>
  );
}
