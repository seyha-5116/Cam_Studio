"use client";

import { usePathname } from "next/navigation";
import { AppShell } from "./AppShell";
import { AuroraBackground } from "./AuroraBackground";
import { ToastProvider } from "./ToastProvider";

export function Providers({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "/";
  // The editor is full-bleed with its own opaque blue-ink shell (v3 step
  // 3) — no aurora gradient behind it.
  const isEditorRoute = pathname.includes("/editor");
  return (
    <ToastProvider>
      {isEditorRoute ? null : <AuroraBackground />}
      <AppShell>{children}</AppShell>
    </ToastProvider>
  );
}
