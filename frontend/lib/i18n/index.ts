// Small i18n helper for the processing page and the settings AI Provider
// section (P8). Khmer-first: `t` defaults to Khmer; pass "en" for the
// small English line shown underneath a Khmer label.
// Strings live in km.json / en.json — never hard-code a changed-screen
// string inline in the pages.
import km from "./km.json";
import en from "./en.json";

export type I18nLang = "km" | "en";
export type I18nSection = keyof typeof km;

const dicts = { km, en } as const;

export function t<K extends I18nSection>(
  section: K,
  key: keyof (typeof km)[K],
  lang: I18nLang = "km"
): string {
  const dict = dicts[lang] as Record<string, Record<string, string>>;
  return dict[section]?.[key as string] ?? (km as Record<string, Record<string, string>>)[section]?.[key as string] ?? String(key);
}

/** Khmer string for a key, with its English line underneath (small text). */
export function kmWithEn(section: I18nSection, key: keyof (typeof km)[I18nSection]): { km: string; en: string } {
  return { km: t(section, key, "km"), en: t(section, key, "en") };
}

export { km, en };
