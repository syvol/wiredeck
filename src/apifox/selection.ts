import type { EndpointDoc, ProjectData, SchemaDoc } from "wiredeck-native";
import { tr } from "../i18n";
import { buildFolderTree, type FolderNode } from "../state/folders";

export const caseId = (ep: EndpointDoc, index: number) => `case:${ep.relPath}:${index}`;
export const modelId = (schema: SchemaDoc) => "model:" + (schema.relPath || schema.name);
export const schemaRef = (schema: SchemaDoc) =>
  "#/components/schemas/" + (schema.name || "").replace(/~/g, "~0").replace(/\//g, "~1");

function decodePart(part: string) {
  try { part = decodeURIComponent(part); } catch { /* keep literal name */ }
  return part.replace(/~1/g, "/").replace(/~0/g, "~");
}

// A saved editor document may contain an expanded schema with its original
// reference marked by Rust. Export that reference, not the copied properties.
function rewriteRefs(value: unknown, resolve: (ref: string) => string): unknown {
  if (Array.isArray(value)) return value.map(v => rewriteRefs(v, resolve));
  if (!value || typeof value !== "object") return value;
  const node = value as Record<string, unknown>;
  const origin = node["x-wiredeck-ref"];
  if (typeof origin === "string" && typeof node.$ref !== "string") {
    const link: Record<string, unknown> = { $ref: resolve(origin) };
    for (const key of ["description", "title", "nullable"]) if (key in node) link[key] = node[key];
    return link;
  }
  if (typeof node.$ref === "string") {
    node.$ref = resolve(node.$ref);
    delete node["x-wiredeck-ref"];
  }
  for (const [key, child] of Object.entries(node)) {
    if (child && typeof child === "object") node[key] = rewriteRefs(child, resolve);
  }
  return node;
}

// Build the dependency graph once. In particular, selecting a folder must not
// parse hundreds of JSON schemas again on each toggle or search keystroke.
export function indexProject(project: ProjectData) {
  const endpoints = (project.endpoints || []).filter(e => e.relPath && (e.kind === "http" || e.kind === "aisse"));
  const schemas = project.schemas || [];
  const byPath = new Map(endpoints.map(e => [e.relPath!, e]));
  const aliases = new Map<string, SchemaDoc>();
  const lowerNames = new Map<string, SchemaDoc | null>();
  for (const s of schemas) {
    const path = s.relPath || "";
    for (const key of [path, path.split("/").pop(), s.name, schemaRef(s)]) {
      if (key) aliases.set(key, s);
    }
    const lower = s.name?.toLowerCase();
    if (lower) lowerNames.set(lower, lowerNames.has(lower) ? null : s);
  }
  function resolve(ref: string) {
    const tail = ref.split("/").pop() || ref;
    const name = decodePart(tail).replace(/\.schema\.yaml$|\.yaml$/i, "");
    return aliases.get(ref) || aliases.get(tail) || aliases.get(name) || lowerNames.get(name.toLowerCase());
  }
  const dependencies = new Map<string, Set<string>>();
  const errors = new Map<string, string>();
  function parse(key: string, raw?: string) {
    if (!raw?.trim()) return;
    try {
      const value = JSON.parse(raw);
      return rewriteRefs(value, ref => {
        // Swagger 2 uses #/definitions for project models. Only leave a
        // pointer local if this particular schema actually defines its target.
        const local = /^#\/(\$defs|definitions)\/([^/]+)/.exec(ref);
        if (ref === "#" || (local && Object.hasOwn(value?.[local[1]] ?? {}, decodePart(local[2])))) return ref;
        const match = resolve(ref);
        if (!match) {
          errors.set(key, tr("无法解析模型引用 ", "Unresolved model reference ") + ref);
          return ref;
        }
        if (!dependencies.has(key)) dependencies.set(key, new Set());
        dependencies.get(key)!.add(modelId(match));
        return schemaRef(match);
      });
    } catch {
      errors.set(key, tr("模型 JSON 无效", "Invalid schema JSON"));
    }
  }
  const models = new Map(schemas.map(m => [modelId(m), parse(modelId(m), m.schemaJson)]));
  const definitions = new Map(endpoints.map(ep => {
    const id = ep.relPath!;
    const body = parse(id, ep.sourceSchemas?.body || (ep.bodySchemaRef ? JSON.stringify({ $ref: ep.bodySchemaRef }) : ep.bodySchemaJson));
    const responses = Object.entries(ep.responseSchemas || {}).map(([code, json]) => ({
      code, schema: parse(id, ep.sourceSchemas?.[code] || json),
    }));
    return [id, { body, responses }] as const;
  }));
  const folderNames = new Map((project.folders || []).map(f => [f.relPath, f.name]));
  const ancestors = (ep: EndpointDoc) => {
    const parts = (ep.folderPath || "").split("/").filter(Boolean);
    return parts.map((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      return { path, name: folderNames.get(path) || part };
    });
  };
  const initial = new Set(schemas.map(modelId));
  for (const ep of endpoints) {
    initial.add(ep.relPath!);
    ep.cases?.forEach((_, i) => initial.add(caseId(ep, i)));
  }
  return { project, endpoints, byPath, schemas, models, definitions, dependencies, errors, ancestors, initial };
}

export type Index = ReturnType<typeof indexProject>;

export function selection(index: Index, keys: Set<string>) {
  const endpoints = index.endpoints.filter(ep => keys.has(ep.relPath!));
  const required = new Set<string>();
  const visit = (id: string) => {
    index.dependencies.get(id)?.forEach(dep => {
      if (required.has(dep)) return;
      required.add(dep);
      visit(dep);
    });
  };
  endpoints.forEach(ep => visit(ep.relPath!));
  const locked = new Set(required);
  for (const model of index.schemas) if (keys.has(modelId(model))) visit(modelId(model));
  const schemas = index.schemas.filter(s => required.has(modelId(s)) || keys.has(modelId(s)));
  const cases = endpoints.reduce((n, ep) => n + (ep.cases || []).filter((_, i) => keys.has(caseId(ep, i))).length, 0);
  return { endpoints, schemas, required, locked, cases, keys, dataset: keys.has("dataset") };
}

export interface ExportRow {
  id: string;
  name: string;
  depth: number;
  kind: "group" | "folder" | "endpoint" | "case" | "schema" | "dataset";
  items: string[];
  expandable?: boolean;
  parent?: string;
  ep?: EndpointDoc;
}

export function toggleRow(index: Index, keys: Set<string>, row: ExportRow, checked: boolean) {
  const next = new Set(keys);
  const assign = (key: string) => checked ? next.add(key) : next.delete(key);
  for (const id of row.items) {
    assign(id);
    const ep = index.byPath.get(id);
    if (ep) ep.cases?.forEach((_, i) => assign(caseId(ep, i)));
  }
  if (row.parent && checked) next.add(row.parent);
  return next;
}

export function exportRows(index: Index, query: string, collapsed: Set<string>, hasDataset: boolean) {
  const q = query.trim().toLowerCase();
  const match = (s?: string) => !!s?.toLowerCase().includes(q);
  const visible = index.endpoints.filter(e => !q || [e.name, e.path, e.method, e.folderPath, ...e.tags || [],
    ...index.ancestors(e).map(a => a.name), ...(e.cases || []).map(c => c.name)].some(match));
  const { root } = buildFolderTree(index.project.folders || [], visible, "", () => false);
  const rows: ExportRow[] = [];
  const open = (id: string) => !collapsed.has(id);
  function folder(f: FolderNode, depth: number) {
    const id = f.path ? "folder:" + f.path : "endpoints";
    rows.push({ id, depth, kind: f.path ? "folder" : "group", name: f.path ? f.name : tr("接口", "Endpoints"),
      items: f.endpointPaths, expandable: true });
    if (!open(id)) return;
    for (const child of f.children) folder(child, depth + 1);
    for (const ep of f.endpoints) {
      const key = ep.relPath!;
      rows.push({ id: key, depth: depth + 1, kind: "endpoint", name: ep.name || ep.path || "", items: [key], ep,
        expandable: !!ep.cases?.length });
      if (open(key)) ep.cases?.forEach((c, i) => {
        const caseKey = caseId(ep, i);
        rows.push({ id: caseKey, depth: depth + 2, kind: "case", name: c.name || tr("调试用例", "Debug case"),
          items: [caseKey], parent: key });
      });
    }
  }
  if (visible.length) folder(root, 0);
  const models = index.schemas.filter(s => !q || match(s.name) || match(s.description));
  if (models.length) {
    rows.push({ id: "models", depth: 0, kind: "group", name: tr("数据模型", "Data models"), items: models.map(modelId), expandable: true });
    if (open("models")) for (const s of models) {
      rows.push({ id: modelId(s), depth: 1, kind: "schema", name: s.name || "", items: [modelId(s)] });
    }
  }
  if (hasDataset && (!q || match(tr("测试数据", "Test data")))) {
    rows.push({ id: "dataset", depth: 0, kind: "dataset", name: tr("测试数据 · 集合运行器", "Test data · Collection Runner"), items: ["dataset"] });
  }
  return rows;
}
