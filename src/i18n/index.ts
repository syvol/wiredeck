//! Lightweight reactive i18n helper synchronized with `globalSettings().language`
//! and `nsh/i18n` `setLocale`. Default `"zh-CN"` preserves all existing copy verbatim.

import { computed, signal } from "nsh";

const currentLanguage = signal<string>("zh-CN");

export function setAppLanguage(lang: string) {
  currentLanguage.set((lang || "").trim() || "zh-CN");
}

export const appLanguage = computed(() => currentLanguage() || "zh-CN");
export const isEnglish = computed(() => appLanguage().toLowerCase().startsWith("en"));

export function tr(zh: string, en: string): string {
  return isEnglish() ? en : zh;
}
