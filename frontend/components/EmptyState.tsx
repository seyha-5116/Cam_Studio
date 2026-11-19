import { Inbox } from "lucide-react";
import { cn } from "@/lib/utils";

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ElementType;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/10 bg-white/[0.02] px-6 py-14 text-center",
        className
      )}
    >
      <div className="grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.06] to-transparent text-white/40">
        <Icon size={22} />
      </div>
      <h3 className="mt-4 font-khmer text-[15px] font-medium text-white/80">{title}</h3>
      {description && (
        <p className="mt-1 max-w-sm font-khmer text-[12.5px] leading-relaxed text-white/35">
          {description}
        </p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
