import type { KvTableRow } from "../editors/UnifiedKvTable";

export function formRows(body: string): KvTableRow[] {
  if (!body) return [];
  if (body.trimStart().startsWith("[")) {
    try {
      const rows = JSON.parse(body);
      if (Array.isArray(rows)) return rows.filter((row) => row && typeof row.key === "string");
    } catch {
      return [];
    }
  }
  // Earlier projects stored form data as a single encoded string.
  const decode = (s: string) => {
    try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; }
  };
  return body.split("&").filter(Boolean).map((pair) => {
    const [key, ...values] = pair.split("=");
    return { key: decode(key), value: decode(values.join("=")) };
  });
}
