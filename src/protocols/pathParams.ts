//! Helpers for extracting and synchronizing REST path parameters (`{id}` and `:id`)
//! while ignoring `{{var}}` template variables, URL ports (`:8080`), and `:verb` suffixes.

import type { KvParam } from "wiredeck-native";

const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;
const COLON_PARAM_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

function defaultPathParam(key: string): KvParam {
  return {
    key,
    value: "",
    enabled: true,
    paramType: "string",
    required: true,
    description: "",
    example: "",
    enumValues: [],
  };
}

/**
 * Extracts deduplicated path parameter names in order of appearance from `{name}`
 * (single braces, ignoring `{{var}}`) and segment-leading `:name` placeholders.
 */
export function extractPathParamKeys(rawPath: string): string[] {
  const beforeQf = rawPath.split(/[?#]/, 1)[0]?.trim() ?? "";
  let routePath = beforeQf;
  if (SCHEME_PREFIX_RE.test(beforeQf)) {
    const schemeEnd = beforeQf.indexOf("://");
    const afterScheme = beforeQf.slice(schemeEnd + 3);
    const slash = afterScheme.indexOf("/");
    routePath = slash >= 0 ? afterScheme.slice(slash) : "";
  }
  if (!routePath) return [];

  const out: string[] = [];
  for (const seg of routePath.split("/")) {
    let i = 0;
    while (i < seg.length) {
      if (seg[i] === "{") {
        if (seg[i + 1] === "{") {
          const end = seg.indexOf("}}", i + 2);
          if (end >= 0) {
            i = end + 2;
            continue;
          }
          break;
        }
        const close = seg.indexOf("}", i + 1);
        if (close >= 0) {
          const inner = seg.slice(i + 1, close).trim();
          if (inner && !/[\s{}/]/.test(inner) && !out.includes(inner)) {
            out.push(inner);
          }
          i = close + 1;
          continue;
        }
        break;
      }
      i += 1;
    }

    if (seg.startsWith(":")) {
      const colonName = seg.slice(1);
      if (COLON_PARAM_RE.test(colonName) && !out.includes(colonName)) {
        out.push(colonName);
      }
    }
  }
  return out;
}

/**
 * Ensures every `{name}` / `:name` placeholder in `rawPath` has a corresponding entry in `existing`.
 */
export function ensurePathParams(rawPath: string, existing?: KvParam[]): KvParam[] {
  const result: KvParam[] = [...(existing ?? [])];
  for (const key of extractPathParamKeys(rawPath)) {
    if (!result.some((p) => (p.key ?? "").trim() === key)) {
      result.push(defaultPathParam(key));
    }
  }
  return result;
}

/**
 * Synchronizes `pathParams` when the user edits the URL path input, remembering prior values
 * in `cache` so temporary unclosed braces (e.g. `{id` while typing) never lose values or docs.
 */
export function syncPathParamsOnPathEdit(
  newPath: string,
  current: KvParam[] | undefined,
  cache: Record<string, KvParam>,
): { nextParams: KvParam[]; nextCache: Record<string, KvParam> } {
  const nextCache: Record<string, KvParam> = { ...cache };
  const currentList = current ?? [];
  for (const row of currentList) {
    const k = (row.key ?? "").trim();
    if (k) {
      nextCache[k] = { ...row };
    }
  }

  const keys = extractPathParamKeys(newPath);
  const nextParams: KvParam[] = keys.map((key) => {
    const existing = currentList.find((r) => (r.key ?? "").trim() === key);
    if (existing) return existing;
    const cached = nextCache[key];
    if (cached) return { ...cached, key };
    return defaultPathParam(key);
  });

  return { nextParams, nextCache };
}
