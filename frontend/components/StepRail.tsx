"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

const STEPS = ["បង្កើត", "ដំណើរការ", "សំឡេង", "Editor", "នាំចេញ"];

export function StepRail({ active }: { active: number }) {
  return (
    <div className="no-scrollbar mb-6 overflow-x-auto">
      <div className="flex min-w-max items-center gap-1.5">
        {STEPS.map((step, index) => {
          const done = index < active;
          const current = index === active;
          return (
            <div key={step} className="flex items-center gap-1.5">
              <div
                className={cn(
                  "flex items-center gap-2 rounded-full border px-3 py-1.5 transition-all",
                  current
                    ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                    : done
                      ? "border-white/10 bg-white/[0.04] text-white/55"
                      : "border-white/[0.06] bg-transparent text-white/25"
                )}
              >
                <span
                  className={cn(
                    "grid h-4 w-4 place-items-center rounded-full text-[8px] font-semibold",
                    current
                      ? "bg-emerald-400 text-emerald-950"
                      : done
                        ? "bg-white/15 text-white/70"
                        : "border border-white/15 text-white/35"
                  )}
                >
                  {done ? <Check size={9} strokeWidth={3} /> : index + 1}
                </span>
                <span className="font-khmer text-[10.5px]">{step}</span>
              </div>
              {index < STEPS.length - 1 && (
                <span
                  className={cn(
                    "h-px w-5 rounded-full sm:w-8",
                    index < active ? "bg-emerald-400/35" : "bg-white/10"
                  )}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
