import { AudioLines } from "lucide-react";
import { cn } from "@/lib/utils";

export function Logo({ compact = false, className }: { compact?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <div className="relative grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-emerald-300 via-emerald-400 to-cyan-400 text-ink-950 shadow-[0_12px_30px_-12px_rgba(52,211,153,0.9)]">
        <div className="absolute inset-0 rounded-2xl bg-gradient-to-br from-white/40 to-transparent opacity-40" />
        <AudioLines size={19} strokeWidth={2.4} className="relative" />
      </div>
      {!compact && (
        <div className="leading-tight">
          <div className="text-[15px] font-semibold tracking-tight text-white">CamDub Studio</div>
          <div className="text-[9px] font-medium uppercase tracking-[0.24em] text-faint">
            AI Dubbing Studio
          </div>
        </div>
      )}
    </div>
  );
}
