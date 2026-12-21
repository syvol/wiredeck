//! Lightweight reactive i18n helper synchronized with `globalSettings().language`
//! and `nsh/i18n` `setLocale`. Default `"zh-CN"` preserves all existing copy verbatim.

import { computed } from "nsh";
import { globalSettings } from "../state/store";

export const appLanguage = computed(() => globalSettings().language || "zh-CN");
export const isEnglish = computed(() => appLanguage().toLowerCase().startsWith("en"));

export function tr(zh: string, en: string): string {
  return isEnglish() ? en : zh;
}
