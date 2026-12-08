"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { AlignCenter, AlignLeft, AlignRight, Aperture, BookmarkPlus, ChevronDown, Clock3, CircleDollarSign, Flame, Heart, Layers3, Leaf, Move, Orbit, Palette, Play, Rainbow, RotateCcw, Snowflake, Sparkles, Square, Undo2, Waves, Zap, Redo2, Trash2, type LucideIcon } from "lucide-react";
import type { CreatorAnimation, EditorDesign } from "@/lib/editorDesign";
import { clampCreatorPosition, creatorPositionBounds, CREATOR_ANIMATIONS } from "@/lib/editorDesign";
import { useToast } from "@/components/ToastProvider";
import { KHMER_FONTS } from "./khmerFonts";
import { cn } from "@/lib/utils";

const TABS = [
  { id: "content", label: "មាតិកា", en: "Content", Icon: Layers3 },
  { id: "position", label: "ទីតាំង", en: "Position", Icon: Move },
  { id: "background", label: "ផ្ទៃខាងក្រោយ", en: "Background", Icon: Palette },
  { id: "border", label: "ស៊ុម", en: "Border", Icon: Square },
  { id: "animation", label: "ចលនា", en: "Animation", Icon: Sparkles },
  { id: "timing", label: "ពេលវេលា", en: "Timing", Icon: Clock3 },
  { id: "presets", label: "គំរូ", en: "Presets", Icon: BookmarkPlus },
] as const;

type TabId = (typeof TABS)[number]["id"];
type SavedPreset = { id: string; name: string; values: Partial<EditorDesign> };
const ANIMATION_ICONS: Record<CreatorAnimation, LucideIcon> = {
  aurora: Sparkles,
  cyber: Zap,
  fire: Flame,
  gold: CircleDollarSign,
  rose: Heart,
  ocean: Waves,
  violet: Orbit,
  lime: Leaf,
  rainbow: Rainbow,
  ice: Snowflake,
  prism: Aperture,
};

const PRESETS: SavedPreset[] = [
  { id: "sponsor-glass", name: "Sponsor Glass", values: { creatorMode: "logo_text", creatorBackgroundStyle: "glass", creatorOpacity: 55, creatorAnimation: "aurora", creatorX: 70, creatorY: 78, creatorBorderEnabled: true } },
  { id: "neon-runner", name: "Neon Runner", values: { creatorMode: "logo_text", creatorBackgroundStyle: "black", creatorOpacity: 82, creatorAnimation: "cyber", creatorBorderColor: "#22d3ee", creatorX: 70, creatorY: 78, creatorBorderEnabled: true } },
  { id: "gold-premium", name: "Gold Premium", values: { creatorMode: "logo_text", creatorBackgroundStyle: "black", creatorOpacity: 86, creatorAnimation: "gold", creatorBorderColor: "#fbbf24", creatorX: 70, creatorY: 78 } },
  { id: "clean-white", name: "Clean White", values: { creatorBackgroundStyle: "white", creatorBackground: "#ffffff", creatorTextColor: "#101820", creatorOpacity: 96, creatorAnimation: "ice", creatorX: 70, creatorY: 78 } },
  { id: "capcut-pop", name: "CapCut Pop", values: { creatorBackgroundStyle: "none", creatorOpacity: 82, creatorAnimation: "fire", creatorAnimationSpeed: 1.5, creatorTextSize: 24, creatorBorderEnabled: false, creatorX: 50, creatorY: 50 } },
  { id: "cyber-glitch", name: "Cyber Glitch", values: { creatorBackgroundStyle: "black", creatorOpacity: 88, creatorAnimation: "violet", creatorAnimationSpeed: 1.6, creatorBorderColor: "#a78bfa", creatorX: 70, creatorY: 78 } },
  { id: "minimal-logo", name: "Minimal Logo", values: { creatorMode: "logo", creatorBackgroundStyle: "none", creatorOpacity: 90, creatorAnimation: "aurora", creatorBorderEnabled: false, creatorX: 72, creatorY: 80 } },
  { id: "rainbow-border", name: "Rainbow Border", values: { creatorMode: "logo_text", creatorBackgroundStyle: "none", creatorOpacity: 90, creatorAnimation: "rainbow", creatorBorderEnabled: true, creatorBorderStyle: "gradient", creatorX: 70, creatorY: 78 } },
  { id: "prism-sponsor", name: "Prism Sponsor", values: { creatorMode: "logo_text", creatorBackgroundStyle: "glass", creatorOpacity: 92, creatorAnimation: "prism", creatorBorderEnabled: true, creatorBorderStyle: "gradient", creatorBorderColor: "#a78bfa", creatorBadgeWidth: 58, creatorBadgeHeight: 12, creatorX: 50, creatorY: 80 } },
];

const POSITION_PRESETS = [
  { name: "កំពូលឆ្វេង", x: 28, y: 10 }, { name: "កំពូលកណ្ដាល", x: 50, y: 10 }, { name: "កំពូលស្ដាំ", x: 72, y: 10 },
  { name: "កណ្ដាលឆ្វេង", x: 28, y: 50 }, { name: "កណ្ដាល", x: 50, y: 50 }, { name: "កណ្ដាលស្ដាំ", x: 72, y: 50 },
  { name: "ក្រោមឆ្វេង", x: 28, y: 78 }, { name: "ក្រោមកណ្ដាល", x: 50, y: 78 }, { name: "ក្រោមស្ដាំ", x: 72, y: 78 },
];

const BG_STYLES = [
  { id: "none", label: "គ្មាន", color: "#141a1f" },
  { id: "glass", label: "កញ្ចក់", color: "#18302e" },
  { id: "black", label: "ខ្មៅ", color: "#000000" },
  { id: "white", label: "ស", color: "#ffffff" },
  { id: "custom", label: "ពណ៌ផ្ទាល់ខ្លួន", color: "#0b1720" },
  { id: "gradient", label: "ពណ៌ជម្រាល", color: "linear-gradient(135deg,#102c33,#26183c)" },
] as const;

const localPresetKey = (projectId: string) => `khmerdub:credit-presets:${projectId}`;

export function CreditOverlayStudio({ projectId, design, onChange, onPreviewEffect }: {
  projectId: string;
  design: EditorDesign;
  onChange: (patch: Partial<EditorDesign>) => void;
  /** Called with the credit start time when the user previews the effect.
   *  The caller (editor page) seeks the stage video; when absent, preview
   *  is a graceful no-op — never query the document for the first video. */
  onPreviewEffect?: (startSeconds: number) => void;
}) {
  const { toast } = useToast();
  const [tab, setTab] = useState<TabId>("content");
  const [open, setOpen] = useState(true);
  const [savedPresets, setSavedPresets] = useState<SavedPreset[]>([]);
  const [selectedCustom, setSelectedCustom] = useState<string | null>(null);
  const [presetName, setPresetName] = useState("");
  const undoStack = useRef<EditorDesign[]>([]);
  const redoStack = useRef<EditorDesign[]>([]);
  // Undo/redo availability lives in state so the buttons re-render when
  // the stacks change (refs alone never trigger a render).
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const syncStackState = () => {
    setCanUndo(undoStack.current.length > 0);
    setCanRedo(redoStack.current.length > 0);
  };

  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(localPresetKey(projectId)) || "[]");
      if (Array.isArray(parsed)) setSavedPresets(parsed.filter((item) => item && typeof item.name === "string" && item.values && typeof item.values === "object"));
    } catch { setSavedPresets([]); }
  }, [projectId]);

  const apply = (patch: Partial<EditorDesign>) => {
    undoStack.current.push(design);
    if (undoStack.current.length > 30) undoStack.current.shift();
    redoStack.current = [];
    syncStackState();
    onChange(patch);
  };
  const undo = () => {
    const previous = undoStack.current.pop();
    if (!previous) return;
    redoStack.current.push(design);
    syncStackState();
    onChange(previous);
  };
  const redo = () => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push(design);
    syncStackState();
    onChange(next);
  };
  const savePreset = () => {
    const name = presetName.trim();
    if (!name) {
      toast("error", "សូមដាក់ឈ្មោះ Preset ជាមុនសិន");
      return;
    }
    const item = { id: `custom-${Date.now()}`, name: name.slice(0, 32), values: { ...design, logoData: "" } };
    const next = [...savedPresets, item];
    setSavedPresets(next);
    setSelectedCustom(item.id);
    setPresetName("");
    try { localStorage.setItem(localPresetKey(projectId), JSON.stringify(next)); } catch { /* storage may be full */ }
    toast("success", `បានរក្សាទុក Preset “${item.name}”`);
  };
  const removePreset = () => {
    if (!selectedCustom) return;
    const next = savedPresets.filter((item) => item.id !== selectedCustom);
    setSavedPresets(next);
    setSelectedCustom(null);
    try { localStorage.setItem(localPresetKey(projectId), JSON.stringify(next)); } catch { /* ignore storage failure */ }
  };
  const setPosition = (x: number, y: number) => apply({ ...clampCreatorPosition(x, y, design), creatorPosition: y < 50 ? "top" : "bottom" });
  const setBadgeSize = (patch: Partial<Pick<EditorDesign, "creatorBadgeWidth" | "creatorBadgeHeight">>) => {
    const next = { ...design, ...patch };
    apply({ ...patch, ...clampCreatorPosition(design.creatorX, design.creatorY, next) });
  };

  // F28: distinct live preview of the selected border style, using the
  // same mapping as the stage badge (VideoStage CreatorMark): "double"
  // renders a real CSS double border, "gradient" renders a colour-
  // gradient border via border-image — neither falls through to "solid"
  // any more. The picker options are kept (not removed).
  const borderPreviewStyle: CSSProperties =
    design.creatorBorderStyle === "gradient"
      ? {
          borderWidth: `${Math.max(2, design.creatorBorderWidth)}px`,
          borderStyle: "solid",
          borderImageSource:
            "linear-gradient(90deg, #22d3ee, #a78bfa, #f472b6, #fbbf24, #22d3ee)",
          borderImageSlice: 1,
        }
      : design.creatorBorderStyle === "double"
        ? {
            borderWidth: `${Math.max(3, design.creatorBorderWidth)}px`,
            borderStyle: "double",
            borderColor: design.creatorBorderColor,
          }
        : design.creatorBorderStyle === "dashed"
          ? {
              borderWidth: `${Math.max(1, design.creatorBorderWidth)}px`,
              borderStyle: "dashed",
              borderColor: design.creatorBorderColor,
            }
          : design.creatorBorderStyle === "none"
            ? { borderWidth: 0 }
            : {
                borderWidth: `${Math.max(1, design.creatorBorderWidth)}px`,
                borderStyle: "solid",
                borderColor: design.creatorBorderColor,
              };

  return (
    <section className="mt-4 overflow-hidden rounded-2xl border border-white/[0.07] bg-gradient-to-br from-white/[0.035] to-transparent">
      <div className="flex flex-wrap items-center gap-2 px-3 py-3">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-cyan-300/15 bg-cyan-300/[0.07] text-cyan-200"><Sparkles size={15} /></span>
        <div className="min-w-[9rem] flex-1">
          <div className="font-khmer text-sm font-semibold leading-snug text-white/80">ស្លាកក្រេឌីត Animation / Credit Studio</div>
          <div className="text-xs text-white/60">Sponsor overlay · live preview · per-project settings</div>
        </div>
        {/* Action buttons grouped so they wrap to the next line as one unit
            instead of squeezing the title block one button at a time. */}
        <div className="flex shrink-0 items-center gap-1.5">
        <button onClick={undo} disabled={!canUndo} title="Undo" aria-label="Undo" className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.07] text-white/60 hover:text-white disabled:opacity-25"><Undo2 size={14} /></button>
        <button onClick={redo} disabled={!canRedo} title="Redo" aria-label="Redo" className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.07] text-white/60 hover:text-white disabled:opacity-25"><Redo2 size={14} /></button>
        <button onClick={() => apply({ showLogo: true, creatorMode: "logo_text", creatorLogoSize: 1, creatorLogoShape: "circle", creatorLogoPosition: "left", creatorX: 70, creatorY: 81, creatorPosition: "bottom", creatorBackgroundStyle: "glass", creatorBackground: "#05080c", creatorOpacity: 72, creatorTextColor: "#ffffff", creatorTextSize: 22, creatorFont: "Noto Sans Khmer", creatorLetterSpacing: 0, creatorOutline: false, creatorOutlineColor: "#000000", creatorBorderEnabled: true, creatorBorderStyle: "solid", creatorBorderColor: "#22d3ee", creatorBorderWidth: 2, creatorAnimation: "aurora", creatorAnimationSpeed: 1, creatorDirection: "cw", creatorTailLength: 1, creatorGlow: 60, creatorSafeZone: false, creatorTimingMode: "whole", creatorStart: 0, creatorEnd: null })} className="flex h-8 items-center gap-1 rounded-lg border border-white/[0.07] px-2 text-xs text-white/60 hover:text-white"><RotateCcw size={11} /> Reset credit</button>
        <button onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label="Toggle credit studio" className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.07] text-white/60 transition hover:text-white"><ChevronDown size={14} className={cn("transition-transform", !open && "-rotate-90")} /></button>
        </div>
      </div>

      {open && <>
      <div className="flex overflow-x-auto border-b border-white/[0.06] px-2 [scrollbar-width:thin]" role="tablist" aria-label="Credit overlay settings">
        {TABS.map(({ id, label, en, Icon }) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cn("flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-xs transition", tab === id ? "border-cyan-300 text-cyan-100" : "border-transparent text-white/60 hover:text-white/80")}>
            <Icon size={12} /><span className="font-khmer">{label}</span><span className="text-[10px] opacity-55">{en}</span>
          </button>
        ))}
      </div>

      <div className="min-h-[156px] p-3">
        {tab === "content" && <div className="grid gap-4">
          <div>
            <div className="mb-2 text-xs text-white/60">របៀបបង្ហាញ / Content mode</div>
            <div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1">
              {([{ id: "text", label: "អក្សរ" }, { id: "logo", label: "Logo" }, { id: "logo_text", label: "Logo + អក្សរ" }] as const).map((mode) => <button key={mode.id} onClick={() => apply({ creatorMode: mode.id, showLogo: true })} className={cn("rounded-lg px-2 py-2 text-xs transition", design.creatorMode === mode.id ? "bg-cyan-300/15 text-cyan-100" : "text-white/45 hover:text-white")}>{mode.label}</button>)}
            </div>
            <div className="mt-3 grid gap-3">
              <label className="text-xs text-white/60">Logo size · {Math.round(design.creatorLogoSize * 100)}%<input className="mt-2 w-full accent-cyan-300" type="range" min="50" max="150" step="5" value={design.creatorLogoSize * 100} onChange={(e) => apply({ creatorLogoSize: Number(e.target.value) / 100 })} /></label>
              <label className="text-xs text-white/60">Logo shape<select className="select mt-1.5 text-xs" value={design.creatorLogoShape} onChange={(e) => apply({ creatorLogoShape: e.target.value as EditorDesign["creatorLogoShape"] })}><option value="original">Original</option><option value="circle">Circle</option><option value="rounded">Rounded square</option></select></label>
              <label className="text-xs text-white/60">Logo position<select className="select mt-1.5 text-xs" value={design.creatorLogoPosition} onChange={(e) => apply({ creatorLogoPosition: e.target.value as EditorDesign["creatorLogoPosition"] })}><option value="left">Left of text</option><option value="right">Right of text</option><option value="top">Above text</option></select></label>
            </div>
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-black/20 p-3 text-xs leading-relaxed text-white/60">
            <div className="mb-1 font-khmer text-white/70">កែអត្ថបទ និងប្តូររូប Logo</div>
            <p>ប្រើប្រអប់ឈ្មោះ និងប៊ូតុងបន្ថែម Logo ខាងលើ។ អាចប្រើអក្សរខ្មែរ និង English រហូតដល់ 120 តួ ឬពីរបន្ទាត់។</p>
            <p className="mt-2 text-cyan-100/60">អត្ថបទ និង Logo នឹងបង្ហាញក្នុងទីតាំងដែលបានជ្រើស និងនាំចេញជាមួយវីដេអូ។</p>
          </div>
        </div>}

        {tab === "position" && <div className="grid gap-4">
          <div className="rounded-xl border border-white/[0.07] bg-black/15 p-3">
            <div className="mb-2 flex items-center justify-between text-xs text-white/60"><span>Video placement</span><span>{design.creatorX.toFixed(0)}% · {design.creatorY.toFixed(0)}%</span></div>
            <div className="grid grid-cols-3 gap-1.5">{POSITION_PRESETS.map((point) => { const current = clampCreatorPosition(point.x, point.y, design); const selected = Math.abs(design.creatorX - current.creatorX) < 1 && Math.abs(design.creatorY - current.creatorY) < 1; return <button key={`${point.x}-${point.y}`} title={point.name} aria-label={point.name} onClick={() => setPosition(point.x, point.y)} className={cn("aspect-square rounded-lg border transition", selected ? "border-cyan-300/45 bg-cyan-300/15" : "border-white/[0.08] bg-black/20 hover:border-white/25")}><span className="mx-auto block h-2 w-2 rounded-full bg-cyan-200 shadow-[0_0_10px_#22d3ee]" /></button>; })}</div>
            <div className="mt-3 text-xs text-white/60">Drag the badge in the preview for precise placement.</div>
          </div>
          <div className="space-y-3">
            <div className="grid gap-3 rounded-xl border border-white/[0.07] bg-black/15 p-3">
              <label className="text-xs text-white/60">Horizontal · {design.creatorX.toFixed(1)}%<input className="mt-2 w-full accent-cyan-300" type="range" min={creatorPositionBounds(design).xMin} max={creatorPositionBounds(design).xMax} step="0.5" value={design.creatorX} onChange={(e) => setPosition(Number(e.target.value), design.creatorY)} /></label>
              <label className="text-xs text-white/60">Vertical · {design.creatorY.toFixed(1)}%<input className="mt-2 w-full accent-cyan-300" type="range" min={creatorPositionBounds(design).yMin} max={creatorPositionBounds(design).yMax} step="0.5" value={design.creatorY} onChange={(e) => setPosition(design.creatorX, Number(e.target.value))} /></label>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-black/15 p-3">
              <div className="mb-2 text-xs text-white/60">Credit text alignment</div>
              <div className="grid grid-cols-3 gap-1.5">{([{ value: "left", label: "Left", Icon: AlignLeft }, { value: "center", label: "Center", Icon: AlignCenter }, { value: "right", label: "Right", Icon: AlignRight }] as const).map(({ value, label, Icon }) => <button key={value} type="button" aria-pressed={design.creatorTextAlign === value} onClick={() => apply({ creatorTextAlign: value })} className={cn("flex min-w-0 items-center justify-center gap-1 rounded-lg border px-1 py-2 text-[11px] transition", design.creatorTextAlign === value ? "border-cyan-300/35 bg-cyan-300/10 text-cyan-100" : "border-white/[0.07] text-white/45 hover:text-white/75")}><Icon size={12} className="shrink-0" /><span className="min-w-0 truncate">{label}</span></button>)}</div>
            </div>
            <label className="flex items-center gap-2 rounded-xl border border-white/[0.07] bg-black/15 p-3 text-xs text-white/60"><input type="checkbox" checked={design.creatorSafeZone} onChange={(e) => { const next = { ...design, creatorSafeZone: e.target.checked }; apply({ creatorSafeZone: e.target.checked, ...clampCreatorPosition(design.creatorX, design.creatorY, next) }); }} className="accent-cyan-300" /> Keep credit inside social-safe area</label>
          </div>
        </div>}

        {tab === "background" && <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">{BG_STYLES.map((style) => <button key={style.id} onClick={() => apply({ creatorBackgroundStyle: style.id, ...(style.id === "black" ? { creatorBackground: "#000000", creatorTextColor: "#ffffff", creatorOpacity: 88 } : style.id === "white" ? { creatorBackground: "#ffffff", creatorTextColor: "#101820", creatorOpacity: 96 } : {}) })} className={cn("rounded-xl border p-2 text-left transition", design.creatorBackgroundStyle === style.id ? "border-cyan-300/40 bg-cyan-300/[0.08]" : "border-white/[0.07] bg-black/20 hover:border-white/20")}><span className="mb-1.5 block h-7 rounded-md border border-white/10" style={{ background: style.color }} /><span className="text-xs text-white/60">{style.label}</span></button>)}</div>
          <div className="grid gap-3"><label className="text-xs text-white/60">Opacity · {design.creatorOpacity}%<input className="mt-2 w-full accent-cyan-300" type="range" min="0" max="100" step="5" value={design.creatorOpacity} onChange={(e) => apply({ creatorOpacity: Number(e.target.value) })} /></label><label className="text-xs text-white/60">Background color<span className="mt-1 flex h-9 items-center gap-2 rounded-lg border border-white/[0.08] bg-black/20 px-2"><input type="color" value={design.creatorBackground} onChange={(e) => apply({ creatorBackground: e.target.value, creatorBackgroundStyle: "custom" })} className="h-6 w-8 bg-transparent" /><span className="font-mono">{design.creatorBackground}</span></span></label><label className="text-xs text-white/60">Credit text color<span className="mt-1 flex h-9 items-center gap-2 rounded-lg border border-white/[0.08] bg-black/20 px-2"><input type="color" value={design.creatorTextColor} onChange={(e) => apply({ creatorTextColor: e.target.value })} className="h-6 w-8 bg-transparent" /><span className="font-mono">{design.creatorTextColor}</span></span></label></div>
        </div>}

        {tab === "border" && <div className="grid gap-4">
          <div className="space-y-3 rounded-xl border border-white/[0.07] bg-black/15 p-3">
            <div className="text-xs font-medium text-white/70">Badge frame</div>
            <label className="flex items-center gap-2 text-xs text-white/65"><input type="checkbox" checked={design.creatorBorderEnabled} onChange={(e) => apply({ creatorBorderEnabled: e.target.checked })} className="accent-cyan-300" /> Animated light border</label>
            <label className="block text-xs text-white/60">Border style<select className="select mt-1.5 text-xs" value={design.creatorBorderStyle} onChange={(e) => apply({ creatorBorderStyle: e.target.value as EditorDesign["creatorBorderStyle"], creatorBorderEnabled: e.target.value !== "none" })}><option value="none">None</option><option value="solid">Solid light runner</option><option value="dashed">Segmented / dashed</option><option value="double">Double light</option><option value="gradient">Gradient / rainbow</option></select></label>
            {/* F28: live preview so "double" and "gradient" are visibly
                distinct from "solid" right here in the picker. */}
            <div className="rounded-lg border border-white/[0.07] bg-black/20 p-2.5">
              <div className="mb-1.5 text-xs text-white/60">មើលជាមុន — ស៊ុមដែលបានជ្រើស</div>
              <div className="flex h-10 items-center justify-center rounded-lg bg-black/40 px-3 font-khmer text-[12px] text-white/75" style={borderPreviewStyle}>
                CamDub Studio
              </div>
            </div>
            <label className="block text-xs text-white/60">Border thickness · {design.creatorBorderWidth}px<input className="mt-2 w-full accent-cyan-300" type="range" min="0" max="8" step="1" value={design.creatorBorderWidth} onChange={(e) => apply({ creatorBorderWidth: Number(e.target.value) })} /></label>
            <label className="block text-xs text-white/60">Badge width · {design.creatorBadgeWidth}%<input className="mt-2 w-full accent-cyan-300" type="range" min="20" max="90" step="1" value={design.creatorBadgeWidth} onChange={(e) => setBadgeSize({ creatorBadgeWidth: Number(e.target.value) })} /></label>
            <label className="block text-xs text-white/60">Badge height · {design.creatorBadgeHeight}%<input className="mt-2 w-full accent-cyan-300" type="range" min="5" max="24" step="1" value={design.creatorBadgeHeight} onChange={(e) => setBadgeSize({ creatorBadgeHeight: Number(e.target.value) })} /></label>
          </div>
          <div className="space-y-3 rounded-xl border border-white/[0.07] bg-black/15 p-3">
            <div className="text-xs font-medium text-white/70">Border appearance</div>
            <label className="text-xs text-white/60">Border highlight color<span className="mt-1 flex h-9 items-center gap-2 rounded-lg border border-white/[0.08] bg-black/20 px-2"><input type="color" value={design.creatorBorderColor} onChange={(e) => apply({ creatorBorderColor: e.target.value })} className="h-6 w-8 bg-transparent" /><span className="font-mono">{design.creatorBorderColor}</span></span></label>
            <label className="block text-xs text-white/60">Glow strength · {design.creatorGlow}%<input className="mt-2 w-full accent-cyan-300" type="range" min="0" max="100" step="5" value={design.creatorGlow} onChange={(e) => apply({ creatorGlow: Number(e.target.value) })} /></label>
            <div className="rounded-lg border border-cyan-300/10 bg-cyan-300/[0.04] p-2 text-xs leading-relaxed text-white/60">Width and height size the whole credit badge. Border thickness controls only the outline.</div>
          </div>
        </div>}

        {tab === "animation" && <div className="space-y-3">
          <div className="grid gap-2">{CREATOR_ANIMATIONS.map((animation) => {
            const Icon = ANIMATION_ICONS[animation.id];
            const selected = design.creatorAnimation === animation.id;
            return <button key={animation.id} type="button" title={animation.effect} aria-pressed={selected} onClick={() => apply({ creatorAnimation: animation.id, creatorTailLength: ({ aurora: 1, cyber: 1, fire: 3, gold: 2, rose: 4, ocean: 3, violet: 1, lime: 1, rainbow: 2, ice: 1, prism: 2 } as Record<CreatorAnimation, number>)[animation.id], creatorDirection: ["gold", "ocean", "lime"].includes(animation.id) ? "ccw" : "cw" })} className="flex min-w-0 items-center gap-2.5 rounded-xl border bg-black/20 px-2.5 py-2 text-left transition hover:-translate-y-px hover:bg-white/[0.035]" style={{ borderColor: selected ? `${animation.colors[0]}99` : "rgba(255,255,255,0.07)", backgroundColor: selected ? `${animation.colors[0]}12` : undefined, boxShadow: selected ? `0 0 18px ${animation.colors[0]}20` : undefined }}>
              <span className={cn("credit-frame credit-style-" + animation.id, "grid h-9 w-10 shrink-0 place-items-center rounded-lg")} style={{ "--credit-bg": "#05080c", "--credit-bg-opacity": "100%", "--credit-a": animation.colors[0], "--credit-b": animation.colors[1], "--credit-speed": `${animation.period}s` } as CSSProperties}><Icon size={15} style={{ color: animation.colors[0], filter: `drop-shadow(0 0 5px ${animation.colors[0]}99)` }} /></span>
              <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium text-white/80">{animation.label}</span><span className="mt-0.5 block truncate text-[10px] text-white/60">{animation.effect}</span></span>
              <span className="shrink-0 text-[10px] uppercase tracking-wide" style={{ color: selected ? animation.colors[0] : "rgba(255,255,255,0.28)" }}>{selected ? "Selected" : "Effect"}</span>
            </button>;
          })}</div>
          <div className="grid gap-3"><label className="text-xs text-white/60">Speed · {design.creatorAnimationSpeed.toFixed(2)}×<input className="mt-2 w-full accent-cyan-300" type="range" min="0.25" max="3" step="0.05" value={design.creatorAnimationSpeed} onChange={(e) => apply({ creatorAnimationSpeed: Number(e.target.value) })} /></label><label className="text-xs text-white/60">Direction<select className="select mt-1.5 text-xs" value={design.creatorDirection} onChange={(e) => apply({ creatorDirection: e.target.value as EditorDesign["creatorDirection"] })}><option value="cw">Clockwise</option><option value="ccw">Counter-clockwise</option></select></label><label className="text-xs text-white/60">Light trail · {design.creatorTailLength}<input className="mt-2 w-full accent-cyan-300" type="range" min="1" max="6" step="1" value={design.creatorTailLength} onChange={(e) => apply({ creatorTailLength: Number(e.target.value) })} /></label></div>
          <div className="grid gap-3"><label className="text-xs text-white/60">Credit text size · {design.creatorTextSize}px<input className="mt-2 w-full accent-cyan-300" type="range" min="10" max="24" step="1" value={design.creatorTextSize} onChange={(e) => apply({ creatorTextSize: Number(e.target.value) })} /></label><label className="text-xs text-white/60">Credit font<select className="select mt-1.5 text-xs" value={design.creatorFont} onChange={(e) => apply({ creatorFont: e.target.value })}>{["Poppins", ...KHMER_FONTS].map((font) => <option key={font}>{font}</option>)}</select></label></div>
          <div className="grid gap-3"><label className="text-xs text-white/60">Letter spacing · {design.creatorLetterSpacing}px<input className="mt-2 w-full accent-cyan-300" type="range" min="-2" max="6" step="0.5" value={design.creatorLetterSpacing} onChange={(e) => apply({ creatorLetterSpacing: Number(e.target.value) })} /></label><label className="flex items-center gap-2 self-center text-xs text-white/60"><input type="checkbox" checked={design.creatorOutline} onChange={(e) => apply({ creatorOutline: e.target.checked })} className="accent-cyan-300" /> Text outline <input aria-label="Credit outline color" type="color" value={design.creatorOutlineColor} onChange={(e) => apply({ creatorOutlineColor: e.target.value })} className="ml-auto h-6 w-8 bg-transparent" /></label></div>
          <button onClick={() => { if (onPreviewEffect) onPreviewEffect(design.creatorStart); }} className="flex min-h-9 items-center gap-2 rounded-lg border border-cyan-300/20 px-3 py-2 text-xs text-cyan-100 hover:bg-cyan-300/10"><Play size={13} /> Preview effect on video</button>
        </div>}

        {tab === "timing" && <div className="space-y-4"><div className="flex gap-2"><button onClick={() => apply({ creatorTimingMode: "whole", creatorStart: 0, creatorEnd: null })} className={cn("rounded-lg border px-3 py-2 text-xs", design.creatorTimingMode === "whole" ? "border-cyan-300/35 bg-cyan-300/10 text-cyan-100" : "border-white/10 text-white/45")}>Whole video</button><button onClick={() => apply({ creatorTimingMode: "range" })} className={cn("rounded-lg border px-3 py-2 text-xs", design.creatorTimingMode === "range" ? "border-cyan-300/35 bg-cyan-300/10 text-cyan-100" : "border-white/10 text-white/45")}>Custom range</button></div>
          {design.creatorTimingMode === "range" && <div className="grid gap-3"><label className="text-xs text-white/60">Start (seconds)<input className="input mt-1.5 text-xs" type="number" min="0" step="0.1" value={design.creatorStart} onChange={(e) => apply({ creatorStart: Math.max(0, Number(e.target.value)) })} /></label><label className="text-xs text-white/60">End (seconds, blank = end)<input className="input mt-1.5 text-xs" type="number" min={design.creatorStart + 0.1} step="0.1" value={design.creatorEnd ?? ""} onChange={(e) => apply({ creatorEnd: e.target.value ? Math.max(design.creatorStart + 0.1, Number(e.target.value)) : null })} /></label></div>}
          <p className="text-xs text-white/60">ចលនាស៊ុមត្រូវបានគណនាតាមពេលវេលាវីដេអូ ហើយនឹងត្រូវបានបញ្ចូលតែក្នុងចន្លោះដែលបានជ្រើស។</p>
        </div>}

        {tab === "presets" && <div className="space-y-3"><div className="grid grid-cols-2 gap-2">{[...PRESETS, ...savedPresets].map((preset) => <button key={preset.id} onClick={() => { apply(preset.values); setSelectedCustom(savedPresets.some((item) => item.id === preset.id) ? preset.id : null); }} className="rounded-xl border border-white/[0.07] bg-black/20 p-3 text-left transition hover:border-cyan-300/25 hover:bg-cyan-300/[0.04]"><span className="block text-xs font-medium text-white/75">{preset.name}</span><span className="mt-1 block text-[10px] text-white/60">{preset.id.startsWith("custom-") ? "My preset" : "Studio preset"}</span></button>)}</div><div className="flex flex-wrap items-center gap-2"><input value={presetName} onChange={(e) => setPresetName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") savePreset(); }} placeholder="ឈ្មោះ Preset ថ្មី" maxLength={32} aria-label="Preset name" className="input w-full text-xs" /><button onClick={savePreset} className="btn btn-ghost btn-sm"><BookmarkPlus size={12} /> Save as my preset</button><button onClick={removePreset} disabled={!selectedCustom} className="btn btn-ghost btn-sm disabled:opacity-30"><Trash2 size={12} /> Delete selected preset</button></div></div>}
      </div>
      </>}
    </section>
  );
}
