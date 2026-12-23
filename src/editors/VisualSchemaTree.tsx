//! Visual JSON Schema components:
//! - `summarizeSchemaDoc`: fast memoized root type badge & field count for the Models sidebar
//! - `SchemaDocTreeView`: read-only expandable field tree table for Pure Doc / Split / Response Spec views (no raw JSON)
//! - `VisualSchemaEditor`: structured interactive tree editor for `SchemaEditor` (no raw JSON by default),
//!   with recursive `array<a>` / `map<a, b>` subtype composition, inline `$ref` expansion, and jump links.

import { computed, List, Scroll, signal, Text, View } from "nsh";
import { Button, Checkbox, Input, Popover } from "nsh/base";
import type { SchemaDoc } from "wiredeck-native";
import { tr } from "../i18n";
import { openSchemaTab, project } from "../state/store";

export interface SchemaSummary {
  kindLabel: string;
  kindColor: string;
  fieldCount: number;
}

type JsonObj = Record<string, unknown>;

const summaryCache = new Map<string, SchemaSummary>();
const parsedSchemaCache = new Map<string, JsonObj | null>();

function isPlainObj(v: unknown): v is JsonObj {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function parseSchemaJsonCached(schemaJson?: string): JsonObj | null {
  const key = schemaJson ?? "";
  if (!key.trim()) return null;
  if (parsedSchemaCache.has(key)) return parsedSchemaCache.get(key) ?? null;
  let parsed: JsonObj | null = null;
  try {
    const raw = JSON.parse(key);
    if (isPlainObj(raw)) parsed = raw;
  } catch {
    parsed = null;
  }
  if (parsedSchemaCache.size > 2000) parsedSchemaCache.clear();
  parsedSchemaCache.set(key, parsed);
  return parsed;
}

function getNodeRef(node: JsonObj): string | undefined {
  if (typeof node.$ref === "string" && node.$ref.trim()) return node.$ref.trim();
  if (typeof node["x-wiredeck-ref"] === "string" && node["x-wiredeck-ref"].trim()) {
    return node["x-wiredeck-ref"].trim();
  }
  return undefined;
}

function getNodeDesc(node: JsonObj): string {
  if (typeof node.description === "string" && node.description.trim()) {
    return node.description.trim();
  }
  if (typeof node.title === "string" && node.title.trim()) {
    return node.title.trim();
  }
  return "";
}

function isArrayNode(node: JsonObj): boolean {
  if (node.type === "array") return true;
  if (Array.isArray(node.type) && node.type.includes("array")) return true;
  return isPlainObj(node.items);
}

function isMapNode(node: JsonObj): boolean {
  if (isPlainObj(node.properties) && Object.keys(node.properties).length > 0) return false;
  if (node.additionalProperties === undefined || node.additionalProperties === false) return false;
  const t = typeof node.type === "string" ? node.type.toLowerCase() : "";
  return !t || t === "object";
}

export function summarizeSchemaDoc(schemaJson?: string): SchemaSummary {
  const key = schemaJson ?? "";
  const hit = summaryCache.get(key);
  if (hit) return hit;

  let result: SchemaSummary = { kindLabel: "OBJ", kindColor: "#8b5cf6", fieldCount: 0 };
  if (key.trim()) {
    const parsed = parseSchemaJsonCached(key);
    if (!parsed) {
      result = { kindLabel: "ERR", kindColor: "#ef4444", fieldCount: 0 };
    } else if (typeof parsed.$ref === "string") {
      result = { kindLabel: "REF", kindColor: "#06b6d4", fieldCount: 0 };
    } else if (Array.isArray(parsed.enum)) {
      result = { kindLabel: "ENUM", kindColor: "#f59e0b", fieldCount: parsed.enum.length };
    } else {
      const props = parsed.properties;
      const t = typeof parsed.type === "string" ? parsed.type.toLowerCase() : "";
      if (t === "array" || isPlainObj(parsed.items)) {
        const items = parsed.items as Record<string, unknown> | undefined;
        const itemProps = items && typeof items === "object" ? items.properties : undefined;
        const fc =
          itemProps && typeof itemProps === "object" && !Array.isArray(itemProps)
            ? Object.keys(itemProps).length
            : 0;
        result = { kindLabel: "ARR", kindColor: "#0ea5e9", fieldCount: fc };
      } else if (props && typeof props === "object" && !Array.isArray(props)) {
        result = {
          kindLabel: "OBJ",
          kindColor: "#8b5cf6",
          fieldCount: Object.keys(props).length,
        };
      } else if (isMapNode(parsed)) {
        result = { kindLabel: "MAP", kindColor: "#8b5cf6", fieldCount: 0 };
      } else if (t === "object" || !t) {
        result = { kindLabel: "OBJ", kindColor: "#8b5cf6", fieldCount: 0 };
      } else if (t === "integer" || t === "number") {
        result = { kindLabel: t === "integer" ? "INT" : "NUM", kindColor: "#10b981", fieldCount: 0 };
      } else if (t === "boolean") {
        result = { kindLabel: "BOOL", kindColor: "#f59e0b", fieldCount: 0 };
      } else if (t === "string") {
        result = { kindLabel: "STR", kindColor: "#22c55e", fieldCount: 0 };
      } else {
        result = { kindLabel: t.slice(0, 4).toUpperCase(), kindColor: "#64748b", fieldCount: 0 };
      }
    }
  }

  if (summaryCache.size > 2000) summaryCache.clear();
  summaryCache.set(key, result);
  return result;
}

function resolveRefTarget(
  refStr: string,
  schemas: SchemaDoc[],
): { doc?: SchemaDoc; parsed?: JsonObj; label: string } {
  const rawTail = refStr.split("/").pop() || refStr;
  let decoded = rawTail.replace(/~1/g, "/").replace(/~0/g, "~");
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep raw
  }
  const stem = decoded.replace(/\.schema\.yaml$|\.yaml$/i, "");
  const normSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const stemNorm = normSlug(stem);
  const found = schemas.find(
    (s) =>
      s.relPath === refStr ||
      (s.relPath && s.relPath.endsWith(rawTail)) ||
      s.name === stem ||
      (s.name ?? "").toLowerCase() === stem.toLowerCase() ||
      (stemNorm && normSlug(s.name ?? "") === stemNorm),
  );
  if (!found) return { label: stem };
  const parsed = parseSchemaJsonCached(found.schemaJson) ?? undefined;
  return {
    doc: found,
    parsed,
    label: found.name || stem,
  };
}

function mergeAllOf(node: JsonObj, schemas: SchemaDoc[], depth: number): JsonObj {
  if (!Array.isArray(node.allOf) || depth > 5) return node;
  const mergedProps: JsonObj = isPlainObj(node.properties) ? { ...node.properties } : {};
  const reqSet = new Set<string>(
    Array.isArray(node.required) ? node.required.filter((x): x is string => typeof x === "string") : [],
  );
  let desc = getNodeDesc(node);
  for (const sub of node.allOf) {
    if (!isPlainObj(sub)) continue;
    let resolvedSub = sub;
    if (typeof sub.$ref === "string") {
      const target = resolveRefTarget(sub.$ref, schemas).parsed;
      if (target) resolvedSub = target;
    }
    const expanded = mergeAllOf(resolvedSub, schemas, depth + 1);
    if (isPlainObj(expanded.properties)) {
      Object.assign(mergedProps, expanded.properties);
    }
    if (Array.isArray(expanded.required)) {
      for (const r of expanded.required) {
        if (typeof r === "string") reqSet.add(r);
      }
    }
    if (!desc) desc = getNodeDesc(expanded);
  }
  return {
    ...node,
    type: "object",
    description: desc || node.description,
    properties: mergedProps,
    required: Array.from(reqSet),
  };
}

// ---------------------------------------------------------------------------
// Recursive Schema Type AST (`array<a>`, `map<a, b>`, `$ref`, inline `object`)
// ---------------------------------------------------------------------------

export type BaseTypeKind =
  | "string"
  | "integer"
  | "number"
  | "boolean"
  | "object"
  | "any"
  | "array"
  | "map"
  | "$ref";

export type MapKeyKind = "string" | "integer" | "number" | "boolean" | "$ref";

export interface SchemaTypeNode {
  kind: BaseTypeKind;
  ref?: string;
  itemType?: SchemaTypeNode;
  keyType?: SchemaTypeNode;
  valueType?: SchemaTypeNode;
  properties?: JsonObj;
  required?: string[];
  extra?: JsonObj;
}

const STRUCTURAL_KEYS = new Set([
  "type",
  "$ref",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "x-wiredeck-ref",
  "description",
]);

function extractExtraKeys(node: JsonObj): JsonObj | undefined {
  const extra: JsonObj = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(node)) {
    if (STRUCTURAL_KEYS.has(k)) continue;
    extra[k] = v;
    hasAny = true;
  }
  return hasAny ? extra : undefined;
}

function parseKeyTypeNode(node: JsonObj): SchemaTypeNode {
  const extra = extractExtraKeys(node);
  if (typeof node.$ref === "string" && node.$ref.trim()) {
    return { kind: "$ref", ref: node.$ref.trim(), extra };
  }
  const t = typeof node.type === "string" ? node.type.toLowerCase() : "";
  if (t === "integer") return { kind: "integer", extra };
  if (t === "number") return { kind: "number", extra };
  if (t === "boolean") return { kind: "boolean", extra };
  return { kind: "string", extra };
}

export function parseTypeNode(node: JsonObj, depth = 0): SchemaTypeNode {
  const extra = extractExtraKeys(node);
  if (typeof node.$ref === "string" && node.$ref.trim()) {
    return { kind: "$ref", ref: node.$ref.trim(), extra };
  }
  const t = typeof node.type === "string" ? node.type.toLowerCase() : "";
  if (t === "array" || isPlainObj(node.items)) {
    const itemType: SchemaTypeNode =
      isPlainObj(node.items) && Object.keys(node.items).length > 0 && depth < 6
        ? parseTypeNode(node.items, depth + 1)
        : { kind: "any" };
    return { kind: "array", itemType, extra };
  }
  if (isMapNode(node)) {
    const keyType: SchemaTypeNode = isPlainObj(node.propertyNames)
      ? parseKeyTypeNode(node.propertyNames)
      : { kind: "string" };
    const valueType: SchemaTypeNode =
      isPlainObj(node.additionalProperties) &&
      Object.keys(node.additionalProperties).length > 0 &&
      depth < 6
        ? parseTypeNode(node.additionalProperties, depth + 1)
        : { kind: "any" };
    return { kind: "map", keyType, valueType, extra };
  }
  if (t === "object" || isPlainObj(node.properties) || Array.isArray(node.allOf)) {
    return {
      kind: "object",
      properties: isPlainObj(node.properties) ? node.properties : {},
      required: Array.isArray(node.required)
        ? node.required.filter((x): x is string => typeof x === "string")
        : undefined,
      extra,
    };
  }
  if (t === "integer") return { kind: "integer", extra };
  if (t === "number") return { kind: "number", extra };
  if (t === "boolean") return { kind: "boolean", extra };
  if (t === "string" || Array.isArray(node.enum)) return { kind: "string", extra };
  return { kind: "any", extra };
}

export function serializeTypeNode(node: SchemaTypeNode, description?: string): JsonObj {
  const base: JsonObj = { ...(node.extra ?? {}) };
  const withDesc = (obj: JsonObj): JsonObj => {
    if (description !== undefined && description !== "") {
      return { ...obj, description };
    }
    return obj;
  };

  switch (node.kind) {
    case "$ref": {
      const ref = node.ref?.trim() || "#/components/schemas/Model";
      return withDesc({ ...base, $ref: ref });
    }
    case "array": {
      return withDesc({
        ...base,
        type: "array",
        items: serializeTypeNode(node.itemType ?? { kind: "string" }),
      });
    }
    case "map": {
      const kt = node.keyType ?? { kind: "string" };
      const vt = node.valueType ?? { kind: "string" };
      const res: JsonObj = {
        ...base,
        type: "object",
        additionalProperties: serializeTypeNode(vt),
      };
      if (kt.kind !== "string") {
        res.propertyNames = serializeTypeNode(kt);
      }
      return withDesc(res);
    }
    case "object": {
      const res: JsonObj = {
        ...base,
        type: "object",
        properties: node.properties ?? {},
      };
      if (node.required && node.required.length > 0) {
        res.required = node.required;
      }
      return withDesc(res);
    }
    case "any": {
      return withDesc({ ...base });
    }
    case "integer":
    case "number":
    case "boolean":
    case "string": {
      return withDesc({ ...base, type: node.kind });
    }
  }
}

export function formatTypeNodeDisplay(node: SchemaTypeNode, schemas: SchemaDoc[], depth = 0): string {
  if (depth > 8) return "any";
  switch (node.kind) {
    case "$ref":
      return node.ref ? resolveRefTarget(node.ref, schemas).label : "$ref";
    case "array":
      return `array<${formatTypeNodeDisplay(node.itemType ?? { kind: "any" }, schemas, depth + 1)}>`;
    case "map": {
      const k = formatTypeNodeDisplay(node.keyType ?? { kind: "string" }, schemas, depth + 1);
      const v = formatTypeNodeDisplay(node.valueType ?? { kind: "any" }, schemas, depth + 1);
      return `map<${k}, ${v}>`;
    }
    default:
      return node.kind;
  }
}

function changeTypeNodeKind(
  prev: SchemaTypeNode,
  nextKind: BaseTypeKind,
  defaultRef: string,
): SchemaTypeNode {
  if (prev.kind === nextKind) return prev;
  switch (nextKind) {
    case "array": {
      const itemType: SchemaTypeNode =
        prev.kind === "map" && prev.valueType
          ? prev.valueType
          : prev.kind === "$ref"
            ? { kind: "$ref", ref: prev.ref || defaultRef }
            : prev.kind === "integer" || prev.kind === "number" || prev.kind === "boolean"
              ? { kind: prev.kind }
              : { kind: "string" };
      return { kind: "array", itemType };
    }
    case "map": {
      const valueType: SchemaTypeNode =
        prev.kind === "array" && prev.itemType
          ? prev.itemType
          : prev.kind === "$ref"
            ? { kind: "$ref", ref: prev.ref || defaultRef }
            : prev.kind === "integer" || prev.kind === "number" || prev.kind === "boolean"
              ? { kind: prev.kind }
              : { kind: "string" };
      return { kind: "map", keyType: { kind: "string" }, valueType };
    }
    case "$ref": {
      const inheritedRef =
        prev.ref ||
        (prev.kind === "array" && prev.itemType?.kind === "$ref" ? prev.itemType.ref : undefined) ||
        (prev.kind === "map" && prev.valueType?.kind === "$ref" ? prev.valueType.ref : undefined) ||
        defaultRef;
      return { kind: "$ref", ref: inheritedRef };
    }
    case "object": {
      return {
        kind: "object",
        properties: prev.properties ?? {},
        required: prev.required,
      };
    }
    case "any": {
      return { kind: "any" };
    }
    default: {
      return { kind: nextKind };
    }
  }
}

function buildRefPointer(existingRef: string, rootJsonHint: string, targetSchema: SchemaDoc): string {
  const name = targetSchema.name || targetSchema.relPath || "Model";
  if (existingRef.startsWith("#/definitions/") || (!existingRef && rootJsonHint.includes("#/definitions/"))) {
    return `#/definitions/${name}`;
  }
  return `#/components/schemas/${name}`;
}

function typeBadgeColor(typeText: string, kindHint?: BaseTypeKind): string {
  if (kindHint === "$ref") return "#06b6d4";
  if (kindHint === "array") return "#0ea5e9";
  if (kindHint === "map" || kindHint === "object") return "#8b5cf6";
  if (kindHint === "integer" || kindHint === "number") return "#10b981";
  if (kindHint === "boolean") return "#f59e0b";
  if (kindHint === "any") return "#64748b";
  if (kindHint === "string") return "#22c55e";

  const lower = typeText.toLowerCase();
  if (lower.startsWith("$ref")) return "#06b6d4";
  if (lower.startsWith("array")) return "#0ea5e9";
  if (lower.startsWith("object") || lower.startsWith("map")) return "#8b5cf6";
  if (lower.startsWith("int") || lower.startsWith("num")) return "#10b981";
  if (lower.startsWith("bool") || lower.startsWith("enum")) return "#f59e0b";
  if (lower === "any") return "#64748b";
  return "#22c55e";
}

function formatSchemaTypeLabel(
  node: JsonObj,
  schemas: SchemaDoc[],
  includeFormat = true,
  depth = 0,
): { label: string; refDoc?: SchemaDoc; refLabel?: string } {
  if (depth > 8) return { label: "any" };
  const directRef = getNodeRef(node);
  if (directRef) {
    const r = resolveRefTarget(directRef, schemas);
    const nullable = node.nullable === true ? " | null" : "";
    return { label: `${r.label}${nullable}`, refDoc: r.doc, refLabel: r.label };
  }
  if (isArrayNode(node)) {
    const inner =
      isPlainObj(node.items) && Object.keys(node.items).length > 0
        ? formatSchemaTypeLabel(node.items, schemas, false, depth + 1)
        : { label: "any" };
    const nullable = node.nullable === true ? " | null" : "";
    return {
      label: `array<${inner.label}>${nullable}`,
      refDoc: inner.refDoc,
      refLabel: inner.refLabel,
    };
  }
  if (isMapNode(node)) {
    const keyInfo = isPlainObj(node.propertyNames)
      ? formatSchemaTypeLabel(node.propertyNames, schemas, false, depth + 1)
      : { label: "string" };
    const valInfo =
      isPlainObj(node.additionalProperties) && Object.keys(node.additionalProperties).length > 0
        ? formatSchemaTypeLabel(node.additionalProperties, schemas, false, depth + 1)
        : { label: "any" };
    return {
      label: `map<${keyInfo.label}, ${valInfo.label}>`,
      refDoc: valInfo.refDoc ?? keyInfo.refDoc,
      refLabel: valInfo.refLabel ?? keyInfo.refLabel,
    };
  }
  const rawType = Array.isArray(node.type)
    ? node.type.filter((x): x is string => typeof x === "string").join(" | ")
    : typeof node.type === "string"
      ? node.type
      : isPlainObj(node.properties) || Array.isArray(node.allOf)
        ? "object"
        : Array.isArray(node.enum)
          ? "enum"
          : "any";
  const fmt =
    includeFormat && typeof node.format === "string" && node.format.trim()
      ? ` (${node.format.trim()})`
      : "";
  const nullable = node.nullable === true ? " | null" : "";
  return { label: `${rawType}${fmt}${nullable}` };
}

function formatConstraints(node: JsonObj): string {
  const parts: string[] = [];
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    const preview = node.enum.slice(0, 6).map((v) => String(v)).join(" | ");
    parts.push(`${tr("枚举", "Enum")}: ${preview}${node.enum.length > 6 ? " …" : ""}`);
  }
  if (node.default !== undefined && node.default !== null && typeof node.default !== "object") {
    parts.push(`${tr("默认", "Default")}: ${String(node.default)}`);
  }
  if (node.example !== undefined && node.example !== null && typeof node.example !== "object") {
    parts.push(`${tr("示例", "Example")}: ${String(node.example)}`);
  }
  if (typeof node.minimum === "number" || typeof node.maximum === "number") {
    parts.push(`${tr("范围", "Range")}: ${node.minimum ?? "-∞"}..${node.maximum ?? "+∞"}`);
  }
  if (typeof node.minLength === "number" || typeof node.maxLength === "number") {
    parts.push(`${tr("长度", "Length")}: ${node.minLength ?? 0}..${node.maxLength ?? "∞"}`);
  }
  return parts.join(" · ");
}

interface LeafInspection {
  childContainer: JsonObj | null;
  isRefBacked: boolean;
  canAddInlineChild: boolean;
  resolvedRefDoc?: SchemaDoc;
  resolvedRefLabel: string;
  sourceModelDoc?: SchemaDoc;
  sourceModelName?: string;
  nextVisited: Set<string>;
  isCycle: boolean;
  fallbackDesc: string;
}

/**
 * Unwraps arbitrarily nested `array` (`items`) and `map` (`additionalProperties`) layers to find
 * either a referenced `$ref` model (expanded as read-only child rows with cycle protection) or
 * an inline `object` container (editable child properties).
 */
function inspectLeafTarget(
  rawNode: JsonObj,
  schemas: SchemaDoc[],
  visitedRefs: Set<string>,
  depth = 0,
): LeafInspection {
  let cur: JsonObj = rawNode;
  let fallbackKeyRefDoc: SchemaDoc | undefined;
  let fallbackKeyRefLabel = "";

  for (let i = 0; i < 6 && depth + i <= 6; i++) {
    const refStr = getNodeRef(cur);
    if (refStr) {
      const r = resolveRefTarget(refStr, schemas);
      const refKey = r.doc?.relPath || refStr;
      if (visitedRefs.has(refKey)) {
        return {
          childContainer: null,
          isRefBacked: true,
          canAddInlineChild: false,
          resolvedRefDoc: r.doc,
          resolvedRefLabel: r.label,
          nextVisited: visitedRefs,
          isCycle: true,
          fallbackDesc: "",
        };
      }
      const nextVisited = new Set(visitedRefs);
      nextVisited.add(refKey);
      const candidate = isPlainObj(cur.properties) ? cur : r.parsed;
      if (!candidate) {
        return {
          childContainer: null,
          isRefBacked: true,
          canAddInlineChild: false,
          resolvedRefDoc: r.doc,
          resolvedRefLabel: r.label,
          nextVisited,
          isCycle: false,
          fallbackDesc: "",
        };
      }
      const merged = mergeAllOf(candidate, schemas, 0);
      if (isPlainObj(merged.properties) && Object.keys(merged.properties).length > 0) {
        return {
          childContainer: merged,
          isRefBacked: true,
          canAddInlineChild: false,
          resolvedRefDoc: r.doc,
          resolvedRefLabel: r.label,
          sourceModelDoc: r.doc,
          sourceModelName: r.label,
          nextVisited,
          isCycle: false,
          fallbackDesc: getNodeDesc(merged),
        };
      }
      if (isArrayNode(merged) || isMapNode(merged)) {
        const nested = inspectLeafTarget(merged, schemas, nextVisited, depth + i + 1);
        return {
          ...nested,
          isRefBacked: true,
          canAddInlineChild: false,
          resolvedRefDoc: nested.resolvedRefDoc ?? r.doc,
          resolvedRefLabel: nested.resolvedRefLabel || r.label,
          sourceModelDoc: nested.sourceModelDoc ?? r.doc,
          sourceModelName: nested.sourceModelName ?? r.label,
          fallbackDesc: nested.fallbackDesc || getNodeDesc(merged),
        };
      }
      return {
        childContainer: null,
        isRefBacked: true,
        canAddInlineChild: false,
        resolvedRefDoc: r.doc,
        resolvedRefLabel: r.label,
        nextVisited,
        isCycle: false,
        fallbackDesc: getNodeDesc(merged),
      };
    }

    if (isArrayNode(cur)) {
      if (isPlainObj(cur.items)) {
        cur = cur.items;
        continue;
      }
      break;
    }

    if (isMapNode(cur)) {
      if (isPlainObj(cur.propertyNames)) {
        const keyRef = getNodeRef(cur.propertyNames);
        if (keyRef && !fallbackKeyRefDoc) {
          const kr = resolveRefTarget(keyRef, schemas);
          fallbackKeyRefDoc = kr.doc;
          fallbackKeyRefLabel = kr.label;
        }
      }
      if (isPlainObj(cur.additionalProperties) && Object.keys(cur.additionalProperties).length > 0) {
        cur = cur.additionalProperties;
        continue;
      }
      break;
    }

    const merged = mergeAllOf(cur, schemas, 0);
    const isObj =
      merged.type === "object" || isPlainObj(merged.properties) || Array.isArray(cur.allOf);
    if (isObj && !isMapNode(merged)) {
      const hasProps = isPlainObj(merged.properties) && Object.keys(merged.properties).length > 0;
      return {
        childContainer: hasProps ? merged : null,
        isRefBacked: false,
        canAddInlineChild: true,
        resolvedRefDoc: fallbackKeyRefDoc,
        resolvedRefLabel: fallbackKeyRefLabel,
        nextVisited: visitedRefs,
        isCycle: false,
        fallbackDesc: "",
      };
    }
    break;
  }

  return {
    childContainer: null,
    isRefBacked: Boolean(fallbackKeyRefDoc),
    canAddInlineChild: false,
    resolvedRefDoc: fallbackKeyRefDoc,
    resolvedRefLabel: fallbackKeyRefLabel,
    nextVisited: visitedRefs,
    isCycle: false,
    fallbackDesc: "",
  };
}

// ---------------------------------------------------------------------------
// Read-only Schema Doc Tree View (Pure Doc / Split / Response Spec)
// ---------------------------------------------------------------------------

interface DocFieldRow {
  pathKey: string;
  name: string;
  depth: number;
  typeText: string;
  typeColor: string;
  required: boolean;
  description: string;
  constraints: string;
  refDoc?: SchemaDoc;
  refLabel?: string;
  hasChildren: boolean;
  childCount: number;
}

function buildDocRows(
  rawNode: JsonObj,
  schemas: SchemaDoc[],
  collapsedMap: Record<string, boolean>,
): { rootSummary: string; rootRefDoc?: SchemaDoc; rootRefLabel?: string; rows: DocFieldRow[] } {
  const rootTypeInfo = formatSchemaTypeLabel(rawNode, schemas, true);
  const rootRef = getNodeRef(rawNode);
  let rootRefDoc = rootTypeInfo.refDoc;
  let rootRefLabel = rootTypeInfo.refLabel;
  const initialVisited = new Set<string>();
  if (rootRef) {
    const r = resolveRefTarget(rootRef, schemas);
    rootRefDoc = r.doc ?? rootRefDoc;
    rootRefLabel = r.label || rootRefLabel;
  }

  const rows: DocFieldRow[] = [];

  const visitObjectProps = (
    objNode: JsonObj,
    parentPath: string,
    depth: number,
    visitedRefs: Set<string>,
  ) => {
    if (depth > 6) return;
    const expandedObj = mergeAllOf(objNode, schemas, 0);
    const props = isPlainObj(expandedObj.properties) ? expandedObj.properties : null;
    if (!props) return;
    const reqSet = new Set<string>(
      Array.isArray(expandedObj.required)
        ? expandedObj.required.filter((x): x is string => typeof x === "string")
        : [],
    );

    for (const [key, val] of Object.entries(props)) {
      const propObj = isPlainObj(val) ? val : {};
      const pathKey = parentPath ? `${parentPath}.${key}` : key;
      const typeInfo = formatSchemaTypeLabel(propObj, schemas, true);
      const leaf = inspectLeafTarget(propObj, schemas, visitedRefs, depth);
      const effectiveDesc = getNodeDesc(propObj) || leaf.fallbackDesc;

      const childCount =
        leaf.childContainer && isPlainObj(leaf.childContainer.properties)
          ? Object.keys(leaf.childContainer.properties).length
          : 0;
      const hasChildren = childCount > 0 && depth < 6;
      const defaultCollapsed = depth >= 2;
      const isCollapsed = pathKey in collapsedMap ? collapsedMap[pathKey] : defaultCollapsed;
      const baseConstraints = formatConstraints(propObj);
      const constraints = [baseConstraints, leaf.isCycle ? tr("↻ 递归引用", "↻ Recursive Ref") : ""]
        .filter(Boolean)
        .join(" · ");

      rows.push({
        pathKey,
        name: key,
        depth,
        typeText: typeInfo.label,
        typeColor: typeBadgeColor(
          typeInfo.refLabel && !typeInfo.label.startsWith("array<") && !typeInfo.label.startsWith("map<")
            ? `$ref:${typeInfo.label}`
            : typeInfo.label,
        ),
        required: reqSet.has(key),
        description: effectiveDesc,
        constraints,
        refDoc: typeInfo.refDoc ?? leaf.resolvedRefDoc,
        refLabel: typeInfo.refLabel ?? (leaf.resolvedRefLabel || undefined),
        hasChildren,
        childCount,
      });

      if (hasChildren && !isCollapsed && leaf.childContainer) {
        visitObjectProps(leaf.childContainer, pathKey, depth + 1, leaf.nextVisited);
      }
    }
  };

  const rootLeaf = inspectLeafTarget(rawNode, schemas, initialVisited, 0);
  if (rootLeaf.childContainer) {
    const startPrefix = isArrayNode(rawNode) ? "items" : isMapNode(rawNode) ? "value" : "";
    visitObjectProps(rootLeaf.childContainer, startPrefix, 0, rootLeaf.nextVisited);
  }

  return {
    rootSummary: rootTypeInfo.label,
    rootRefDoc: rootRefDoc ?? rootLeaf.resolvedRefDoc,
    rootRefLabel: rootRefLabel ?? (rootLeaf.resolvedRefLabel || undefined),
    rows,
  };
}

export function SchemaDocTreeView(props: {
  schemaJson: () => string;
  schemaRef?: string;
  compact?: boolean;
}) {
  const collapsed = signal<Record<string, boolean>>({});

  const parsedModel = computed(() => {
    const raw = (props.schemaJson() ?? "").trim();
    const schemas = project()?.schemas ?? [];
    if (!raw) return null;
    const parsed = parseSchemaJsonCached(raw);
    if (!parsed) return null;
    return buildDocRows(parsed, schemas, collapsed());
  });

  const toggleCollapse = (pathKey: string, depth: number) => {
    collapsed.update((prev) => {
      const cur = pathKey in prev ? prev[pathKey] : depth >= 2;
      return { ...prev, [pathKey]: !cur };
    });
  };

  const refBadgeLabel = computed(() => {
    const m = parsedModel();
    if (m?.rootRefLabel) return m.rootRefLabel;
    if (props.schemaRef) {
      return props.schemaRef.split("/").pop()?.replace(/\.schema\.yaml$|\.yaml$/i, "") ?? props.schemaRef;
    }
    return "";
  });

  const resolvedRootRefDoc = computed(() => {
    const m = parsedModel();
    if (m?.rootRefDoc) return m.rootRefDoc;
    if (props.schemaRef) {
      return resolveRefTarget(props.schemaRef, project()?.schemas ?? []).doc;
    }
    return undefined;
  });

  return (
    <View testID="schema-doc-tree" class="border border-border rounded-md overflow-hidden bg-background/50">
      <If
        when={parsedModel()}
        else={
          <View class="px-3 py-2.5">
            <Text class="text-xs text-muted-foreground">
              {tr("暂无结构化字段定义", "No structured field definitions")}
            </Text>
          </View>
        }
      >
        {(model) => (
          <View>
            {/* Root summary bar */}
            <View class="px-3 py-1.5 bg-muted/50 border-b border-border flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2 min-w-0 flex-1 overflow-hidden">
                <Text
                  class="text-[11px] font-mono font-semibold text-foreground line-clamp-1 min-w-0 shrink"
                  style={{ textOverflow: "ellipsis-middle" }}
                >
                  {model().rootSummary}
                </Text>
                <If when={Boolean(refBadgeLabel())}>
                  <Button
                    onPress={() => {
                      const doc = resolvedRootRefDoc();
                      if (doc) openSchemaTab(doc);
                    }}
                    class="px-1.5 py-0.5 rounded bg-violet-500/12 hover:bg-violet-500/20 border border-violet-500/30 shrink-0 max-w-48 overflow-hidden"
                  >
                    <Text
                      class="text-[10px] font-mono text-violet-600 dark:text-violet-400 line-clamp-1 min-w-0"
                      style={{ textOverflow: "ellipsis-middle" }}
                    >
                      $ref → {refBadgeLabel()}
                    </Text>
                  </Button>
                </If>
              </View>
              <Text class="text-[10px] font-mono text-muted-foreground shrink-0">
                {model().rows.length > 0
                  ? tr(`${model().rows.length} 个字段`, `${model().rows.length} fields`)
                  : tr("空对象", "Empty object")}
              </Text>
            </View>

            <If
              when={model().rows.length > 0}
              else={
                <View class="px-3 py-2.5">
                  <Text class="text-xs text-muted-foreground">
                    {model().rootSummary} · {tr("无字段定义", "No fields defined")}
                  </Text>
                </View>
              }
            >
              <If when={!props.compact}>
                <View class="flex-row px-3 py-1 bg-muted/30 border-b border-border/70 gap-2">
                  <Text class="w-48 text-[10px] font-semibold text-muted-foreground shrink-0">{tr("字段名", "Field")}</Text>
                  <Text class="w-52 text-[10px] font-semibold text-muted-foreground shrink-0">{tr("类型", "Type")}</Text>
                  <Text class="w-12 text-[10px] font-semibold text-muted-foreground shrink-0">{tr("必填", "Req")}</Text>
                  <Text class="flex-1 min-w-0 text-[10px] font-semibold text-muted-foreground">
                    {tr("说明与约束", "Description & Constraints")}
                  </Text>
                </View>
              </If>
              <Each of={model().rows} key={(r) => r.pathKey}>
                {(row) => {
                  const isCollapsed = () => {
                    const map = collapsed();
                    return row().pathKey in map ? map[row().pathKey] : row().depth >= 2;
                  };
                  return (
                    <If
                      when={!props.compact}
                      else={
                        <View
                          class="px-3 py-1.5 border-b border-border/40 gap-0.5"
                          style={{ paddingLeft: 12 + row().depth * 14 }}
                        >
                          <View class="flex-row items-center justify-between gap-2 min-w-0 overflow-hidden">
                            <View class="flex-row items-center gap-1 min-w-0 flex-1 overflow-hidden">
                              <If when={row().hasChildren}>
                                <Button
                                  onPress={() => toggleCollapse(row().pathKey, row().depth)}
                                  class="size-4 items-center justify-center rounded hover:bg-accent shrink-0"
                                >
                                  <Text class="text-[10px] text-muted-foreground">
                                    {isCollapsed() ? "▸" : "▾"}
                                  </Text>
                                </Button>
                              </If>
                              <Text class="text-xs font-mono font-semibold text-foreground line-clamp-1 min-w-0 shrink">
                                {row().name}
                              </Text>
                              <If when={row().required}>
                                <Text class="text-[10px] font-bold text-destructive shrink-0">*</Text>
                              </If>
                            </View>
                            <If
                              when={Boolean(row().refDoc)}
                              else={
                                <Text
                                  class="text-[11px] font-mono shrink-0 max-w-44 line-clamp-1"
                                  style={{ color: row().typeColor, textOverflow: "ellipsis-middle" }}
                                >
                                  {row().typeText}
                                </Text>
                              }
                            >
                              <Button
                                onPress={() => {
                                  const doc = row().refDoc;
                                  if (doc) openSchemaTab(doc);
                                }}
                                class="px-1.5 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 shrink-0 max-w-44 overflow-hidden flex-row items-center"
                              >
                                <Text
                                  class="text-[10px] font-mono text-cyan-600 dark:text-cyan-400 line-clamp-1 min-w-0 shrink"
                                  style={{ textOverflow: "ellipsis-middle" }}
                                >
                                  {row().typeText} ↗
                                </Text>
                              </Button>
                            </If>
                          </View>
                          <If when={Boolean(row().description || row().constraints)}>
                            <Text class="text-[11px] text-muted-foreground">
                              {[row().description, row().constraints].filter(Boolean).join(" · ")}
                            </Text>
                          </If>
                        </View>
                      }
                    >
                      <View class="flex-row px-3 py-1.5 border-b border-border/40 gap-2 items-center hover:bg-accent/30">
                        <View
                          class="w-48 shrink-0 flex-row items-center gap-1 min-w-0 overflow-hidden"
                          style={{ paddingLeft: row().depth * 14 }}
                        >
                          <If
                            when={row().hasChildren}
                            else={<View class="w-4 shrink-0" />}
                          >
                            <Button
                              onPress={() => toggleCollapse(row().pathKey, row().depth)}
                              class="size-4 items-center justify-center rounded hover:bg-accent shrink-0"
                            >
                              <Text class="text-[10px] text-muted-foreground">
                                {isCollapsed() ? "▸" : "▾"}
                              </Text>
                            </Button>
                          </If>
                          <Text class="text-xs font-mono font-semibold text-foreground flex-1 min-w-0 line-clamp-1">
                            {row().name}
                          </Text>
                        </View>

                        <View class="w-52 shrink-0 flex-row items-center gap-1 min-w-0 overflow-hidden">
                          <If
                            when={Boolean(row().refDoc)}
                            else={
                              <Text
                                class="text-[11px] font-mono line-clamp-1 flex-1 min-w-0"
                                style={{ color: row().typeColor, textOverflow: "ellipsis-middle" }}
                              >
                                {row().typeText}
                              </Text>
                            }
                          >
                            <Button
                              onPress={() => {
                                const doc = row().refDoc;
                                if (doc) openSchemaTab(doc);
                              }}
                              class="px-1.5 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 max-w-full min-w-0 overflow-hidden flex-row items-center"
                            >
                              <Text
                                class="text-[10px] font-mono text-cyan-600 dark:text-cyan-400 line-clamp-1 min-w-0 shrink"
                                style={{ textOverflow: "ellipsis-middle" }}
                              >
                                {row().typeText} ↗
                              </Text>
                            </Button>
                          </If>
                        </View>

                        <View class="w-12 shrink-0">
                          <Text
                            class={
                              row().required
                                ? "text-[10px] font-semibold text-destructive"
                                : "text-[10px] text-muted-foreground"
                            }
                          >
                            {row().required ? tr("必填", "Required") : tr("可选", "Optional")}
                          </Text>
                        </View>

                        <Text class="flex-1 min-w-0 text-xs text-muted-foreground">
                          {[row().description, row().constraints].filter(Boolean).join(" · ") || "-"}
                        </Text>
                      </View>
                    </If>
                  );
                }}
              </Each>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Recursive Schema Type Composer Popover (`array<a>`, `map<a, b>`, `$ref`)
// ---------------------------------------------------------------------------

const BASE_TYPE_ROWS: BaseTypeKind[][] = [
  ["string", "integer", "number"],
  ["boolean", "object", "any"],
  ["array", "map", "$ref"],
];

const MAP_KEY_KINDS: MapKeyKind[] = ["string", "integer", "number", "boolean", "$ref"];

function RefModelSelector(props: {
  slotPath: string;
  selectedRef: () => string;
  schemas: () => SchemaDoc[];
  searchValue: () => string;
  onSearchChange: (q: string) => void;
  onSelectSchema: (doc: SchemaDoc) => void;
  onJumpSchema: (doc: SchemaDoc) => void;
}) {
  const resolvedCurrent = computed(() => {
    const r = props.selectedRef();
    return r ? resolveRefTarget(r, props.schemas()) : null;
  });

  const filtered = computed(() => {
    const q = props.searchValue().trim().toLowerCase();
    const all = props.schemas();
    if (!q) return all;
    return all.filter(
      (s) =>
        (s.name ?? "").toLowerCase().includes(q) ||
        (s.description ?? "").toLowerCase().includes(q),
    );
  });

  const listHeight = computed(() => {
    const count = filtered().length;
    if (count === 0) return 44;
    return Math.min(144, count * 28 + 8);
  });

  return (
    <View class="mt-1 gap-1.5 p-2 rounded-md bg-muted/35 border border-border/80">
      <View class="flex-row items-center justify-between gap-1.5">
        <Text class="text-[10px] font-semibold text-cyan-600 dark:text-cyan-400">
          {tr("引用数据模型 ($ref)", "Reference Model ($ref)")}
        </Text>
        <If when={Boolean(resolvedCurrent()?.doc)}>
          <Button
            onPress={() => {
              const doc = resolvedCurrent()?.doc;
              if (doc) props.onJumpSchema(doc);
            }}
            class="px-1.5 py-0.5 rounded bg-cyan-500/12 hover:bg-cyan-500/20 border border-cyan-500/30"
          >
            <Text class="text-[10px] font-mono text-cyan-600 dark:text-cyan-400">
              {tr("打开模型 ↗", "Open Model ↗")}
            </Text>
          </Button>
        </If>
      </View>

      <Input
        testID={`type-ref-search-${props.slotPath}`}
        value={props.searchValue()}
        placeholder={tr("搜索引用模型...", "Search models to reference...")}
        onChange={(e) => props.onSearchChange(e.value)}
        class="h-7 px-2 text-xs bg-background text-foreground border border-input rounded"
      />

      <List
        each={filtered()}
        keyExtractor={(s) => s.relPath || s.name || ""}
        contentClass="gap-0.5 py-0.5"
        style={{ height: listHeight() }}
        empty={
          <View class="h-10 items-center justify-center">
            <Text class="text-[11px] text-muted-foreground">
              {props.schemas().length === 0
                ? tr("当前项目暂无可引用模型", "No models available in this project")
                : tr("未找到匹配模型", "No matching models")}
            </Text>
          </View>
        }
      >
        {(item) => {
          const isSelected = () => {
            const cur = resolvedCurrent()?.doc;
            if (cur) return cur.relPath === item().relPath;
            return Boolean(props.selectedRef()) && item().name === props.selectedRef().split("/").pop();
          };
          return (
            <Button
              testID={`type-ref-opt-${props.slotPath}-${item().name || item().relPath}`}
              onPress={() => props.onSelectSchema(item())}
              class={
                isSelected()
                  ? "h-7 px-2 rounded bg-primary/15 border border-primary/40 flex-row items-center justify-between gap-2 overflow-hidden"
                  : "h-7 px-2 rounded hover:bg-accent/70 flex-row items-center justify-between gap-2 overflow-hidden"
              }
            >
              <Text
                class={
                  isSelected()
                    ? "text-[11px] font-mono font-semibold text-primary line-clamp-1 flex-1 min-w-0"
                    : "text-[11px] font-mono text-popover-foreground line-clamp-1 flex-1 min-w-0"
                }
                style={{ textOverflow: "ellipsis-middle" }}
              >
                {item().name || item().relPath}
              </Text>
              <If when={isSelected()}>
                <Text class="text-[11px] font-bold text-primary shrink-0">✓</Text>
              </If>
            </Button>
          );
        }}
      </List>
    </View>
  );
}

function TypeNodeComposer(props: {
  node: () => SchemaTypeNode;
  slotPath: string;
  depth: number;
  schemas: () => SchemaDoc[];
  rootJsonHint: () => string;
  searchBySlot: () => Record<string, string>;
  onSearchSlot: (slotPath: string, query: string) => void;
  onChangeNode: (next: SchemaTypeNode, shouldClose?: boolean) => void;
  onJumpSchema: (doc: SchemaDoc) => void;
}) {
  const defaultRef = () => {
    const first = props.schemas()[0];
    return first ? buildRefPointer("", props.rootJsonHint(), first) : "#/components/schemas/Model";
  };

  const selectBaseKind = (kind: BaseTypeKind) => {
    const next = changeTypeNodeKind(props.node(), kind, defaultRef());
    const autoClose =
      props.depth === 0 && kind !== "array" && kind !== "map" && kind !== "$ref";
    props.onChangeNode(next, autoClose);
  };

  const selectMapKeyKind = (keyKind: MapKeyKind) => {
    const cur = props.node();
    const curKey = cur.keyType ?? { kind: "string" };
    const nextKey: SchemaTypeNode =
      keyKind === "$ref"
        ? { kind: "$ref", ref: curKey.ref || defaultRef() }
        : { kind: keyKind };
    props.onChangeNode({ ...cur, kind: "map", keyType: nextKey }, false);
  };

  return (
    <View class="gap-1.5">
      {/* 3x3 Base Type Grid — only fundamental kinds (`array`, `map`, `$ref`, primitives, `object`, `any`) */}
      <View class="gap-1">
        {BASE_TYPE_ROWS.map((rowKinds) => (
          <View class="flex-row items-center gap-1">
            {rowKinds.map((kind) => {
              const active = () => props.node().kind === kind;
              return (
                <Button
                  testID={`type-opt-${props.slotPath}-${kind}`}
                  onPress={() => selectBaseKind(kind)}
                  class={
                    active()
                      ? "flex-1 h-7 px-1.5 rounded-md bg-primary/15 border border-primary/45 items-center justify-center"
                      : "flex-1 h-7 px-1.5 rounded-md bg-background/70 hover:bg-accent/70 border border-border items-center justify-center"
                  }
                >
                  <Text
                    style={{ color: active() ? undefined : typeBadgeColor(kind, kind) }}
                    class={
                      active()
                        ? "text-[11px] font-mono font-semibold text-primary"
                        : "text-[11px] font-mono font-medium"
                    }
                  >
                    {kind}
                  </Text>
                </Button>
              );
            })}
          </View>
        ))}
      </View>

      {/* Direct `$ref` Model Selector */}
      <If when={props.node().kind === "$ref"}>
        <RefModelSelector
          slotPath={props.slotPath}
          selectedRef={() => props.node().ref ?? ""}
          schemas={props.schemas}
          searchValue={() => props.searchBySlot()[props.slotPath] ?? ""}
          onSearchChange={(q) => props.onSearchSlot(props.slotPath, q)}
          onSelectSchema={(doc) => {
            const cur = props.node();
            const nextRef = buildRefPointer(cur.ref ?? "", props.rootJsonHint(), doc);
            props.onChangeNode({ ...cur, kind: "$ref", ref: nextRef }, false);
          }}
          onJumpSchema={props.onJumpSchema}
        />
      </If>

      {/* Nested `array<a>` Element Subtype */}
      <If when={props.node().kind === "array" && props.depth < 5}>
        <View class="mt-1 pl-2.5 border-l-2 border-sky-500/45 gap-1.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-[10px] font-semibold text-sky-600 dark:text-sky-400">
              {tr("元素子类型 (array<a>)", "Item Subtype (array<a>)")}
            </Text>
            <Text class="text-[10px] font-mono text-muted-foreground">
              {formatTypeNodeDisplay(props.node().itemType ?? { kind: "string" }, props.schemas())}
            </Text>
          </View>
          <TypeNodeComposer
            node={() => props.node().itemType ?? { kind: "string" }}
            slotPath={`${props.slotPath}.item`}
            depth={props.depth + 1}
            schemas={props.schemas}
            rootJsonHint={props.rootJsonHint}
            searchBySlot={props.searchBySlot}
            onSearchSlot={props.onSearchSlot}
            onChangeNode={(nextItem) =>
              props.onChangeNode({ ...props.node(), kind: "array", itemType: nextItem }, false)
            }
            onJumpSchema={props.onJumpSchema}
          />
        </View>
      </If>

      {/* Nested `map<a, b>` Key & Value Subtypes */}
      <If when={props.node().kind === "map" && props.depth < 5}>
        <View class="mt-1 pl-2.5 border-l-2 border-violet-500/45 gap-2">
          {/* Map Key Type (a) */}
          <View class="gap-1">
            <Text class="text-[10px] font-semibold text-violet-600 dark:text-violet-400">
              {tr("Key 类型 (a)", "Key Type (a)")}
            </Text>
            <View class="flex-row items-center gap-1">
              {MAP_KEY_KINDS.map((k) => {
                const active = () => (props.node().keyType?.kind ?? "string") === k;
                return (
                  <Button
                    testID={`type-key-opt-${props.slotPath}-${k}`}
                    onPress={() => selectMapKeyKind(k)}
                    class={
                      active()
                        ? "flex-1 h-6 px-1 rounded bg-primary/15 border border-primary/45 items-center justify-center"
                        : "flex-1 h-6 px-1 rounded bg-background/70 hover:bg-accent/70 border border-border items-center justify-center"
                    }
                  >
                    <Text
                      style={{ color: active() ? undefined : typeBadgeColor(k, k) }}
                      class={
                        active()
                          ? "text-[10px] font-mono font-semibold text-primary"
                          : "text-[10px] font-mono font-medium"
                      }
                    >
                      {k}
                    </Text>
                  </Button>
                );
              })}
            </View>
            <If when={(props.node().keyType?.kind ?? "string") === "$ref"}>
              <RefModelSelector
                slotPath={`${props.slotPath}.key`}
                selectedRef={() => props.node().keyType?.ref ?? ""}
                schemas={props.schemas}
                searchValue={() => props.searchBySlot()[`${props.slotPath}.key`] ?? ""}
                onSearchChange={(q) => props.onSearchSlot(`${props.slotPath}.key`, q)}
                onSelectSchema={(doc) => {
                  const cur = props.node();
                  const curKey = cur.keyType ?? { kind: "$ref" };
                  const nextRef = buildRefPointer(curKey.ref ?? "", props.rootJsonHint(), doc);
                  props.onChangeNode(
                    { ...cur, kind: "map", keyType: { kind: "$ref", ref: nextRef } },
                    false,
                  );
                }}
                onJumpSchema={props.onJumpSchema}
              />
            </If>
          </View>

          {/* Map Value Subtype (b) */}
          <View class="gap-1">
            <View class="flex-row items-center justify-between">
              <Text class="text-[10px] font-semibold text-violet-600 dark:text-violet-400">
                {tr("Value 子类型 (b)", "Value Subtype (b)")}
              </Text>
              <Text class="text-[10px] font-mono text-muted-foreground">
                {formatTypeNodeDisplay(props.node().valueType ?? { kind: "string" }, props.schemas())}
              </Text>
            </View>
            <TypeNodeComposer
              node={() => props.node().valueType ?? { kind: "string" }}
              slotPath={`${props.slotPath}.val`}
              depth={props.depth + 1}
              schemas={props.schemas}
              rootJsonHint={props.rootJsonHint}
              searchBySlot={props.searchBySlot}
              onSearchSlot={props.onSearchSlot}
              onChangeNode={(nextVal) =>
                props.onChangeNode({ ...props.node(), kind: "map", valueType: nextVal }, false)
              }
              onJumpSchema={props.onJumpSchema}
            />
          </View>
        </View>
      </If>
    </View>
  );
}

function SchemaTypePicker(props: {
  pickerId: string;
  triggerTestID: string;
  activePickerId: () => string | null;
  onSetActivePickerId: (id: string | null) => void;
  typeNode: () => SchemaTypeNode;
  displayLabel: () => string;
  schemas: () => SchemaDoc[];
  rootJsonHint: () => string;
  searchBySlot: () => Record<string, string>;
  onSearchSlot: (slotPath: string, query: string) => void;
  onChangeTypeNode: (next: SchemaTypeNode) => void;
  triggerClass?: string;
  popoverClass?: string;
}) {
  const isOpen = () => props.activePickerId() === props.pickerId;

  const closeAndJump = (doc: SchemaDoc) => {
    props.onSetActivePickerId(null);
    openSchemaTab(doc);
  };

  return (
    <Popover
      open={isOpen()}
      onOpenChange={(e) => props.onSetActivePickerId(e.open ? props.pickerId : null)}
      placement="bottom"
      align="start"
      offset={6}
      margin={10}
      class={props.popoverClass ?? "flex-1 min-w-0"}
      popupClass="w-80 bg-popover border border-border rounded-lg shadow-2xl p-2.5 gap-2"
      trigger={
        <View
          testID={props.triggerTestID}
          class={
            props.triggerClass ??
            "w-full min-w-0 h-7 px-2 rounded bg-background hover:bg-accent/50 border border-input flex-row items-center justify-between gap-1 overflow-hidden"
          }
        >
          <Text
            class="text-[11px] font-mono font-medium line-clamp-1 flex-1 min-w-0"
            style={{
              color: typeBadgeColor(props.displayLabel(), props.typeNode().kind),
              textOverflow: "ellipsis-middle",
            }}
          >
            {props.displayLabel()}
          </Text>
          <Text class="text-[9px] text-muted-foreground shrink-0">▾</Text>
        </View>
      }
    >
      <If when={isOpen()}>
        <View class="gap-2">
          {/* Live Type Signature Header */}
          <View class="flex-row items-center justify-between gap-2 pb-1.5 border-b border-border/80">
            <View class="flex-1 min-w-0">
              <Text class="text-[10px] text-muted-foreground">{tr("类型表达式", "Type Expression")}</Text>
              <Text
                class="text-xs font-mono font-semibold line-clamp-2"
                style={{ color: typeBadgeColor(props.displayLabel(), props.typeNode().kind) }}
              >
                {props.displayLabel()}
              </Text>
            </View>
            <Button
              testID="type-picker-done-btn"
              onPress={() => props.onSetActivePickerId(null)}
              class="h-6 px-2.5 rounded bg-primary/15 hover:bg-primary/25 border border-primary/40 items-center justify-center shrink-0"
            >
              <Text class="text-[11px] font-semibold text-primary">{tr("完成", "Done")}</Text>
            </Button>
          </View>

          <Scroll class="max-h-96">
            <View class="pr-0.5">
              <TypeNodeComposer
                node={props.typeNode}
                slotPath="root"
                depth={0}
                schemas={props.schemas}
                rootJsonHint={props.rootJsonHint}
                searchBySlot={props.searchBySlot}
                onSearchSlot={props.onSearchSlot}
                onChangeNode={(next, shouldClose) => {
                  props.onChangeTypeNode(next);
                  if (shouldClose) props.onSetActivePickerId(null);
                }}
                onJumpSchema={closeAndJump}
              />
            </View>
          </Scroll>
        </View>
      </If>
    </Popover>
  );
}

// ---------------------------------------------------------------------------
// Interactive Visual Schema Tree Editor (used in SchemaEditor.tsx)
// ---------------------------------------------------------------------------

interface EditableFieldRow {
  path: string[];
  pathId: string;
  depth: number;
  name: string;
  typeNode: SchemaTypeNode;
  displayTypeLabel: string;
  resolvedRefDoc?: SchemaDoc;
  resolvedRefLabel: string;
  required: boolean;
  description: string;
  format: string;
  constraints: string;
  hasExpandableChildren: boolean;
  isCollapsed: boolean;
  defaultCollapsed: boolean;
  canAddInlineChild: boolean;
  childCount: number;
  isCycle: boolean;
  readOnly: boolean;
  sourceModelDoc?: SchemaDoc;
  sourceModelName?: string;
}

function flattenEditableFields(
  rootObj: JsonObj,
  schemas: SchemaDoc[],
  collapsedMap: Record<string, boolean>,
): EditableFieldRow[] {
  const out: EditableFieldRow[] = [];

  const walk = (
    container: JsonObj,
    parentPath: string[],
    depth: number,
    readOnly: boolean,
    visitedRefs: Set<string>,
    sourceModelDoc?: SchemaDoc,
    sourceModelName?: string,
  ) => {
    if (depth > 6) return;
    const expandedContainer = mergeAllOf(container, schemas, 0);
    const props = isPlainObj(expandedContainer.properties) ? expandedContainer.properties : null;
    if (!props) return;
    const reqSet = new Set<string>(
      Array.isArray(expandedContainer.required)
        ? expandedContainer.required.filter((x): x is string => typeof x === "string")
        : [],
    );

    for (const [key, val] of Object.entries(props)) {
      const propObj = isPlainObj(val) ? val : {};
      const path = [...parentPath, key];
      const pathId = path.join(".");
      const typeNode = parseTypeNode(propObj);
      const displayTypeLabel = formatTypeNodeDisplay(typeNode, schemas);
      const leaf = inspectLeafTarget(propObj, schemas, visitedRefs, depth);

      const childCount =
        leaf.childContainer && isPlainObj(leaf.childContainer.properties)
          ? Object.keys(leaf.childContainer.properties).length
          : 0;
      const hasExpandableChildren = childCount > 0 && depth < 6;
      const defaultCollapsed = leaf.isRefBacked ? depth >= 1 : readOnly && depth >= 2;
      const isCollapsed = pathId in collapsedMap ? collapsedMap[pathId] : defaultCollapsed;
      const canAddInlineChild = !readOnly && leaf.canAddInlineChild;

      out.push({
        path,
        pathId,
        depth,
        name: key,
        typeNode,
        displayTypeLabel,
        resolvedRefDoc: leaf.resolvedRefDoc,
        resolvedRefLabel: leaf.resolvedRefLabel,
        required: reqSet.has(key),
        description: getNodeDesc(propObj),
        format: typeof propObj.format === "string" ? propObj.format : "",
        constraints: formatConstraints(propObj),
        hasExpandableChildren,
        isCollapsed,
        defaultCollapsed,
        canAddInlineChild,
        childCount,
        isCycle: leaf.isCycle,
        readOnly,
        sourceModelDoc,
        sourceModelName,
      });

      if (hasExpandableChildren && !isCollapsed && leaf.childContainer) {
        walk(
          leaf.childContainer,
          path,
          depth + 1,
          readOnly || leaf.isRefBacked,
          leaf.nextVisited,
          leaf.sourceModelDoc ?? sourceModelDoc,
          leaf.sourceModelName ?? sourceModelName,
        );
      }
    }
  };

  const rootLeaf = inspectLeafTarget(rootObj, schemas, new Set<string>(), 0);
  if (rootLeaf.childContainer) {
    const startPath = rootLeaf.isRefBacked && (isArrayNode(rootObj) || isMapNode(rootObj)) ? ["items"] : [];
    walk(
      rootLeaf.childContainer,
      startPath,
      0,
      rootLeaf.isRefBacked,
      rootLeaf.nextVisited,
      rootLeaf.sourceModelDoc,
      rootLeaf.sourceModelName,
    );
  }
  return out;
}

function cloneJsonObj(raw: string): JsonObj {
  try {
    const parsed = JSON.parse(raw);
    if (isPlainObj(parsed)) return JSON.parse(JSON.stringify(parsed)) as JsonObj;
  } catch {
    // fallback to clean object
  }
  return { type: "object", properties: {} };
}

/**
 * Steps through nested `array` (`items`) and `map` (`additionalProperties`) wrappers to reach the
 * leaf inline `{ type: "object", properties: ... }` container.
 */
function unwrapContainerForEdit(node: JsonObj): JsonObj {
  let cur = node;
  for (let i = 0; i < 6; i++) {
    if (isArrayNode(cur)) {
      if (!isPlainObj(cur.items)) {
        cur.items = { type: "object", properties: {} };
      }
      cur = cur.items as JsonObj;
      continue;
    }
    if (isMapNode(cur)) {
      if (!isPlainObj(cur.additionalProperties)) {
        cur.additionalProperties = { type: "object", properties: {} };
      }
      cur = cur.additionalProperties as JsonObj;
      continue;
    }
    break;
  }
  if (!isPlainObj(cur.properties)) cur.properties = {};
  return cur;
}

function getTargetContainer(root: JsonObj, parentPath: string[]): JsonObj {
  let cur = unwrapContainerForEdit(root);
  for (const seg of parentPath) {
    if (!isPlainObj(cur.properties)) cur.properties = {};
    const props = cur.properties as JsonObj;
    const child = isPlainObj(props[seg]) ? (props[seg] as JsonObj) : {};
    cur = unwrapContainerForEdit(child);
  }
  if (!isPlainObj(cur.properties)) cur.properties = {};
  return cur;
}

export function VisualSchemaEditor(props: {
  schemaJson: () => string;
  onChange: (nextJson: string) => void;
}) {
  const collapsed = signal<Record<string, boolean>>({});
  const activeTypePickerId = signal<string | null>(null);
  const refSearchBySlot = signal<Record<string, string>>({});

  const setActivePicker = (id: string | null) => {
    if (id !== activeTypePickerId()) {
      refSearchBySlot.set({});
    }
    activeTypePickerId.set(id);
  };

  const setSlotSearch = (slotPath: string, query: string) => {
    refSearchBySlot.update((prev) => ({ ...prev, [slotPath]: query }));
  };

  const schemas = computed(() => project()?.schemas ?? []);
  const parsedRoot = computed<JsonObj>(() => cloneJsonObj(props.schemaJson()));
  const rootTypeNode = computed<SchemaTypeNode>(() => parseTypeNode(parsedRoot()));
  const rootDisplayLabel = computed(() => formatTypeNodeDisplay(rootTypeNode(), schemas()));
  const rootLeafInfo = computed(() =>
    inspectLeafTarget(parsedRoot(), schemas(), new Set<string>(), 0),
  );

  const rows = computed(() =>
    flattenEditableFields(parsedRoot(), schemas(), collapsed()),
  );

  const ownFieldCount = computed(() => {
    const leaf = rootLeafInfo();
    if (leaf.childContainer && isPlainObj(leaf.childContainer.properties)) {
      return Object.keys(leaf.childContainer.properties).length;
    }
    return rows().length;
  });

  const canAddRootField = computed(() => rootLeafInfo().canAddInlineChild);
  const showFieldTable = computed(
    () => canAddRootField() || rows().length > 0 || rootTypeNode().kind === "object",
  );

  const commit = (mutator: (root: JsonObj) => void) => {
    const next = cloneJsonObj(props.schemaJson());
    mutator(next);
    props.onChange(JSON.stringify(next, null, 2));
  };

  const updateRootTypeNode = (nextNode: SchemaTypeNode) => {
    const curDesc =
      typeof parsedRoot().description === "string" ? (parsedRoot().description as string) : undefined;
    const serialized = serializeTypeNode(nextNode, curDesc);
    props.onChange(JSON.stringify(serialized, null, 2));
  };

  const addFieldAt = (parentPath: string[]) => {
    commit((root) => {
      const leaf = inspectLeafTarget(root, schemas(), new Set<string>(), 0);
      if (parentPath.length === 0 && !leaf.canAddInlineChild) {
        root.type = "object";
      }
      const container = getTargetContainer(root, parentPath);
      const propMap = container.properties as JsonObj;
      let idx = Object.keys(propMap).length + 1;
      let name = `field_${idx}`;
      while (name in propMap) {
        idx += 1;
        name = `field_${idx}`;
      }
      propMap[name] = { type: "string", description: "" };
    });
  };

  const renameField = (path: string[], nextNameRaw: string) => {
    const nextName = nextNameRaw.trim();
    const oldName = path[path.length - 1];
    if (!nextName || nextName === oldName) return;
    commit((root) => {
      const container = getTargetContainer(root, path.slice(0, -1));
      const propMap = container.properties as JsonObj;
      if (!(oldName in propMap) || nextName in propMap) return;
      const rebuilt: JsonObj = {};
      for (const [k, v] of Object.entries(propMap)) {
        rebuilt[k === oldName ? nextName : k] = v;
      }
      container.properties = rebuilt;
      if (Array.isArray(container.required)) {
        container.required = container.required.map((r) => (r === oldName ? nextName : r));
      }
    });
  };

  const updateFieldTypeNode = (path: string[], nextNode: SchemaTypeNode) => {
    const fieldName = path[path.length - 1];
    commit((root) => {
      const container = getTargetContainer(root, path.slice(0, -1));
      const propMap = container.properties as JsonObj;
      const existing = isPlainObj(propMap[fieldName]) ? (propMap[fieldName] as JsonObj) : {};
      const desc = typeof existing.description === "string" ? existing.description : undefined;
      propMap[fieldName] = serializeTypeNode(nextNode, desc);
    });
  };

  const updateFieldRequired = (path: string[], req: boolean) => {
    const fieldName = path[path.length - 1];
    commit((root) => {
      const container = getTargetContainer(root, path.slice(0, -1));
      const list = Array.isArray(container.required)
        ? container.required.filter((x): x is string => typeof x === "string" && x !== fieldName)
        : [];
      if (req) list.push(fieldName);
      if (list.length > 0) container.required = list;
      else delete container.required;
    });
  };

  const updateFieldDesc = (path: string[], description: string) => {
    const fieldName = path[path.length - 1];
    commit((root) => {
      const container = getTargetContainer(root, path.slice(0, -1));
      const propMap = container.properties as JsonObj;
      const existing = isPlainObj(propMap[fieldName]) ? (propMap[fieldName] as JsonObj) : { type: "string" };
      propMap[fieldName] = { ...existing, description };
    });
  };

  const removeField = (path: string[]) => {
    const fieldName = path[path.length - 1];
    commit((root) => {
      const container = getTargetContainer(root, path.slice(0, -1));
      const propMap = container.properties as JsonObj;
      delete propMap[fieldName];
      if (Array.isArray(container.required)) {
        const nextReq = container.required.filter((r) => r !== fieldName);
        if (nextReq.length > 0) container.required = nextReq;
        else delete container.required;
      }
    });
  };

  const toggleRowCollapse = (row: EditableFieldRow) => {
    collapsed.update((prev) => {
      const cur = row.pathId in prev ? prev[row.pathId] : row.defaultCollapsed;
      return { ...prev, [row.pathId]: !cur };
    });
  };

  return (
    <View
      testID="schema-visual-editor"
      class="flex-1 min-h-0 flex-col bg-card border border-border rounded-md overflow-hidden"
    >
      {/* Top Root Structure Bar */}
      <View class="px-3 py-2 bg-muted/40 border-b border-border flex-row items-center justify-between gap-2 flex-wrap">
        <View class="flex-row items-center gap-2 min-w-0 flex-1 overflow-hidden">
          <Text class="text-xs font-medium text-muted-foreground shrink-0">{tr("根节点类型", "Root Type")}</Text>
          <View class="max-w-72 min-w-24 overflow-hidden">
            <SchemaTypePicker
              pickerId="__root__"
              triggerTestID="schema-root-type-select"
              activePickerId={activeTypePickerId}
              onSetActivePickerId={setActivePicker}
              typeNode={rootTypeNode}
              displayLabel={rootDisplayLabel}
              schemas={schemas}
              rootJsonHint={props.schemaJson}
              searchBySlot={refSearchBySlot}
              onSearchSlot={setSlotSearch}
              onChangeTypeNode={updateRootTypeNode}
              popoverClass="min-w-0 max-w-full"
              triggerClass="max-w-full min-w-0 h-7 px-2.5 rounded-md bg-background hover:bg-accent/50 border border-input flex-row items-center gap-1.5 overflow-hidden"
            />
          </View>
          <If when={Boolean(rootLeafInfo().resolvedRefDoc)}>
            <Button
              testID="schema-root-ref-jump"
              onPress={() => {
                const doc = rootLeafInfo().resolvedRefDoc;
                if (doc) openSchemaTab(doc);
              }}
              class="size-7 rounded-md bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 items-center justify-center shrink-0"
            >
              <Text class="text-xs font-semibold text-cyan-600 dark:text-cyan-400">↗</Text>
            </Button>
          </If>
          <Text class="text-[11px] font-mono text-muted-foreground shrink-0">
            {ownFieldCount() > 0 ? tr(`${ownFieldCount()} 个字段`, `${ownFieldCount()} fields`) : ""}
          </Text>
        </View>

        <If when={canAddRootField()}>
          <Button
            testID="schema-add-field-btn"
            onPress={() => addFieldAt([])}
            class="h-7 px-2.5 rounded-md bg-primary/12 hover:bg-primary/20 border border-primary/35 items-center justify-center shrink-0"
          >
            <Text class="text-xs font-semibold text-primary">{tr("+ 添加字段", "+ Add Field")}</Text>
          </Button>
        </If>
      </View>

      {/* Column Headers */}
      <If when={showFieldTable()}>
        <View class="flex-row items-center px-3 py-1.5 bg-muted/25 border-b border-border/70 gap-2">
          <Text class="w-44 text-[11px] font-semibold text-muted-foreground shrink-0">{tr("字段名", "Field")}</Text>
          <Text class="w-60 text-[11px] font-semibold text-muted-foreground shrink-0">{tr("类型 / 引用", "Type / Ref")}</Text>
          <Text class="w-10 text-[11px] font-semibold text-muted-foreground shrink-0">{tr("必填", "Req")}</Text>
          <Text class="flex-1 min-w-0 text-[11px] font-semibold text-muted-foreground">{tr("说明", "Description")}</Text>
          <View class="w-12 shrink-0" />
        </View>
      </If>

      <Scroll class="flex-1 min-h-0">
        <If
          when={showFieldTable()}
          else={
            <View class="p-4 gap-3">
              <Text class="text-xs text-muted-foreground">
                {tr(
                  `当前模型类型为 ${rootDisplayLabel()}，可通过上方「根节点类型」调整结构或嵌套子类型。`,
                  `Current root type is ${rootDisplayLabel()}. Use "Root Type" above to change its structure or nested subtypes.`,
                )}
              </Text>
              <If
                when={
                  rootTypeNode().kind === "string" ||
                  rootTypeNode().kind === "integer" ||
                  rootTypeNode().kind === "number"
                }
              >
                <View class="gap-1">
                  <Text class="text-xs font-medium text-foreground">
                    {tr("允许枚举值（英文逗号分隔，可选）", "Allowed Enum Values (comma-separated, optional)")}
                  </Text>
                  <Input
                    value={
                      Array.isArray(parsedRoot().enum)
                        ? (parsedRoot().enum as unknown[]).map(String).join(", ")
                        : ""
                    }
                    placeholder={tr("例如：pending, paid, refunded", "e.g. pending, paid, refunded")}
                    onChange={(e) => {
                      const vals = e.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                      commit((root) => {
                        if (vals.length > 0) root.enum = vals;
                        else delete root.enum;
                      });
                    }}
                    class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>
              </If>
            </View>
          }
        >
          <If
            when={rows().length > 0}
            else={
              <View class="p-8 items-center justify-center gap-2">
                <Text class="text-xs font-medium text-foreground">
                  {tr(
                    `当前 ${rootDisplayLabel()} 模型尚未定义任何字段`,
                    `No fields defined yet for this ${rootDisplayLabel()} model`,
                  )}
                </Text>
                <Text class="text-[11px] text-muted-foreground">
                  {tr(
                    "点击右上角「+ 添加字段」快速建模，支持嵌套 array、map 与 $ref 引用已有模型",
                    'Click "+ Add Field" above to start modeling with nested arrays, maps, and $ref models',
                  )}
                </Text>
                <If when={canAddRootField()}>
                  <Button
                    onPress={() => addFieldAt([])}
                    class="mt-1 h-7 px-3 rounded-md bg-primary items-center justify-center"
                  >
                    <Text class="text-xs font-semibold text-primary-foreground">
                      {tr("+ 添加第一个字段", "+ Add First Field")}
                    </Text>
                  </Button>
                </If>
              </View>
            }
          >
            <View class="py-1">
              <Each of={rows()} key={(r) => r.pathId}>
                {(row) => (
                  <If
                    when={!row().readOnly}
                    else={
                      /* Read-only embedded field row expanded from a referenced `$ref` / `array<a>` / `map<a, b>` model */
                      <View
                        testID={`schema-embedded-row-${row().pathId}`}
                        class="flex-row items-center px-3 py-1 border-b border-border/35 gap-2 bg-muted/20 hover:bg-muted/35"
                      >
                        <View
                          class="w-44 shrink-0 flex-row items-center gap-1 min-w-0 overflow-hidden"
                          style={{ paddingLeft: row().depth * 14 }}
                        >
                          <If
                            when={row().hasExpandableChildren}
                            else={
                              <View class="w-4 items-center justify-center shrink-0">
                                <Text class="text-[10px] text-muted-foreground/60">·</Text>
                              </View>
                            }
                          >
                            <Button
                              testID={`schema-toggle-${row().pathId}`}
                              onPress={() => toggleRowCollapse(row())}
                              class="size-4 items-center justify-center rounded hover:bg-accent shrink-0"
                            >
                              <Text class="text-[10px] text-muted-foreground">
                                {row().isCollapsed ? "▸" : "▾"}
                              </Text>
                            </Button>
                          </If>
                          <Text class="flex-1 min-w-0 text-xs font-mono font-medium text-foreground/90 line-clamp-1">
                            {row().name}
                          </Text>
                          <If when={row().hasExpandableChildren && row().isCollapsed && row().childCount > 0}>
                            <View class="px-1 rounded bg-muted shrink-0">
                              <Text class="text-[9px] font-mono text-muted-foreground">
                                {row().childCount}
                              </Text>
                            </View>
                          </If>
                        </View>

                        <View class="w-60 shrink-0 flex-row items-center gap-1 min-w-0 overflow-hidden">
                          <If
                            when={Boolean(row().resolvedRefDoc)}
                            else={
                              <Text
                                class="text-[11px] font-mono line-clamp-1 flex-1 min-w-0"
                                style={{
                                  color: typeBadgeColor(row().displayTypeLabel, row().typeNode.kind),
                                  textOverflow: "ellipsis-middle",
                                }}
                              >
                                {row().displayTypeLabel}
                              </Text>
                            }
                          >
                            <Button
                              testID={`schema-ref-jump-${row().pathId}`}
                              onPress={() => {
                                const doc = row().resolvedRefDoc;
                                if (doc) openSchemaTab(doc);
                              }}
                              class="px-1.5 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 max-w-full min-w-0 overflow-hidden flex-row items-center"
                            >
                              <Text
                                class="text-[10px] font-mono text-cyan-600 dark:text-cyan-400 line-clamp-1 min-w-0 shrink"
                                style={{ textOverflow: "ellipsis-middle" }}
                              >
                                {row().displayTypeLabel} ↗
                              </Text>
                            </Button>
                          </If>
                          <If when={row().isCycle}>
                            <Text class="text-[10px] font-mono text-amber-600 dark:text-amber-400 shrink-0">
                              ↻
                            </Text>
                          </If>
                        </View>

                        <View class="w-10 shrink-0 items-center">
                          <Text
                            class={
                              row().required
                                ? "text-[10px] font-semibold text-destructive"
                                : "text-[10px] text-muted-foreground"
                            }
                          >
                            {row().required ? tr("必填", "Required") : tr("可选", "Optional")}
                          </Text>
                        </View>

                        <Text class="flex-1 min-w-0 text-xs text-muted-foreground line-clamp-1">
                          {[row().description, row().constraints, row().isCycle ? tr("↻ 递归引用", "↻ Recursive Ref") : ""]
                            .filter(Boolean)
                            .join(" · ") || "-"}
                        </Text>

                        <View class="w-12 shrink-0 flex-row items-center justify-end">
                          <If when={Boolean(row().sourceModelDoc)}>
                            <Button
                              onPress={() => {
                                const doc = row().sourceModelDoc;
                                if (doc) openSchemaTab(doc);
                              }}
                              class="h-6 px-1.5 rounded hover:bg-cyan-500/15 items-center justify-center"
                            >
                              <Text class="text-[10px] font-mono text-cyan-600 dark:text-cyan-400">↗</Text>
                            </Button>
                          </If>
                        </View>
                      </View>
                    }
                  >
                    {/* Editable field row owned directly by the current model */}
                    <View class="flex-row items-center px-3 py-1 border-b border-border/40 gap-2 hover:bg-accent/25">
                      {/* Indented Field Name */}
                      <View
                        class="w-44 shrink-0 flex-row items-center gap-1 min-w-0 overflow-hidden"
                        style={{ paddingLeft: row().depth * 14 }}
                      >
                        <If
                          when={row().hasExpandableChildren}
                          else={<View class="w-4 shrink-0" />}
                        >
                          <Button
                            testID={`schema-toggle-${row().pathId}`}
                            onPress={() => toggleRowCollapse(row())}
                            class="size-4 items-center justify-center rounded hover:bg-accent shrink-0"
                          >
                            <Text class="text-[10px] text-muted-foreground">
                              {row().isCollapsed ? "▸" : "▾"}
                            </Text>
                          </Button>
                        </If>
                        <Input
                          testID={`schema-field-name-${row().pathId}`}
                          value={row().name}
                          onChange={(e) => renameField(row().path, e.value)}
                          class="flex-1 min-w-0 h-7 px-2 text-xs font-mono font-medium bg-background text-foreground border border-input rounded"
                        />
                        <If when={row().hasExpandableChildren && row().isCollapsed && row().childCount > 0}>
                          <View class="px-1 rounded bg-muted shrink-0">
                            <Text class="text-[9px] font-mono text-muted-foreground">
                              {row().childCount}
                            </Text>
                          </View>
                        </If>
                      </View>

                      {/* Composed Type Trigger (`array<a>`, `map<a, b>`, `$ref`, etc.) + optional jump button */}
                      <View class="w-60 shrink-0 flex-row items-center gap-1 min-w-0 overflow-hidden">
                        <SchemaTypePicker
                          pickerId={row().pathId}
                          triggerTestID={`schema-field-type-${row().pathId}`}
                          activePickerId={activeTypePickerId}
                          onSetActivePickerId={setActivePicker}
                          typeNode={() => row().typeNode}
                          displayLabel={() => row().displayTypeLabel}
                          schemas={schemas}
                          rootJsonHint={props.schemaJson}
                          searchBySlot={refSearchBySlot}
                          onSearchSlot={setSlotSearch}
                          onChangeTypeNode={(nextNode) => updateFieldTypeNode(row().path, nextNode)}
                        />
                        <If when={Boolean(row().resolvedRefDoc)}>
                          <Button
                            testID={`schema-ref-jump-${row().pathId}`}
                            onPress={() => {
                              const doc = row().resolvedRefDoc;
                              if (doc) openSchemaTab(doc);
                            }}
                            class="size-7 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 items-center justify-center shrink-0"
                          >
                            <Text class="text-[11px] font-semibold text-cyan-600 dark:text-cyan-400">↗</Text>
                          </Button>
                        </If>
                        <If when={row().isCycle}>
                          <Text class="text-[10px] font-mono text-amber-600 dark:text-amber-400 shrink-0">
                            ↻
                          </Text>
                        </If>
                      </View>

                      {/* Required Checkbox */}
                      <View class="w-10 shrink-0 items-center">
                        <Checkbox
                          testID={`schema-field-req-${row().pathId}`}
                          checked={row().required}
                          onChange={(e) => updateFieldRequired(row().path, e.checked)}
                          class="items-center justify-center"
                          indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary items-center justify-center"
                          indicator={
                            <If when={row().required}>
                              <Text class="text-[10px] text-primary-foreground">✓</Text>
                            </If>
                          }
                        />
                      </View>

                      {/* Description */}
                      <Input
                        testID={`schema-field-desc-${row().pathId}`}
                        value={row().description}
                        placeholder={tr("字段说明", "Field description")}
                        onChange={(e) => updateFieldDesc(row().path, e.value)}
                        class="flex-1 min-w-0 h-7 px-2 text-xs bg-background text-foreground border border-input rounded"
                      />

                      {/* Row Actions */}
                      <View class="w-12 shrink-0 flex-row items-center justify-end gap-0.5">
                        <If when={row().canAddInlineChild}>
                          <Button
                            testID={`schema-field-add-child-${row().pathId}`}
                            onPress={() => addFieldAt(row().path)}
                            class="size-6 rounded bg-primary/10 hover:bg-primary/20 items-center justify-center"
                          >
                            <Text class="text-xs font-bold text-primary">+</Text>
                          </Button>
                        </If>
                        <Button
                          testID={`schema-field-remove-${row().pathId}`}
                          onPress={() => removeField(row().path)}
                          class="size-6 rounded hover:bg-destructive/15 items-center justify-center"
                        >
                          <Text class="text-xs text-muted-foreground">×</Text>
                        </Button>
                      </View>
                    </View>
                  </If>
                )}
              </Each>
            </View>
          </If>
        </If>
      </Scroll>
    </View>
  );
}
