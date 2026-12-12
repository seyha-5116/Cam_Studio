"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  FolderOpen,
  Home,
  Menu,
  Plus,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";
import { Logo } from "./Logo";
import { api } from "@/lib/api";
import type { Health } from "@/lib/types";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/", label: "ផ្ទះ", icon: Home },
  { href: "/projects", label: "គម្រោង", icon: FolderOpen },
  { href: "/settings", label: "ការកំណត់", icon: Settings },
];

function engineState(health: Health | null, offline: boolean) {
  if (offline) {
    return { ready: false, label: "API មិនភ្ជាប់", chip: "chip-rose", dot: "bg-rose-400" };
  }
  if (!health) {
    return { ready: false, label: "កំពុងពិនិត្យ", chip: "chip-gold", dot: "bg-amber-400" };
  }
  // ffprobe is optional: media.probe_duration falls back to ffmpeg parsing.
  const core = health.ffmpeg && health.faster_whisper && health.edge_tts;
  if (!core) {
    return { ready: false, label: "ត្រូវការកំណត់", chip: "chip-rose", dot: "bg-rose-400" };
  }
  if (!health.llm_live) {
    return {
      ready: false,
      label: "អាចចាប់ផ្តើម — ត្រូវការ key",
      chip: "chip-gold",
      dot: "bg-amber-400",
    };
  }
  return { ready: true, label: "រួចរាល់", chip: "chip-jade", dot: "bg-emerald-400" };
}

function usePageLabel(pathname: string) {
  if (pathname === "/") return "ផ្ទះ";
  if (pathname.startsWith("/settings")) return "ការកំណត់";
  if (pathname.includes("/editor")) return "កែសម្រួល";
  if (pathname.includes("/casting")) return "ជ្រើសសំឡេង";
  if (pathname.includes("/processing")) return "កំពុងដំណើរការ";
  if (pathname.includes("/export")) return "នាំចេញ";
  if (pathname.startsWith("/projects")) return "គម្រោង";
  return "CamDub Studio";
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "/";
  // v3 step 3: the editor route is full-bleed — it has its own app rail
  // + top bar (EditorAppRail + the page header), so the global sidebar
  // and topbar are bypassed there. Every other page keeps this shell.
  const isEditorRoute = pathname.includes("/editor");
  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);
  const [offline, setOffline] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const setupRef = useRef<HTMLDivElement | null>(null);
  const label = usePageLabel(pathname);
  const engine = engineState(health, offline);

  const loadHealth = async () => {
    try {
      const data = await api.health();
      setHealth(data);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  };

  useEffect(() => {
    setOpen(false);
    setSetupOpen(false);
  }, [pathname]);

  useEffect(() => {
    // The editor rail polls health itself — do not double-poll there.
    if (isEditorRoute) return;
    let alive = true;
    const refreshHealth = async () => {
      try {
        const data = await api.health();
        if (alive) {
          setHealth(data);
          setOffline(false);
        }
      } catch {
        if (alive) setOffline(true);
      }
    };
    void refreshHealth();
    const timer = window.setInterval(() => void refreshHealth(), 12_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [isEditorRoute]);

  const recheck = async () => {
    setChecking(true);
    await loadHealth();
    setChecking(false);
  };

  useEffect(() => {
    if (!setupOpen) return;
    const onPointerDown = (event: MouseEvent | TouchEvent) => {
      if (!setupRef.current?.contains(event.target as Node)) setSetupOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [setupOpen]);

  useEffect(() => {
    if (isEditorRoute) return;
    document.body.style.overflow = open ? "hidden" : "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open, isEditorRoute]);

  // Editor route: bare children (full-bleed editor shell). This return
  // sits AFTER every hook above — hooks must never run conditionally.
  if (isEditorRoute) return <>{children}</>;

  const loadingHealth = !health && !offline;

  const EngineCard = (
    <div className="engine-card rounded-2xl border border-white/8 bg-white/[0.03] p-3.5">
      <div className="flex items-center justify-between">
        <span className="eyebrow text-[11px]">ម៉ាស៊ីន AI</span>
        <span className={cn("chip", engine.chip)}>
          <span className="dot" />
          {engine.label}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        <span className={cn("chip text-[11px]", !health ? "chip-gold" : health.edge_tts ? "chip-jade" : "chip-rose")}>
          សំឡេង {!health ? "…" : health.edge_tts ? "រួច" : "ខ្វះ"}
        </span>
        <span className={cn("chip text-[11px]", !health ? "chip-gold" : health.ffmpeg ? "chip-jade" : "chip-rose")}>
          FFmpeg {!health ? "…" : health.ffmpeg ? "រួច" : "ខ្វះ"}
        </span>
        <span className={cn("chip text-[11px]", !health ? "chip-gold" : health.faster_whisper ? "chip-jade" : "chip-rose")}>
          Whisper {!health ? "…" : health.faster_whisper ? "រួច" : "ខ្វះ"}
        </span>
        <span className={cn("chip text-[11px]", !health ? "chip-gold" : health.llm_live ? "chip-jade" : "chip-rose")}>
          AI {!health ? "…" : health.llm_live ? "រួច" : "ខ្វះ"}
        </span>
      </div>
      <Link
        href="/settings"
        className="mt-3 flex items-center justify-between text-[12px] text-white/45 transition hover:text-emerald-300"
      >
        កំណត់ម៉ាស៊ីន AI
        <ChevronRight size={13} />
      </Link>
    </div>
  );

  const blockers = health?.start_blockers || health?.required_failures || [];
  const SetupCard = loadingHealth ? (
    <div className="mt-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.05] p-3.5">
      <div className="font-khmer text-[12.5px] font-medium text-amber-100">
        កំពុងពិនិត្យស្ថានភាព backend…
      </div>
    </div>
  ) : !offline && engine.ready ? null : (
      <div className="mt-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.05] p-3.5">
        <div className="font-khmer text-[12.5px] font-medium text-amber-100">
          {offline ? "Backend មិនភ្ជាប់" : "ត្រូវការដំឡើងបន្ថែម"}
        </div>
        {offline ? (
          <div className="mt-1.5 font-khmer text-[11.5px] leading-relaxed text-amber-100/60">
            បើក Terminal ក្នុង folder backend រួចរត់៖
            <code className="mt-1 block rounded bg-black/40 px-2 py-1 text-[10.5px] text-emerald-200">
              python -m uvicorn main:app --port 8000
            </code>
          </div>
        ) : (
          <>
            <ul className="mt-1.5 space-y-1 font-khmer text-[11.5px] leading-relaxed text-amber-100/65">
              {blockers.slice(0, 3).map((check) => (
                <li key={check.key}>
                  • {check.label || check.key}: {check.fix_km || check.detail || ""}
                </li>
              ))}
              {!health?.llm_live && (
                <li>• AI key៖ បន្ថែម Gemini/Claude ឬបើក Ollama (បន្តបានរហូតដល់បកប្រែ)</li>
              )}
            </ul>
            <Link
              href="/settings?setup=1"
              className="mt-2.5 inline-flex items-center gap-1 font-khmer text-[11.5px] text-emerald-300/85 transition hover:text-emerald-200"
            >
              បើកការណែនាំ
              <ChevronRight size={12} />
            </Link>
          </>
        )}
      </div>
    );

  const NavLinks = (
    <nav className="flex flex-col gap-1.5">
      {NAV.map((item) => {
        const active =
          item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        const Icon = item.icon;
        return (
          <Link key={item.href} href={item.href} className="nav-item" data-active={active}>
            <span
              className={cn(
                "grid h-8 w-8 place-items-center rounded-lg border border-white/5 bg-white/[0.03] transition",
                active && "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
              )}
            >
              <Icon size={15} />
            </span>
            <span className="flex-1 font-khmer text-[13.5px]">{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="studio-shell relative min-h-screen">
      <aside className="studio-sidebar fixed inset-y-0 left-0 z-40 hidden w-[260px] flex-col border-r px-4 py-5 backdrop-blur-2xl lg:flex">
        <Logo />
        <Link href="/" className="btn btn-primary mt-6 w-full">
          <Plus size={16} />
          គម្រោងថ្មី
        </Link>

        <div className="mt-7 px-1">
          <div className="eyebrow mb-2 px-2 text-[10px] uppercase tracking-[0.16em]">ម៉ឺនុយ</div>
          {NavLinks}
        </div>

        <div className="mt-auto pt-6">
          {EngineCard}
          {SetupCard}
        </div>
        <div className="mt-3 flex items-center justify-between px-1 text-[10px] text-white/25">
          <span>CamDub Studio v3.0</span>
          <span>ស្ទូឌីយោក្នុងម៉ាស៊ីន</span>
        </div>
      </aside>

      <div className="lg:pl-[260px]">
        <header className="studio-topbar sticky top-0 z-30 border-b backdrop-blur-2xl">
          <div className="mx-auto flex h-16 w-full max-w-[1560px] items-center gap-3 px-4 sm:px-6 lg:px-8">
            <button
              onClick={() => setOpen(true)}
              className="btn btn-ghost btn-icon lg:hidden"
              aria-label="បើកម៉ឺនុយ"
            >
              <Menu size={18} />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-[12px]">
              <span className="hidden text-white/40 sm:inline">ការងារ</span>
              <ChevronRight size={13} className="hidden text-white/20 sm:inline" />
              <span className="truncate font-khmer text-white/80">{label}</span>
            </div>
            <div ref={setupRef} className="relative ml-auto flex items-center gap-2">
              <button
                onClick={() => setSetupOpen((value) => !value)}
                className="system-status hidden items-center gap-2 rounded-full border px-3 py-1.5 text-[12px] transition md:flex"
                title={engine.ready ? "ម៉ាស៊ីនរួចរាល់" : "ចុចដើម្បីមើលការណែនាំ និងពិនិត្យឡើងវិញ"}
                aria-expanded={setupOpen}
              >
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    engine.dot,
                    engine.ready && "shadow-[0_0_10px_rgba(52,211,153,0.9)]"
                  )}
                />
                {engine.label}
              </button>
              {setupOpen && (
                <div className="system-popover absolute right-0 top-full z-50 mt-2 w-[min(92vw,380px)] rounded-2xl border p-4 shadow-2xl">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-khmer text-[13px] font-medium text-white/85">
                      ស្ថានភាពម៉ាស៊ីន
                    </span>
                    <button
                      onClick={recheck}
                      disabled={checking}
                      className="btn btn-ghost btn-sm"
                    >
                      <RefreshCw size={12} className={checking ? "animate-spin" : ""} />
                      <span className="font-khmer">ពិនិត្យឡើងវិញ</span>
                    </button>
                  </div>
                  {offline ? (
                    <div className="mt-2 font-khmer text-[12px] leading-relaxed text-amber-100/75">
                      Backend មិនភ្ជាប់។ បើក Terminal ក្នុង folder backend រួចរត់៖
                      <code className="mt-1 block rounded bg-black/40 px-2 py-1 text-[11px] text-emerald-200">
                        python -m uvicorn main:app --port 8000
                      </code>
                    </div>
                  ) : (
                    <>
                      <ul className="mt-2 space-y-1.5 font-khmer text-[12px] leading-relaxed text-white/60">
                        {blockers.length === 0 && health?.llm_live && (
                          <li className="text-emerald-300/85">គ្រប់ធាតុចាំបាច់រួចរាល់។</li>
                        )}
                        {blockers.map((check) => (
                          <li key={check.key}>
                            <span className="text-amber-200/90">{check.label || check.key}</span>
                            {" — "}
                            {check.fix_km || check.detail || ""}
                            {check.fix_cmd && (
                              <code className="mt-0.5 block rounded bg-black/40 px-2 py-1 text-[11px] text-emerald-200">
                                {check.fix_cmd}
                              </code>
                            )}
                          </li>
                        ))}
                        {!health?.llm_live && (
                          <li>
                            <span className="text-amber-200/90">AI key</span>
                            {" — "}បន្ថែម Gemini/Claude ឬបើក Ollama។ ការងារនឹងផ្អាកនៅជំហានបកប្រែ។
                          </li>
                        )}
                      </ul>
                      <Link
                        href="/settings?setup=1"
                        className="mt-3 flex items-center justify-between text-[12px] text-emerald-300/85 transition hover:text-emerald-200"
                      >
                        <span className="font-khmer">បើក Settings សម្រាប់ជំហានលម្អិត</span>
                        <ChevronRight size={13} />
                      </Link>
                    </>
                  )}
                </div>
              )}
              <Link href="/" className="btn btn-soft btn-sm hidden sm:inline-flex">
                <Plus size={14} />
                <span className="font-khmer">បង្កើត</span>
              </Link>
              <div className="grid h-9 w-9 place-items-center rounded-full border border-white/10 bg-gradient-to-br from-emerald-400/20 to-cyan-400/10 text-[11px] font-semibold text-emerald-300">
                CD
              </div>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1560px] px-4 pb-24 pt-6 sm:px-6 lg:px-8 lg:pt-8">
          {children}
        </main>
      </div>

      <div
        className={cn(
          "fixed inset-0 z-50 lg:hidden",
          open ? "pointer-events-auto" : "pointer-events-none"
        )}
        aria-hidden={!open}
      >
        <div
          onClick={() => setOpen(false)}
          className={cn(
            "absolute inset-0 bg-black/60 backdrop-blur-sm transition-opacity duration-300",
            open ? "opacity-100" : "opacity-0"
          )}
        />
        <div
          className={cn(
            "studio-mobile-nav absolute inset-y-0 left-0 w-[290px] border-r p-4 transition-transform duration-300 ease-out",
            open ? "translate-x-0" : "-translate-x-full"
          )}
        >
          <div className="flex items-center justify-between">
            <Logo />
            <button
              onClick={() => setOpen(false)}
              className="btn btn-ghost btn-icon"
              aria-label="បិទម៉ឺនុយ"
            >
              <X size={18} />
            </button>
          </div>
          <Link href="/" className="btn btn-primary mt-6 w-full">
            <Plus size={16} />
            គម្រោងថ្មី
          </Link>
          <div className="mt-6">{NavLinks}</div>
          <div className="mt-6">
            {EngineCard}
            {SetupCard}
          </div>
        </div>
      </div>
    </div>
  );
}
