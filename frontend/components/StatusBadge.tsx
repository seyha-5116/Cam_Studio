import { cn, statusLabel, statusTone } from "@/lib/utils";

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <span className={cn("chip", statusTone(status), className)}>
      <span className={cn("dot", status === "processing" && "animate-pulse")} />
      {statusLabel(status)}
    </span>
  );
}
