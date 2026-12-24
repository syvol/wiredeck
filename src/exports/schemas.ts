import type { EndpointDoc, SchemaDoc } from "wiredeck-native";
import { tr } from "../i18n";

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
export function indexSchemas(endpoints: EndpointDoc[], schemas: SchemaDoc[]) {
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
  function referenced(ids: Iterable<string>, required = new Set<string>()) {
    const pending = Array.from(ids);
    while (pending.length) {
      const id = pending.pop()!;
      for (const dep of dependencies.get(id) || []) {
        if (!required.has(dep)) {
          required.add(dep);
          pending.push(dep);
        }
      }
    }
    return required;
  }
  return { models, definitions, dependencies, errors, referenced };
}
