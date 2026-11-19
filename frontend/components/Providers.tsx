"use client";

import { AppShell } from "./AppShell";
import { AuroraBackground } from "./AuroraBackground";
import { ToastProvider } from "./ToastProvider";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <AuroraBackground />
      <AppShell>{children}</AppShell>
    </ToastProvider>
  );
}
