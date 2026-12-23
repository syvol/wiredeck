import { computed, List, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import type { EndpointDoc, ProjectData, SchemaDoc } from "wiredeck-native";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { VisualSchemaEditor } from "../editors/VisualSchemaTree";
import { tr } from "../i18n";
import { protocolBadgeStyle } from "../shell/Sidebar";
import {
  canDiscardSchemaEdits,
  editSchemaTab,
  openEndpointTab,
  openSchemaTab,
  project,
  resetSchemaTabDraft,
  saveSchemaTab,
  type SchemaTab,
} from "../state/store";

// ---------------------------------------------------------------------------
// Fast Per-Project Reverse-Reference Index (`SchemaDoc` <- `EndpointDoc` / `SchemaDoc`)
// ---------------------------------------------------------------------------

interface SchemaUsageLocation {
  zh: string;
  en: string;
  indirect: boolean;
}

interface SchemaEndpointUsage {
  endpoint: EndpointDoc;
  locations: SchemaUsageLocation[];
}

interface SchemaUsageEntry {
  endpoints: SchemaEndpointUsage[];
  parentSchemas: SchemaDoc[];
}

interface ProjectSchemaUsageIndex {
  byRelPath: Map<string, SchemaUsageEntry>;
}

const REF_TOKEN_RE = /"(?:\$ref|x-wiredeck-ref)"\s*:\s*"([^"]+)"/g;
const usageIndexCache = new WeakMap<ProjectData, ProjectSchemaUsageIndex>();

function normSlug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function buildRefResolver(schemas: SchemaDoc[]): (refStr: string) => string | undefined {
  const byRel = new Map<string, string>();
  const byTail = new Map<string, string>();
  const byExact = new Map<string, string>();
  const byLower = new Map<string, string>();
  const byNorm = new Map<string, string>();

  for (const s of schemas) {
    const rel = s.relPath ?? "";
    if (!rel) continue;
    byRel.set(rel, rel);
    const tail = rel.split("/").pop();
    if (tail && !byTail.has(tail)) byTail.set(tail, rel);
    const name = s.name ?? "";
    if (name) {
      if (!byExact.has(name)) byExact.set(name, rel);
      const lower = name.toLowerCase();
      if (!byLower.has(lower)) byLower.set(lower, rel);
      const slug = normSlug(name);
      if (slug && !byNorm.has(slug)) byNorm.set(slug, rel);
    }
  }

  return (refStr: string): string | undefined => {
    const trimmed = refStr.trim();
    if (!trimmed) return undefined;
    const direct = byRel.get(trimmed);
    if (direct) return direct;
    const rawTail = trimmed.split("/").pop() || trimmed;
    const tailHit = byTail.get(rawTail);
    if (tailHit) return tailHit;
    let decoded = rawTail.replace(/~1/g, "/").replace(/~0/g, "~");
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // keep raw
    }
    const stem = decoded.replace(/\.schema\.yaml$|\.yaml$/i, "");
    const hit = byExact.get(stem) ?? byLower.get(stem.toLowerCase());
    if (hit) return hit;
    const slug = normSlug(stem);
    return slug ? byNorm.get(slug) : undefined;
  };
}

function extractRefTokens(jsonStr?: string): string[] {
  if (!jsonStr || (!jsonStr.includes("$ref") && !jsonStr.includes("x-wiredeck-ref"))) {
    return [];
  }
  REF_TOKEN_RE.lastIndex = 0;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = REF_TOKEN_RE.exec(jsonStr)) !== null) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

function buildProjectSchemaUsageIndex(p: ProjectData): ProjectSchemaUsageIndex {
  const cached = usageIndexCache.get(p);
  if (cached) return cached;

  const schemas = p.schemas ?? [];
  const endpoints = p.endpoints ?? [];
  const resolveRef = buildRefResolver(schemas);

  const directChildren = new Map<string, Set<string>>();
  const directParents = new Map<string, SchemaDoc[]>();

  // 1. Schema -> Schema direct reference graph (raw undereferenced schemaJson)
  for (const s of schemas) {
    const srcRel = s.relPath ?? "";
    if (!srcRel) continue;
    const seen = new Set<string>();
    for (const token of extractRefTokens(s.schemaJson)) {
      const childRel = resolveRef(token);
      if (!childRel || childRel === srcRel || seen.has(childRel)) continue;
      seen.add(childRel);
      let kids = directChildren.get(srcRel);
      if (!kids) {
        kids = new Set<string>();
        directChildren.set(srcRel, kids);
      }
      kids.add(childRel);
      let parents = directParents.get(childRel);
      if (!parents) {
        parents = [];
        directParents.set(childRel, parents);
      }
      parents.push(s);
    }
  }

  // 2. Transitive descendants per schema (cycle-safe BFS)
  const allDescendants = new Map<string, Set<string>>();
  for (const s of schemas) {
    const start = s.relPath ?? "";
    if (!start) continue;
    const visited = new Set<string>();
    const queue = Array.from(directChildren.get(start) ?? []);
    while (queue.length > 0) {
      const cur = queue.pop()!;
      if (cur === start || visited.has(cur)) continue;
      visited.add(cur);
      const nextKids = directChildren.get(cur);
      if (nextKids) {
        for (const k of nextKids) {
          if (!visited.has(k) && k !== start) queue.push(k);
        }
      }
    }
    allDescendants.set(start, visited);
  }

  // 3. Endpoint -> Schema usages (direct & nested/transitive)
  // schemaRel -> Map<endpointRel, { endpoint, locationMap }>
  const epUsageBySchema = new Map<
    string,
    Map<string, { endpoint: EndpointDoc; locations: Map<string, SchemaUsageLocation> }>
  >();

  const recordSlot = (
    ep: EndpointDoc,
    slotKey: string,
    slotZh: string,
    slotEn: string,
    explicitRootRef: string | undefined,
    jsonStr: string | undefined,
  ) => {
    const rawOrder: string[] = [];
    const rawSet = new Set<string>();
    const addRaw = (rel: string | undefined) => {
      if (!rel || rawSet.has(rel)) return;
      rawSet.add(rel);
      rawOrder.push(rel);
    };

    const explicitRootRel = explicitRootRef ? resolveRef(explicitRootRef) : undefined;
    addRaw(explicitRootRel);
    for (const token of extractRefTokens(jsonStr)) {
      addRaw(resolveRef(token));
    }
    if (rawSet.size === 0) return;

    const fullSet = new Set<string>(rawSet);
    for (const r of rawSet) {
      const desc = allDescendants.get(r);
      if (desc) {
        for (const d of desc) fullSet.add(d);
      }
    }

    let resolvedJsonRoot: string | undefined | null = null;
    const getJsonRootRel = (): string | undefined => {
      if (explicitRootRel) return explicitRootRel;
      if (resolvedJsonRoot !== null) return resolvedJsonRoot;
      resolvedJsonRoot = undefined;
      if (jsonStr) {
        try {
          const parsed = JSON.parse(jsonStr) as Record<string, unknown>;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const rootToken =
              typeof parsed["x-wiredeck-ref"] === "string"
                ? parsed["x-wiredeck-ref"]
                : typeof parsed.$ref === "string"
                  ? parsed.$ref
                  : "";
            if (rootToken) resolvedJsonRoot = resolveRef(rootToken);
          }
        } catch {
          // ignore
        }
      }
      return resolvedJsonRoot;
    };

    const epKey = ep.relPath || ep.name || "";

    for (const targetRel of fullSet) {
      let isIndirect = false;
      if (targetRel !== explicitRootRel) {
        for (const ancestor of fullSet) {
          if (ancestor === targetRel) continue;
          const ancestorDesc = allDescendants.get(ancestor);
          if (!ancestorDesc?.has(targetRel)) continue;
          const mutual = allDescendants.get(targetRel)?.has(ancestor) ?? false;
          if (!mutual || ancestor === getJsonRootRel()) {
            isIndirect = true;
            break;
          }
        }
      }

      let schemaMap = epUsageBySchema.get(targetRel);
      if (!schemaMap) {
        schemaMap = new Map();
        epUsageBySchema.set(targetRel, schemaMap);
      }
      let entry = schemaMap.get(epKey);
      if (!entry) {
        entry = { endpoint: ep, locations: new Map() };
        schemaMap.set(epKey, entry);
      }
      const existing = entry.locations.get(slotKey);
      // Prefer direct label if an endpoint uses the same model both directly and nested in the same slot.
      if (!existing || (existing.indirect && !isIndirect)) {
        entry.locations.set(slotKey, {
          zh: isIndirect ? `嵌套 · ${slotZh}` : slotZh,
          en: isIndirect ? `Nested · ${slotEn}` : slotEn,
          indirect: isIndirect,
        });
      }
    }
  };

  for (const ep of endpoints) {
    if (ep.bodySchemaRef || ep.bodySchemaJson) {
      recordSlot(ep, "req_body", "请求 Body", "Request Body", ep.bodySchemaRef, ep.bodySchemaJson);
    }
    if (ep.responseSchemas) {
      for (const [code, respJson] of Object.entries(ep.responseSchemas)) {
        recordSlot(ep, `resp_${code}`, `响应 ${code}`, `Response ${code}`, undefined, respJson);
      }
    }
    for (const ev of ep.wsEvents ?? []) {
      if (ev.schemaJson) {
        const key = `ws_${ev.name || ev.direction || "event"}`;
        recordSlot(
          ep,
          key,
          `WS ${ev.name || ev.direction || "事件"}`,
          `WS ${ev.name || ev.direction || "Event"}`,
          undefined,
          ev.schemaJson,
        );
      }
    }
    for (const tool of ep.mcpToolsSnapshot ?? []) {
      if (tool.inputSchemaJson) {
        const key = `mcp_${tool.name || "tool"}`;
        recordSlot(
          ep,
          key,
          `MCP ${tool.name || "工具"}`,
          `MCP ${tool.name || "Tool"}`,
          undefined,
          tool.inputSchemaJson,
        );
      }
    }
  }

  const byRelPath = new Map<string, SchemaUsageEntry>();
  for (const s of schemas) {
    const rel = s.relPath ?? "";
    if (!rel) continue;
    const epMap = epUsageBySchema.get(rel);
    const epList: SchemaEndpointUsage[] = epMap
      ? Array.from(epMap.values())
          .map((item) => ({
            endpoint: item.endpoint,
            locations: Array.from(item.locations.values()),
          }))
          .sort((a, b) => {
            // Direct references before nested-only references, then alphabetical by path/name
            const aDirect = a.locations.some((l) => !l.indirect) ? 0 : 1;
            const bDirect = b.locations.some((l) => !l.indirect) ? 0 : 1;
            if (aDirect !== bDirect) return aDirect - bDirect;
            return (a.endpoint.name || a.endpoint.path || "").localeCompare(
              b.endpoint.name || b.endpoint.path || "",
            );
          })
      : [];
    const parents = (directParents.get(rel) ?? []).slice().sort((a, b) =>
      (a.name || "").localeCompare(b.name || ""),
    );
    byRelPath.set(rel, { endpoints: epList, parentSchemas: parents });
  }

  const index: ProjectSchemaUsageIndex = { byRelPath };
  usageIndexCache.set(p, index);
  return index;
}

const EMPTY_USAGE: SchemaUsageEntry = { endpoints: [], parentSchemas: [] };

export function SchemaEditor(props: { tab: () => SchemaTab }) {
  const schema = () => props.tab().schema;
  const showRawJson = signal(false);
  const usagesCollapsed = signal(false);
  const usagesFilter = signal("");

  const canonicalRelPath = computed(
    () => props.tab().originalSchema.relPath || props.tab().schema.relPath || "",
  );

  const canReset = computed(() => canDiscardSchemaEdits(props.tab()));

  const usageInfo = computed<SchemaUsageEntry>(() => {
    const p = project();
    const rel = canonicalRelPath();
    if (!p || !rel) return EMPTY_USAGE;
    return buildProjectSchemaUsageIndex(p).byRelPath.get(rel) ?? EMPTY_USAGE;
  });

  const endpointUsages = computed(() => usageInfo().endpoints);
  const parentSchemas = computed(() => usageInfo().parentSchemas);

  const filteredUsages = computed(() => {
    const q = usagesFilter().trim().toLowerCase();
    const list = endpointUsages();
    if (!q) return list;
    return list.filter(
      (u) =>
        (u.endpoint.name ?? "").toLowerCase().includes(q) ||
        (u.endpoint.path ?? "").toLowerCase().includes(q) ||
        (u.endpoint.method ?? "").toLowerCase().includes(q) ||
        u.locations.some(
          (l) => l.zh.toLowerCase().includes(q) || l.en.toLowerCase().includes(q),
        ),
    );
  });

  const usagesListHeight = computed(() => {
    const count = filteredUsages().length;
    if (count === 0) return 38;
    return Math.min(124, count * 30 + 6);
  });

  return (
    <View testID="schema-editor" class="flex-1 min-h-0 min-w-0 gap-2.5 p-3 bg-background">
      {/* Top Action Bar */}
      <View class="flex-row items-center gap-2">
        <View class="bg-violet-500/10 rounded-md px-2 py-1 shrink-0">
          <Text class="text-xs font-semibold text-violet-600 dark:text-violet-400">
            {tr("模型", "Model")}
          </Text>
        </View>
        <Input
          testID="schema-name-input"
          value={schema().name ?? ""}
          placeholder={tr("模型名称", "Model name")}
          onChange={(e) => editSchemaTab(props.tab().id, { name: e.value })}
          class="flex-1 min-w-0 h-8 px-2 rounded-md border border-input bg-card text-foreground text-sm font-semibold"
        />
        <Button
          testID="schema-raw-toggle-btn"
          onPress={() => showRawJson.update((v) => !v)}
          class={
            showRawJson()
              ? "h-8 px-2.5 items-center justify-center rounded-md bg-primary/15 border border-primary/40 shrink-0"
              : "h-8 px-2.5 items-center justify-center rounded-md bg-secondary hover:bg-accent border border-border shrink-0"
          }
        >
          <Text
            class={
              showRawJson()
                ? "text-xs font-medium text-primary"
                : "text-xs text-secondary-foreground"
            }
          >
            {showRawJson() ? tr("可视化字段", "Visual Fields") : tr("JSON 源码", "Raw JSON")}
          </Text>
        </Button>
        <Button
          testID="schema-reset-btn"
          disabled={!canReset()}
          onPress={() => resetSchemaTabDraft(props.tab().id)}
          class={
            canReset()
              ? "h-8 px-2.5 items-center justify-center rounded-md bg-amber-500/12 hover:bg-amber-500/20 border border-amber-500/40 shrink-0"
              : "h-8 px-2.5 items-center justify-center rounded-md bg-secondary border border-border disabled:opacity-45 shrink-0"
          }
        >
          <Text
            class={
              canReset()
                ? "text-xs font-medium text-amber-600 dark:text-amber-400"
                : "text-xs text-secondary-foreground"
            }
          >
            {tr("放弃修改", "Discard")}
          </Text>
        </Button>
        <Button
          testID="schema-save-btn"
          disabled={props.tab().saving || !props.tab().hasDraft}
          onPress={() => void saveSchemaTab(props.tab().id)}
          class="h-8 px-3 items-center justify-center rounded-md bg-primary disabled:opacity-50 shrink-0"
        >
          <Text class="text-xs font-semibold text-primary-foreground">
            {props.tab().saving ? tr("保存中…", "Saving…") : tr("保存 YAML  ⌘S", "Save YAML  ⌘S")}
          </Text>
        </Button>
      </View>

      {/* Description Input */}
      <Input
        testID="schema-description-input"
        value={schema().description ?? ""}
        placeholder={tr("模型描述（可选）", "Model description (optional)")}
        onChange={(e) => editSchemaTab(props.tab().id, { description: e.value })}
        class="h-8 px-2 rounded-md bg-card border border-input text-xs text-foreground"
      />

      {/* Referencing Endpoints & Parent Models Panel */}
      <View testID="schema-usages-panel" class="shrink-0">
        <If
          when={endpointUsages().length > 0 || parentSchemas().length > 0}
          else={
            <View class="h-7 px-3 rounded-md bg-muted/25 border border-border/70 flex-row items-center gap-2">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {tr("接口引用", "Endpoint Usages")}
              </Text>
              <View class="px-1.5 py-0.5 rounded bg-muted">
                <Text class="text-[10px] font-mono text-muted-foreground">0</Text>
              </View>
              <Text class="text-[11px] text-muted-foreground">
                {tr("暂无接口引用此模型", "No endpoints reference this model")}
              </Text>
            </View>
          }
        >
          <View class="rounded-md border border-border bg-card overflow-hidden">
            <View class="px-2.5 py-1.5 bg-muted/35 flex-row items-center justify-between gap-2 flex-wrap">
              <View class="flex-row items-center gap-1.5 min-w-0 flex-1 flex-wrap">
                <Button
                  testID="schema-usages-toggle-btn"
                  onPress={() => usagesCollapsed.update((v) => !v)}
                  class="flex-row items-center gap-1.5 px-1 py-0.5 rounded hover:bg-accent/60 shrink-0"
                >
                  <Text class="text-[10px] text-muted-foreground">
                    {usagesCollapsed() ? "▸" : "▾"}
                  </Text>
                  <Text class="text-[11px] font-semibold text-foreground">
                    {tr("接口引用", "Endpoint Usages")}
                  </Text>
                  <View class="px-1.5 py-0.5 rounded bg-primary/12">
                    <Text class="text-[10px] font-mono font-semibold text-primary">
                      {endpointUsages().length}
                    </Text>
                  </View>
                </Button>

                <If when={parentSchemas().length > 0}>
                  <View class="flex-row items-center gap-1 flex-wrap min-w-0">
                    <Text class="text-[10px] text-muted-foreground ml-1">
                      {tr("上层模型:", "Parent Models:")}
                    </Text>
                    {parentSchemas()
                      .slice(0, 4)
                      .map((parentDoc) => (
                        <Button
                          testID={`schema-usage-parent-${parentDoc.relPath}`}
                          onPress={() => openSchemaTab(parentDoc)}
                          class="px-1.5 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 max-w-44 overflow-hidden"
                        >
                          <Text
                            class="text-[10px] font-mono text-cyan-600 dark:text-cyan-400 line-clamp-1"
                            style={{ textOverflow: "ellipsis-middle" }}
                          >
                            {parentDoc.name || parentDoc.relPath} ↗
                          </Text>
                        </Button>
                      ))}
                    <If when={parentSchemas().length > 4}>
                      <Text class="text-[10px] font-mono text-muted-foreground">
                        +{parentSchemas().length - 4}
                      </Text>
                    </If>
                  </View>
                </If>
              </View>

              <If when={!usagesCollapsed() && endpointUsages().length > 4}>
                <Input
                  testID="schema-usages-filter-input"
                  value={usagesFilter()}
                  placeholder={tr("筛选引用接口...", "Filter referencing endpoints...")}
                  onChange={(e) => usagesFilter.set(e.value)}
                  class="w-44 h-6 px-2 text-[11px] bg-background text-foreground border border-input rounded shrink-0"
                />
              </If>
            </View>

            <If when={!usagesCollapsed() && endpointUsages().length > 0}>
              <View class="border-t border-border/70">
                <List
                  each={filteredUsages()}
                  keyExtractor={(item) => item.endpoint.relPath || item.endpoint.name || ""}
                  contentClass="p-1 gap-0.5"
                  style={{ height: usagesListHeight() }}
                  empty={
                    <View class="h-8 items-center justify-center">
                      <Text class="text-[11px] text-muted-foreground">
                        {tr("未找到匹配的引用接口", "No matching referencing endpoints")}
                      </Text>
                    </View>
                  }
                >
                  {(usage) => {
                    const badge = () =>
                      protocolBadgeStyle(usage().endpoint.kind, usage().endpoint.method);
                    return (
                      <Button
                        testID={`schema-usage-ep-${usage().endpoint.relPath}`}
                        onPress={() => openEndpointTab(usage().endpoint)}
                        class="h-7 px-2 rounded hover:bg-accent/60 flex-row items-center justify-between gap-2 overflow-hidden"
                      >
                        <View class="flex-row items-center gap-2 flex-1 min-w-0 overflow-hidden">
                          <View
                            style={{
                              backgroundColor: `${badge().color}1f`,
                              borderColor: `${badge().color}55`,
                              borderWidth: 1,
                            }}
                            class="px-1 py-0.5 rounded min-w-9 items-center shrink-0"
                          >
                            <Text
                              style={{ color: badge().color }}
                              class="text-[9px] font-bold font-mono"
                            >
                              {badge().label}
                            </Text>
                          </View>
                          <Text class="text-xs font-medium text-foreground max-w-56 line-clamp-1 shrink-0">
                            {usage().endpoint.name || usage().endpoint.path}
                          </Text>
                          <Text
                            class="text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1"
                            style={{ textOverflow: "ellipsis-middle" }}
                          >
                            {usage().endpoint.path}
                          </Text>
                        </View>

                        <View class="flex-row items-center gap-1 shrink-0">
                          {usage()
                            .locations.slice(0, 3)
                            .map((loc) => (
                              <View
                                class={
                                  loc.indirect
                                    ? "px-1.5 py-0.5 rounded bg-violet-500/10 border border-violet-500/30"
                                    : "px-1.5 py-0.5 rounded bg-primary/10 border border-primary/30"
                                }
                              >
                                <Text
                                  class={
                                    loc.indirect
                                      ? "text-[10px] font-mono text-violet-600 dark:text-violet-400"
                                      : "text-[10px] font-mono text-primary"
                                  }
                                >
                                  {tr(loc.zh, loc.en)}
                                </Text>
                              </View>
                            ))}
                          <If when={usage().locations.length > 3}>
                            <Text class="text-[10px] font-mono text-muted-foreground">
                              +{usage().locations.length - 3}
                            </Text>
                          </If>
                          <Text class="text-[11px] text-muted-foreground ml-0.5">↗</Text>
                        </View>
                      </Button>
                    );
                  }}
                </List>
              </View>
            </If>
          </View>
        </If>
      </View>

      <If when={props.tab().error}>
        <Text class="text-xs text-destructive line-clamp-2">{props.tab().error}</Text>
      </If>

      {/* Main Visual Field Editor / Optional Raw JSON */}
      <If
        when={showRawJson()}
        else={
          <VisualSchemaEditor
            schemaJson={() => schema().schemaJson ?? "{}"}
            onChange={(schemaJson) => editSchemaTab(props.tab().id, { schemaJson })}
          />
        }
      >
        <SmartCodeEditor
          testID="schema-json-editor"
          value={() => schema().schemaJson ?? "{}"}
          language={() => "json"}
          toolbarLabel="JSON Schema"
          onChange={(schemaJson) => editSchemaTab(props.tab().id, { schemaJson })}
        />
      </If>

      {/* Footer */}
      <View class="flex-row items-center gap-2">
        <Text class="text-[11px] text-muted-foreground font-mono flex-1 line-clamp-1">
          {schema().relPath || tr("新模型 · schemas/", "New Model · schemas/")}
        </Text>
        <Text class="text-[11px] text-muted-foreground">
          {props.tab().hasDraft ? tr("未保存", "Unsaved") : tr("已保存", "Saved")}
        </Text>
      </View>
    </View>
  );
}
