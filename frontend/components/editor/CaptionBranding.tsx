"use client";

import { ImagePlus, Type } from "lucide-react";
import type { ChangeEvent } from "react";
import type { EditorDesign } from "@/lib/editorDesign";
import { CreditOverlayStudio } from "@/components/editor/CreditOverlayStudio";
import { useToast } from "@/components/ToastProvider";
import { KHMER_FONTS } from "./khmerFonts";
import { cn } from "@/lib/utils";

const MAX_LOGO_BYTES = 1024 * 1024;

export function CaptionBranding({
  projectId,
  design,
  onChange,
  onPreviewEffect,
}: {
  projectId: string;
  design: EditorDesign;
  onChange: (patch: Partial<EditorDesign>) => void;
  /** Forwarded to CreditOverlayStudio: seeks the stage video to preview the credit effect. */
  onPreviewEffect?: (startSeconds: number) => void;
}) {
  const { toast } = useToast();
  const processLogo = async (file: File) => {
    if (file.size > MAX_LOGO_BYTES) {
      toast("error", "រូប Logo ធំពេក។ សូមជ្រើសរូបដែលមានទំហំតិចជាង 1 MB។");
      return;
    }
    const useLogo = (logoData: string) => onChange({
      logoData,
      showLogo: true,
      creatorMode: design.credit.trim() ? "logo_text" : design.creatorMode === "text" ? "logo_text" : design.creatorMode,
      creatorTimingMode: "whole",
      creatorStart: 0,
      creatorEnd: null,
      creatorOpacity: design.creatorOpacity < 30 ? 72 : design.creatorOpacity,
    });
    if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".svg")) {
      try {
        const documentSvg = new DOMParser().parseFromString(await file.text(), "image/svg+xml");
        if (documentSvg.querySelector("parsererror") || documentSvg.documentElement.localName !== "svg") throw new Error("invalid svg");
        documentSvg.querySelectorAll("script,foreignObject,style,iframe,object,embed").forEach((node) => node.remove());
        documentSvg.querySelectorAll("*").forEach((node) => Array.from(node.attributes).forEach((attribute) => {
          const name = attribute.name.toLowerCase();
          const value = attribute.value.trim();
          if (name.startsWith("on") || ((name === "href" || name.endsWith(":href")) && !value.startsWith("#")) || ((name === "style" || name === "fill" || name === "stroke") && /url\((?!\s*#)/i.test(value))) node.removeAttribute(attribute.name);
        }));
        const svgBlob = new Blob([new XMLSerializer().serializeToString(documentSvg)], { type: "image/svg+xml" });
        const objectUrl = URL.createObjectURL(svgBlob);
        const image = new Image();
        image.onload = () => {
          const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
          URL.revokeObjectURL(objectUrl);
          const pngData = canvas.toDataURL("image/png");
          if (pngData.length > MAX_LOGO_BYTES * 1.4) { toast("error", "Logo ក្រោយបម្លែងមានទំហំធំពេក។ សូមប្រើរូប SVG សាមញ្ញជាងនេះ។"); return; }
          useLogo(pngData);
        };
        image.onerror = () => { URL.revokeObjectURL(objectUrl); toast("error", "មិនអាចអាន SVG Logo នេះបានទេ។"); };
        image.src = objectUrl;
        return;
      } catch { toast("error", "SVG មិនត្រឹមត្រូវ ឬមិនអាចបម្លែងបានទេ។"); return; }
    }
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      toast("error", "សូមជ្រើស PNG, JPG, WebP ឬ SVG សម្រាប់ Logo។");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => useLogo(String(reader.result || ""));
    reader.readAsDataURL(file);
  };

  const chooseLogo = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void processLogo(file);
    event.target.value = "";
  };

  const showCreditOverlay = () => {
    const hasLogo = Boolean(design.logoData);
    const hasCredit = Boolean(design.credit.trim());
    onChange({
      showLogo: true,
      creatorMode: hasLogo && hasCredit ? "logo_text" : hasLogo ? "logo" : "text",
      creatorTimingMode: "whole",
      creatorStart: 0,
      creatorEnd: null,
      creatorOpacity: design.creatorOpacity < 30 ? 72 : design.creatorOpacity,
    });
  };

  const hideCreditOverlay = () => onChange({ showLogo: false });

  const updateCredit = (credit: string) => {
    const hasCredit = Boolean(credit.trim());
    const newlyVisible = !design.showLogo && (hasCredit || Boolean(design.logoData));
    onChange({
      credit,
      creatorMode: design.logoData ? (hasCredit ? "logo_text" : "logo") : "text",
      showLogo: design.showLogo || hasCredit || Boolean(design.logoData),
      ...(newlyVisible ? {
        creatorTimingMode: "whole" as const,
        creatorStart: 0,
        creatorEnd: null,
        creatorOpacity: design.creatorOpacity < 30 ? 72 : design.creatorOpacity,
      } : {}),
    });
  };

  return (
    <section className="panel mb-4 p-4">
      {/* Header stacks vertically: the old flex-wrap row squeezed the title
          into a ~90px column next to the icon and the autosave chip. */}
      <div className="flex items-start gap-2.5">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-cyan-300/20 bg-cyan-300/[0.07] text-cyan-200"><Type size={16} /></div>
        <div className="min-w-0 flex-1">
          <h2 className="font-khmer text-sm font-semibold leading-snug text-white/85">រចនាអក្សររត់ និងស្លាកអ្នកបង្កើត</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-white/60">កែអត្ថបទខ្មែរតាមសំឡេងនិយាយ ហើយមើលលទ្ធផលផ្ទាល់ក្នុងវីដេអូ។</p>
        </div>
      </div>
      <span className="chip chip-jade mt-2.5 inline-flex text-xs">រក្សាទុកស្វ័យប្រវត្តិ</span>

      {/* Single-column stack: the old sm:2-col / lg:4-col grid used VIEWPORT
          breakpoints inside a ~300px sidebar, so at a 1920px window each
          control was crushed into a ~60px column (slider, colour and
          position clipped). One full-width control per row can never clip. */}
      <div className="mt-4 grid gap-3">
        <label className="space-y-1.5">
          <span className="text-xs text-white/60">ពុម្ពអក្សរខ្មែរ</span>
          <select className="select text-sm" value={design.captionFont} onChange={(e) => onChange({ captionFont: e.target.value })}>
            {KHMER_FONTS.map((font) => <option key={font}>{font}</option>)}
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="flex justify-between text-xs text-white/60"><span>ទំហំអក្សរ</span><span>{design.captionSize}px</span></span>
          <input aria-label="Caption font size" className="mt-2 w-full accent-emerald-400" type="range" min="16" max="40" step="1" value={design.captionSize} onChange={(e) => onChange({ captionSize: Number(e.target.value) })} />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs text-white/60">ពណ៌អក្សរ</span>
          <span className="flex h-10 items-center gap-2 rounded-xl border border-white/[0.08] bg-black/20 px-2.5">
            <input aria-label="Caption font color" type="color" value={design.captionColor} onChange={(e) => onChange({ captionColor: e.target.value })} className="h-6 w-8 cursor-pointer border-0 bg-transparent p-0" />
            <span className="font-mono text-xs text-white/60">{design.captionColor.toUpperCase()}</span>
          </span>
        </label>
        <label className="space-y-1.5">
          <span className="text-xs text-white/60">ទីតាំងអក្សររត់</span>
          <select className="select text-sm" value={design.captionPosition} onChange={(e) => onChange({ captionPosition: e.target.value as EditorDesign["captionPosition"] })}>
            <option value="bottom">ខាងក្រោម</option><option value="top">ខាងលើ</option>
          </select>
        </label>
      </div>

      {/* Logo + credit — clean vertical stack: upload row, full-width
          credit text, then full-width show/hide buttons. The old flex-wrap
          row squeezed the textarea (min-w 180px) and the two toggle buttons
          into the same ~250px line, clipping the second button. */}
      <div className="mt-4 space-y-3 border-t border-white/[0.06] pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <label onDragOver={(event) => { event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) void processLogo(file); }} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-xs text-white/70 transition hover:border-white/20">
            <ImagePlus size={14} className="text-emerald-300" />
            {design.logoData ? "ប្តូររូប Logo" : "បន្ថែមរូប Logo"}
            <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg" className="sr-only" onChange={chooseLogo} />
          </label>
          {design.logoData ? <img src={design.logoData} alt="Logo preview" className="h-8 w-8 rounded-full border border-white/15 object-cover" /> : null}
        </div>
        <textarea rows={2} className="input min-h-[42px] w-full resize-y py-2 text-sm" value={design.credit} onChange={(e) => updateCredit(e.target.value)} placeholder="ឈ្មោះអ្នកបង្កើត / Creator credit" maxLength={120} />
        <div className="grid gap-2">
          <button type="button" onClick={showCreditOverlay} aria-pressed={design.showLogo} className={cn("min-h-9 w-full rounded-xl border px-3 py-2 text-xs transition", design.showLogo ? "border-emerald-300/30 bg-emerald-300/10 text-emerald-200" : "border-white/10 text-white/60 hover:text-white/80")}>Credit/Logo បង្ហាញ</button>
          <button type="button" onClick={hideCreditOverlay} aria-pressed={!design.showLogo} className={cn("min-h-9 w-full rounded-xl border px-3 py-2 text-xs transition", !design.showLogo ? "border-rose-300/25 bg-rose-300/[0.06] text-rose-200/70" : "border-white/10 text-white/60 hover:text-white/80")}>Credit/Logo លាក់</button>
        </div>
        {(design.logoData || design.credit) ? <button type="button" onClick={() => onChange({ logoData: "", credit: "", showLogo: false })} className="min-h-9 text-xs text-white/60 hover:text-rose-300">លុប Credit / Logo</button> : null}
        <span className="block text-xs text-white/60">រូបភាព PNG, JPG ឬ WebP · ទំហំអតិបរមា 1 MB</span>
      </div>

      <CreditOverlayStudio projectId={projectId} design={design} onChange={onChange} onPreviewEffect={onPreviewEffect} />

    </section>
  );
}
