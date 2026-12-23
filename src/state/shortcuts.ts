//! Global Keyboard Shortcut Registry:
//! Defines default keystrokes, localized labels, platform formatting, and safe validation
//! so customized shortcuts never bind reserved or malformed keystrokes.

import { keymap } from "nsh";
import { tr } from "../i18n";

export type ShortcutActionId =
  | "commandPalette"
  | "openSettings"
  | "sendRequest"
  | "newScratchpad"
  | "newEndpoint"
  | "saveActive"
  | "syncSpec"
  | "progressiveClose"
  | "openEnvManager"
  | "openDiff"
  | "reloadProject"
  | "toggleDrawer"
  | "toggleSplitTab"
  | "modeBlended"
  | "modeSplit"
  | "modeDebug"
  | "modeDoc";

export interface ShortcutDefinition {
  id: ShortcutActionId;
  defaultKey: string;
  zh: string;
  en: string;
  groupZh: string;
  groupEn: string;
}

export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  {
    id: "commandPalette",
    defaultKey: "mod+k",
    zh: "全局命令面板",
    en: "Command Palette",
    groupZh: "导航与全局",
    groupEn: "Navigation & Global",
  },
  {
    id: "openSettings",
    defaultKey: "mod+,",
    zh: "打开全局设置",
    en: "Open Global Settings",
    groupZh: "导航与全局",
    groupEn: "Navigation & Global",
  },
  {
    id: "openEnvManager",
    defaultKey: "mod+e",
    zh: "环境与密钥管理",
    en: "Environments & Secrets",
    groupZh: "导航与全局",
    groupEn: "Navigation & Global",
  },
  {
    id: "reloadProject",
    defaultKey: "mod+shift+r",
    zh: "重新加载磁盘 YAML",
    en: "Reload Project YAML",
    groupZh: "导航与全局",
    groupEn: "Navigation & Global",
  },
  {
    id: "toggleDrawer",
    defaultKey: "mod+j",
    zh: "展开 / 收起底部控制台",
    en: "Toggle Bottom Console",
    groupZh: "导航与全局",
    groupEn: "Navigation & Global",
  },
  {
    id: "sendRequest",
    defaultKey: "mod+enter",
    zh: "发送请求 / 启动连接",
    en: "Send Request / Connect",
    groupZh: "请求与编辑",
    groupEn: "Request & Editing",
  },
  {
    id: "newScratchpad",
    defaultKey: "mod+n",
    zh: "新建多协议速调",
    en: "New Scratchpad Request",
    groupZh: "请求与编辑",
    groupEn: "Request & Editing",
  },
  {
    id: "newEndpoint",
    defaultKey: "mod+shift+n",
    zh: "新建项目接口",
    en: "New Project Endpoint",
    groupZh: "请求与编辑",
    groupEn: "Request & Editing",
  },
  {
    id: "saveActive",
    defaultKey: "mod+s",
    zh: "保存当前用例 / 模型",
    en: "Save Case / Schema",
    groupZh: "请求与编辑",
    groupEn: "Request & Editing",
  },
  {
    id: "syncSpec",
    defaultKey: "mod+shift+s",
    zh: "同步至接口文档 Spec",
    en: "Sync to Spec YAML",
    groupZh: "请求与编辑",
    groupEn: "Request & Editing",
  },
  {
    id: "progressiveClose",
    defaultKey: "mod+w",
    zh: "关闭当前标签页 / 项目",
    en: "Close Tab / Project",
    groupZh: "请求与编辑",
    groupEn: "Request & Editing",
  },
  {
    id: "openDiff",
    defaultKey: "mod+d",
    zh: "响应对比 Diff",
    en: "Response Diff",
    groupZh: "请求与编辑",
    groupEn: "Request & Editing",
  },
  {
    id: "toggleSplitTab",
    defaultKey: "mod+\\",
    zh: "左右双页对比",
    en: "Toggle Split Tabs",
    groupZh: "视图模式",
    groupEn: "View Modes",
  },
  {
    id: "modeBlended",
    defaultKey: "mod+1",
    zh: "融合模式",
    en: "Blended Mode",
    groupZh: "视图模式",
    groupEn: "View Modes",
  },
  {
    id: "modeSplit",
    defaultKey: "mod+2",
    zh: "分屏对照模式",
    en: "Split Mode",
    groupZh: "视图模式",
    groupEn: "View Modes",
  },
  {
    id: "modeDebug",
    defaultKey: "mod+3",
    zh: "纯调试模式",
    en: "Pure Debug Mode",
    groupZh: "视图模式",
    groupEn: "View Modes",
  },
  {
    id: "modeDoc",
    defaultKey: "mod+4",
    zh: "纯文档模式",
    en: "Pure Doc Mode",
    groupZh: "视图模式",
    groupEn: "View Modes",
  },
];

export const DEFAULT_SHORTCUTS: Record<ShortcutActionId, string> = SHORTCUT_DEFINITIONS.reduce(
  (acc, item) => {
    acc[item.id] = item.defaultKey;
    return acc;
  },
  {} as Record<ShortcutActionId, string>,
);

const RESERVED_KEYSTROKES = new Set([
  "mod+q",
  "cmd+q",
  "ctrl+q",
  "mod+h",
  "cmd+h",
  "mod+m",
  "cmd+m",
  "alt+f4",
  "f11",
  "ctrl+cmd+f",
  "ctrl+mod+f",
]);

/** Validates a keystroke string; returns an error message or `null` when valid. */
export function validateKeystroke(stroke: string): string | null {
  const normalized = stroke.trim().toLowerCase();
  if (!normalized) return tr("快捷键不能为空", "Shortcut cannot be empty");
  if (RESERVED_KEYSTROKES.has(normalized)) {
    return tr(
      `系统保留快捷键不可占用 (${stroke})`,
      `System-reserved shortcut cannot be overridden (${stroke})`,
    );
  }
  try {
    keymap.label(normalized);
    return null;
  } catch {
    return tr(
      `无效的快捷键格式: ${stroke}（示例: mod+k, mod+shift+d）`,
      `Invalid shortcut format: ${stroke} (e.g. mod+k, mod+shift+d)`,
    );
  }
}

/** Formats a keystroke string using platform symbols (`⌘K` on macOS, `Ctrl+K` elsewhere). */
export function formatKeystroke(stroke: string): string {
  const normalized = stroke.trim();
  if (!normalized) return "";
  try {
    return keymap.label(normalized);
  } catch {
    return normalized;
  }
}

export function resolveShortcut(
  overrides: Record<string, string> | undefined,
  id: ShortcutActionId,
): string {
  const custom = overrides?.[id]?.trim();
  if (custom && validateKeystroke(custom) === null) return custom;
  return DEFAULT_SHORTCUTS[id];
}
