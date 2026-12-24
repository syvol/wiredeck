import type { EndpointDoc, ProjectData } from "wiredeck-native";
import { tr } from "../i18n";
import { indexSchemas, modelId } from "../exports/schemas";
import { buildFolderTree, endpointsInFolder, type FolderNode } from "../state/folders";

export const caseId = (ep: EndpointDoc, index: number) => `case:${ep.relPath}:${index}`;

export function indexProject(source: ProjectData, folder = "") {
  const project = folder ? { ...source, endpoints: endpointsInFolder(source.endpoints || [], folder) } : source;
  const endpoints = (project.endpoints || []).filter(e => e.relPath && (e.kind === "http" || e.kind === "aisse"));
  const byPath = new Map(endpoints.map(e => [e.relPath!, e]));
  const graph = indexSchemas(endpoints, project.schemas || []);
  const required = folder ? graph.referenced(byPath.keys()) : null;
  const schemas = (project.schemas || []).filter(s => !required || required.has(modelId(s)));
  const folderNames = new Map((project.folders || []).map(f => [f.relPath, f.name]));
  const ancestors = (ep: EndpointDoc) => {
    const parts = (ep.folderPath || "").split("/").filter(Boolean);
    return parts.map((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      return { path, name: folderNames.get(path) || part };
    });
  };
  const initial = new Set<string>(folder ? [] : schemas.map(modelId));
  for (const ep of endpoints) {
    initial.add(ep.relPath!);
    ep.cases?.forEach((_, i) => initial.add(caseId(ep, i)));
  }
  return { project, folder, endpoints, byPath, schemas, ...graph, ancestors, initial };
}

export type Index = ReturnType<typeof indexProject>;

export function selection(index: Index, keys: Set<string>) {
  const endpoints = index.endpoints.filter(ep => keys.has(ep.relPath!));
  const locked = index.referenced(endpoints.map(ep => ep.relPath!));
  const required = index.referenced(index.schemas.map(modelId).filter(id => keys.has(id)), new Set(locked));
  const schemas = index.schemas.filter(s => required.has(modelId(s)) || keys.has(modelId(s)));
  const cases = endpoints.reduce((n, ep) => n + (ep.cases || []).filter((_, i) => keys.has(caseId(ep, i))).length, 0);
  return { endpoints, schemas, required, locked, cases, keys, dataset: !index.folder && keys.has("dataset") };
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
  const { root } = buildFolderTree(index.project.folders || [], visible, index.folder, () => false);
  const rows: ExportRow[] = [];
  const open = (id: string) => !collapsed.has(id);
  function folder(f: FolderNode, depth: number) {
    const id = f === root ? "endpoints" : "folder:" + f.path;
    rows.push({ id, depth, kind: f === root ? "group" : "folder", name: f.path ? f.name : tr("接口", "Endpoints"),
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
