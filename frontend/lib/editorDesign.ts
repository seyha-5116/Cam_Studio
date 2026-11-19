export type EditorDesign = {
  frameRatio: "source" | "16:9" | "9:16" | "1:1" | "4:5";
  videoFit: "contain" | "cover";
  videoZoom: number;
  captionFont: string;
  captionSize: number;
  captionColor: string;
  captionPosition: "bottom" | "top";
  showLogo: boolean;
  logoData: string;
  credit: string;
  creatorPosition: "top" | "bottom";
  creatorAnimation: CreatorAnimation;
  creatorBackground: string;
  creatorTextColor: string;
  creatorOpacity: number;
  creatorTextSize: number;
  creatorTextAlign: "left" | "center" | "right";
  creatorFont: string;
  creatorLetterSpacing: number;
  creatorOutline: boolean;
  creatorOutlineColor: string;
  creatorMode: "text" | "logo" | "logo_text";
  creatorLogoSize: number;
  creatorLogoShape: "original" | "circle" | "rounded";
  creatorLogoPosition: "left" | "right" | "top";
  creatorBadgeWidth: number;
  creatorBadgeHeight: number;
  creatorX: number;
  creatorY: number;
  creatorBackgroundStyle: "glass" | "none" | "black" | "white" | "custom" | "gradient";
  creatorBorderEnabled: boolean;
  creatorBorderStyle: "none" | "solid" | "dashed" | "double" | "gradient";
  creatorBorderColor: string;
  creatorBorderWidth: number;
  creatorAnimationSpeed: number;
  creatorDirection: "cw" | "ccw";
  creatorTailLength: number;
  creatorGlow: number;
  creatorSafeZone: boolean;
  creatorTimingMode: "whole" | "range";
  creatorStart: number;
  creatorEnd: number | null;
};

export type CreatorAnimation =
  | "aurora"
  | "cyber"
  | "fire"
  | "gold"
  | "rose"
  | "ocean"
  | "violet"
  | "lime"
  | "rainbow"
  | "ice"
  | "prism";

export const CREATOR_ANIMATIONS: { id: CreatorAnimation; label: string; effect: string; colors: [string, string]; period: number; glowPeriod: number }[] = [
  { id: "aurora", label: "Aurora", effect: "Soft color sweep", colors: ["#34d399", "#22d3ee"], period: 2.4, glowPeriod: 1.5 },
  { id: "cyber", label: "Cyber", effect: "Twin neon chase", colors: ["#22d3ee", "#a78bfa"], period: 1.25, glowPeriod: 1 },
  { id: "fire", label: "Fire", effect: "Fast ember trail", colors: ["#fb923c", "#fb7185"], period: 0.85, glowPeriod: 0.65 },
  { id: "gold", label: "Gold", effect: "Slow golden comet", colors: ["#fbbf24", "#f97316"], period: 3.2, glowPeriod: 2.2 },
  { id: "rose", label: "Rose", effect: "Long double glow", colors: ["#fb7185", "#e879f9"], period: 2, glowPeriod: 1.6 },
  { id: "ocean", label: "Ocean", effect: "Reverse flowing wave", colors: ["#38bdf8", "#2dd4bf"], period: 2.8, glowPeriod: 2.5 },
  { id: "violet", label: "Violet", effect: "Twin sparkle chase", colors: ["#a78bfa", "#ec4899"], period: 1.45, glowPeriod: 0.9 },
  { id: "lime", label: "Lime", effect: "Quick reverse flash", colors: ["#a3e635", "#22c55e"], period: 0.95, glowPeriod: 0.75 },
  { id: "rainbow", label: "Rainbow", effect: "Spectrum light trail", colors: ["#f472b6", "#22d3ee"], period: 1.6, glowPeriod: 1.8 },
  { id: "ice", label: "Ice", effect: "Slow twin ice spark", colors: ["#67e8f9", "#e0f2fe"], period: 3.6, glowPeriod: 1.8 },
  { id: "prism", label: "Prism", effect: "Prismatic color sweep", colors: ["#a78bfa", "#22d3ee"], period: 1.9, glowPeriod: 1.2 },
];

export const DEFAULT_EDITOR_DESIGN: EditorDesign = {
  frameRatio: "source",
  videoFit: "contain",
  videoZoom: 1,
  captionFont: "Noto Sans Khmer",
  captionSize: 24,
  captionColor: "#ffffff",
  captionPosition: "bottom",
  showLogo: false,
  logoData: "",
  credit: "",
  creatorPosition: "bottom",
  creatorAnimation: "aurora",
  creatorBackground: "#05080c",
  creatorTextColor: "#ffffff",
  creatorOpacity: 72,
  creatorTextSize: 22,
  creatorTextAlign: "left",
  creatorFont: "Noto Sans Khmer",
  creatorLetterSpacing: 0,
  creatorOutline: false,
  creatorOutlineColor: "#000000",
  creatorMode: "logo_text",
  creatorLogoSize: 1,
  creatorLogoShape: "circle",
  creatorLogoPosition: "left",
  creatorBadgeWidth: 54,
  creatorBadgeHeight: 10,
  creatorX: 70,
  creatorY: 81,
  creatorBackgroundStyle: "glass",
  creatorBorderEnabled: true,
  creatorBorderStyle: "solid",
  creatorBorderColor: "#22d3ee",
  creatorBorderWidth: 2,
  creatorAnimationSpeed: 1,
  creatorDirection: "cw",
  creatorTailLength: 2,
  creatorGlow: 60,
  creatorSafeZone: false,
  creatorTimingMode: "whole",
  creatorStart: 0,
  creatorEnd: null,
};

export function creatorPositionBounds(design: Pick<EditorDesign, "creatorBadgeWidth" | "creatorBadgeHeight" | "creatorSafeZone">) {
  const width = Math.min(90, Math.max(20, design.creatorBadgeWidth));
  const height = Math.min(24, Math.max(5, design.creatorBadgeHeight));
  const xMin = Math.max(width / 2, design.creatorSafeZone ? 39 : 0);
  const xMax = Math.min(100 - width / 2, design.creatorSafeZone ? 61 : 100);
  const yMin = Math.max(height / 2, design.creatorSafeZone ? 10 : 0);
  const yMax = Math.min(100 - height / 2, design.creatorSafeZone ? 74 : 100);
  return { xMin, xMax: Math.max(xMin, xMax), yMin, yMax: Math.max(yMin, yMax) };
}

export function clampCreatorPosition(x: number, y: number, design: Pick<EditorDesign, "creatorBadgeWidth" | "creatorBadgeHeight" | "creatorSafeZone">) {
  const bounds = creatorPositionBounds(design);
  return {
    creatorX: Math.min(bounds.xMax, Math.max(bounds.xMin, x)),
    creatorY: Math.min(bounds.yMax, Math.max(bounds.yMin, y)),
  };
}

const storageKey = (projectId: string) => `khmerdub:editor-design:${projectId}`;

export function readEditorDesign(projectId: string): EditorDesign {
  if (typeof window === "undefined") return DEFAULT_EDITOR_DESIGN;
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey(projectId)) || "{}");
    const isHexColor = (value: unknown): value is string => typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
    const validAnimation = CREATOR_ANIMATIONS.some(({ id }) => id === saved.creatorAnimation);
    const design: EditorDesign = {
      ...DEFAULT_EDITOR_DESIGN,
      ...saved,
      creatorPosition: saved.creatorPosition === "top" || saved.creatorPosition === "bottom" ? saved.creatorPosition : DEFAULT_EDITOR_DESIGN.creatorPosition,
      creatorAnimation: validAnimation ? saved.creatorAnimation : DEFAULT_EDITOR_DESIGN.creatorAnimation,
      creatorBackground: isHexColor(saved.creatorBackground) ? saved.creatorBackground : DEFAULT_EDITOR_DESIGN.creatorBackground,
      creatorTextColor: isHexColor(saved.creatorTextColor) ? saved.creatorTextColor : DEFAULT_EDITOR_DESIGN.creatorTextColor,
      creatorFont: ["Noto Sans Khmer", "Battambang", "Kantumruy Pro", "Hanuman", "Poppins"].includes(saved.creatorFont) ? saved.creatorFont : DEFAULT_EDITOR_DESIGN.creatorFont,
      creatorLetterSpacing: Number.isFinite(saved.creatorLetterSpacing) ? Math.min(6, Math.max(-2, saved.creatorLetterSpacing)) : DEFAULT_EDITOR_DESIGN.creatorLetterSpacing,
      creatorOutline: typeof saved.creatorOutline === "boolean" ? saved.creatorOutline : DEFAULT_EDITOR_DESIGN.creatorOutline,
      creatorOutlineColor: isHexColor(saved.creatorOutlineColor) ? saved.creatorOutlineColor : DEFAULT_EDITOR_DESIGN.creatorOutlineColor,
      creatorOpacity: Number.isFinite(saved.creatorOpacity) ? Math.min(100, Math.max(0, saved.creatorOpacity)) : DEFAULT_EDITOR_DESIGN.creatorOpacity,
      creatorTextSize: Number.isFinite(saved.creatorTextSize) ? Math.min(24, Math.max(10, saved.creatorTextSize)) : DEFAULT_EDITOR_DESIGN.creatorTextSize,
      creatorTextAlign: ["left", "center", "right"].includes(saved.creatorTextAlign) ? saved.creatorTextAlign : DEFAULT_EDITOR_DESIGN.creatorTextAlign,
      creatorMode: ["text", "logo", "logo_text"].includes(saved.creatorMode) ? saved.creatorMode : DEFAULT_EDITOR_DESIGN.creatorMode,
      creatorLogoSize: Number.isFinite(saved.creatorLogoSize) ? Math.min(1.5, Math.max(0.5, saved.creatorLogoSize)) : DEFAULT_EDITOR_DESIGN.creatorLogoSize,
      creatorLogoShape: ["original", "circle", "rounded"].includes(saved.creatorLogoShape) ? saved.creatorLogoShape : DEFAULT_EDITOR_DESIGN.creatorLogoShape,
      creatorLogoPosition: ["left", "right", "top"].includes(saved.creatorLogoPosition) ? saved.creatorLogoPosition : DEFAULT_EDITOR_DESIGN.creatorLogoPosition,
      creatorBadgeWidth: Number.isFinite(saved.creatorBadgeWidth) ? Math.min(90, Math.max(20, saved.creatorBadgeWidth)) : DEFAULT_EDITOR_DESIGN.creatorBadgeWidth,
      creatorBadgeHeight: Number.isFinite(saved.creatorBadgeHeight) ? Math.min(24, Math.max(5, saved.creatorBadgeHeight)) : DEFAULT_EDITOR_DESIGN.creatorBadgeHeight,
      creatorX: Number.isFinite(saved.creatorX) ? saved.creatorX : DEFAULT_EDITOR_DESIGN.creatorX,
      creatorY: Number.isFinite(saved.creatorY) ? saved.creatorY : DEFAULT_EDITOR_DESIGN.creatorY,
      creatorBackgroundStyle: ["glass", "none", "black", "white", "custom", "gradient"].includes(saved.creatorBackgroundStyle) ? saved.creatorBackgroundStyle : DEFAULT_EDITOR_DESIGN.creatorBackgroundStyle,
      creatorBorderEnabled: typeof saved.creatorBorderEnabled === "boolean" ? saved.creatorBorderEnabled : DEFAULT_EDITOR_DESIGN.creatorBorderEnabled,
      creatorBorderStyle: ["none", "solid", "dashed", "double", "gradient"].includes(saved.creatorBorderStyle) ? saved.creatorBorderStyle : DEFAULT_EDITOR_DESIGN.creatorBorderStyle,
      creatorBorderColor: isHexColor(saved.creatorBorderColor) ? saved.creatorBorderColor : DEFAULT_EDITOR_DESIGN.creatorBorderColor,
      creatorBorderWidth: Number.isFinite(saved.creatorBorderWidth) ? Math.min(8, Math.max(0, saved.creatorBorderWidth)) : DEFAULT_EDITOR_DESIGN.creatorBorderWidth,
      creatorAnimationSpeed: Number.isFinite(saved.creatorAnimationSpeed) ? Math.min(3, Math.max(0.25, saved.creatorAnimationSpeed)) : DEFAULT_EDITOR_DESIGN.creatorAnimationSpeed,
      creatorDirection: saved.creatorDirection === "ccw" ? "ccw" : "cw",
      creatorTailLength: Number.isFinite(saved.creatorTailLength) ? Math.min(6, Math.max(1, saved.creatorTailLength)) : DEFAULT_EDITOR_DESIGN.creatorTailLength,
      creatorGlow: Number.isFinite(saved.creatorGlow) ? Math.min(100, Math.max(0, saved.creatorGlow)) : DEFAULT_EDITOR_DESIGN.creatorGlow,
      creatorSafeZone: typeof saved.creatorSafeZone === "boolean" ? saved.creatorSafeZone : DEFAULT_EDITOR_DESIGN.creatorSafeZone,
      creatorTimingMode: saved.creatorTimingMode === "range" ? "range" : "whole",
      creatorStart: Number.isFinite(saved.creatorStart) ? Math.max(0, saved.creatorStart) : DEFAULT_EDITOR_DESIGN.creatorStart,
      creatorEnd: Number.isFinite(saved.creatorEnd) ? Math.max(0, saved.creatorEnd) : null,
    };
    return { ...design, ...clampCreatorPosition(design.creatorX, design.creatorY, design) };
  } catch {
    return DEFAULT_EDITOR_DESIGN;
  }
}

export function saveEditorDesign(projectId: string, design: EditorDesign) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(storageKey(projectId), JSON.stringify(design));
}
