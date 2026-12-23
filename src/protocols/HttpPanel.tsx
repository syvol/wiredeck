//! HTTP / REST / GraphQL protocol workbench panel featuring:
//! - Multi-service base URL resolution + instant cURL paste detection
//! - Mode-aware Query/Header KV tables (`showDocMeta`) + Schema Constraints Sidebar
//! - 5-Stage Timing Waterfall (`DNS | TCP | TLS | TTFB | Download`)
//! - Live Contract Drift detection + 1-click `<DiffView>` Spec Sync

import { computed, Scroll, signal, Text, View } from "nsh";
import {
  Button,
  Checkbox,
  Input,
  ResizablePanel,
  ResizablePanelGroup,
  Tab,
  Tabs,
} from "nsh/base";
import { WorkspaceApi, type KvParam, type UnaryResult } from "wiredeck-native";
import { BodyTypeSelector, RequestBodyEditor } from "./RequestBodyEditor";
import { bodyType } from "./bodyTypes";
import { syncPathParamsOnPathEdit } from "./pathParams";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { UnifiedKvTable } from "../editors/UnifiedKvTable";
import { SchemaDocTreeView } from "../editors/VisualSchemaTree";
import { tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import {
  activeEnvironment,
  diffModal,
  importCurlCommand,
  openFolderSettingsTab,
  openProjectSettingsTab,
  openSpecSyncPreview,
  type OpenTab,
  project,
  resolveEffectiveEnvService,
  resolveInheritedAuthInfo,
  resolveInheritedKvRows,
  resolveInheritedServiceInfo,
  sendHttpForTab,
  unaryResults,
  updateTabDraft,
} from "../state/store";

export interface HttpPanelProps {
  tab: () => OpenTab;
  showDocMeta: () => boolean;
}

const HTTP_METHODS: { value: string; color: string; descZh: string; descEn: string }[] = [
  { value: "GET", color: "#22c55e", descZh: "获取资源", descEn: "Retrieve resource" },
  { value: "HEAD", color: "#64748b", descZh: "仅响应头", descEn: "Headers only" },
  { value: "POST", color: "#f59e0b", descZh: "提交实体", descEn: "Submit entity" },
  { value: "PUT", color: "#3b82f6", descZh: "全量替换", descEn: "Replace resource" },
  { value: "DELETE", color: "#ef4444", descZh: "删除资源", descEn: "Delete resource" },
  { value: "CONNECT", color: "#06b6d4", descZh: "建立隧道", descEn: "Establish tunnel" },
  { value: "OPTIONS", color: "#0ea5e9", descZh: "通信选项", descEn: "Communication options" },
  { value: "TRACE", color: "#14b8a6", descZh: "回环诊断", descEn: "Loopback diagnostic" },
  { value: "PATCH", color: "#8b5cf6", descZh: "局部修改", descEn: "Partial update" },
  { value: "QUERY", color: "#10b981", descZh: "带体安全查询", descEn: "Safe query with body" },
];

const CUSTOM_METHOD_SENTINEL = "__CUSTOM__";

function isStandardMethod(m: string): boolean {
  const upper = m.trim().toUpperCase();
  return HTTP_METHODS.some((x) => x.value === upper);
}

function sanitizeHttpMethodToken(raw: string): string {
  return raw.replace(/[^A-Za-z0-9!#$%&'*+\-.^_`|~]/g, "").toUpperCase();
}

function methodColor(m: string): string {
  return HTTP_METHODS.find((x) => x.value === m.trim().toUpperCase())?.color ?? "#ec4899";
}

type HttpReqSubTab = "query" | "path" | "headers" | "body" | "auth" | "pipeline" | "scripts";

export function HttpPanel(props: HttpPanelProps) {
  const reqSubTabs = signal<Record<string, HttpReqSubTab>>({});
  const reqSubTab = computed<HttpReqSubTab>(() => reqSubTabs()[props.tab().id] ?? "query");
  const setReqSubTab = (sub: HttpReqSubTab) => {
    const tabId = props.tab().id;
    reqSubTabs.update((prev) => ({ ...prev, [tabId]: sub }));
  };
  const pathParamCache = signal<Record<string, Record<string, KvParam>>>({});
  const respSubTab = signal<"body" | "headers" | "waterfall" | "assertions" | "spec">("body");
  const showSchemaSidebar = signal<boolean>(true);
  const showBasicPassword = signal<boolean>(false);
  const customMethodTabs = signal<Record<string, boolean>>({});

  const updatePathParamRow = (idx: number, patch: Partial<KvParam>, isSpecMeta = false) => {
    const rows = (props.tab().endpoint.pathParams ?? []).map((row, i) =>
      i === idx ? { ...row, ...patch } : row,
    );
    updateTabDraft(props.tab().id, (ep) => ({ ...ep, pathParams: rows }), isSpecMeta);
  };

  const showCustomMethodInput = computed(() => {
    const id = props.tab().id;
    const m = (props.tab().endpoint.method ?? "").trim().toUpperCase();
    return Boolean(customMethodTabs()[id]) || (m.length > 0 && !isStandardMethod(m));
  });

  const methodOptions = computed(() => [
    ...HTTP_METHODS.map((m) => ({
      value: m.value,
      title: m.value,
      subtitle: tr(m.descZh, m.descEn),
      badgeColor: m.color,
    })),
    {
      value: CUSTOM_METHOD_SENTINEL,
      title: tr("✎ 自定义 Method...", "✎ Custom Method..."),
      subtitle: tr("如 PURGE / PROPFIND / LOCK", "e.g. PURGE / PROPFIND / LOCK"),
      badgeColor: "#ec4899",
    },
  ]);

  const response = computed<UnaryResult | null>(
    () => unaryResults()[props.tab().id] ?? null,
  );

  const inheritedService = computed(() =>
    resolveInheritedServiceInfo(props.tab().endpoint.folderPath ?? "", project(), true),
  );

  const inheritedAuth = computed(() =>
    resolveInheritedAuthInfo(props.tab().endpoint.folderPath ?? "", project(), true),
  );

  const inheritedQuery = computed(() =>
    props.tab().isScratchpad
      ? []
      : resolveInheritedKvRows(
          props.tab().endpoint.folderPath ?? "",
          project(),
          "query",
          props.tab().endpoint.query ?? [],
          true,
        ),
  );

  const inheritedHeaders = computed(() =>
    props.tab().isScratchpad
      ? []
      : resolveInheritedKvRows(
          props.tab().endpoint.folderPath ?? "",
          project(),
          "headers",
          props.tab().endpoint.headers ?? [],
          true,
        ),
  );

  const owningFolderName = computed(() => {
    const fp = props.tab().endpoint.folderPath ?? "";
    if (!fp) return "";
    const found = (project()?.folders ?? []).find((f) => f.relPath === fp);
    return found?.name || fp.split("/").pop() || fp;
  });

  const serviceOptions = computed(() => {
    const services = activeEnvironment()?.services ?? { default: "http://127.0.0.1:8080" };
    const entries = Object.entries(services).map(([k, url]) => ({
      value: k,
      title: k,
      subtitle: url,
    }));
    const explicitSvc = (props.tab().endpoint.service ?? "").trim();
    if (explicitSvc && !Object.prototype.hasOwnProperty.call(services, explicitSvc)) {
      const resolved = resolveEffectiveEnvService(services, explicitSvc);
      entries.unshift({
        value: explicitSvc,
        title: resolved.fallback ? `${explicitSvc} → ${resolved.key}` : resolved.key,
        subtitle: resolved.fallback
          ? resolved.url
            ? tr(
                `当前环境未定义 ${explicitSvc}，已自动回退至 ${resolved.url}`,
                `${explicitSvc} is not defined in this environment; falling back to ${resolved.url}`,
              )
            : tr(
                `当前环境未定义 ${explicitSvc}`,
                `${explicitSvc} is not defined in this environment`,
              )
          : resolved.url,
      });
    }
    if (!props.tab().isScratchpad) {
      const inh = inheritedService();
      const resolvedInh = resolveEffectiveEnvService(services, inh.serviceKey);
      const inhTitle =
        resolvedInh.fallback && resolvedInh.url
          ? tr(
              `继承目录服务 (${inh.serviceKey} → ${resolvedInh.key})`,
              `Inherit Folder Service (${inh.serviceKey} → ${resolvedInh.key})`,
            )
          : tr(
              `继承目录服务 (${resolvedInh.key})`,
              `Inherit Folder Service (${resolvedInh.key})`,
            );
      const inhSubtitle = resolvedInh.url
        ? resolvedInh.fallback
          ? tr(
              `${inh.sourceLabel} · 已回退至 ${resolvedInh.url}`,
              `${inh.sourceLabel} · fell back to ${resolvedInh.url}`,
            )
          : `${inh.sourceLabel} · ${resolvedInh.url}`
        : inh.sourceLabel;
      return [
        {
          value: "",
          title: inhTitle,
          subtitle: inhSubtitle,
        },
        ...entries,
      ];
    }
    return entries;
  });

  const serviceTriggerLabel = computed(() => {
    const services = activeEnvironment()?.services ?? { default: "http://127.0.0.1:8080" };
    const explicitSvc = (props.tab().endpoint.service ?? "").trim();
    if (explicitSvc) {
      const resolved = resolveEffectiveEnvService(services, explicitSvc);
      return resolved.fallback && resolved.url ? `${explicitSvc} → ${resolved.key}` : explicitSvc;
    }
    if (props.tab().isScratchpad) {
      return resolveEffectiveEnvService(services, "default").key;
    }
    const resolvedInh = resolveEffectiveEnvService(services, inheritedService().serviceKey);
    return tr(`继承 (${resolvedInh.key})`, `Inherit (${resolvedInh.key})`);
  });

  const schemaFields = computed<KvParam[]>(() => {
    const ep = props.tab().endpoint;
    const p = project();
    if (!ep.bodySchemaJson || bodyType(ep.bodyType) !== "json") return [];
    try {
      return WorkspaceApi.extractSchemaFields(p?.rootPath ?? "", ep.bodySchemaJson);
    } catch {
      return [];
    }
  });

  const applySampleFromSchema = () => {
    const fields = schemaFields();
    if (fields.length === 0) return;
    const sample: Record<string, unknown> = {};
    for (const f of fields) {
      if (!f.key) continue;
      if (f.paramType === "integer" || f.paramType === "number") {
        sample[f.key] = Number(f.example) || 1;
      } else if (f.paramType === "boolean") {
        sample[f.key] = f.example === "true";
      } else {
        sample[f.key] = f.example || (f.enumValues?.[0] ?? "sample");
      }
    }
    updateTabDraft(props.tab().id, (ep) => ({
      ...ep,
      body: JSON.stringify(sample, null, 2),
    }));
  };

  const syncDriftToSpec = () => {
    const res = response();
    if (!res?.mergedSpecSchemaJson) return;
    const statusKey = String(res.statusCode ?? 200);
    const nextEp = {
      ...props.tab().endpoint,
      responseSchemas: {
        ...(props.tab().endpoint.responseSchemas ?? {}),
        [statusKey]: res.mergedSpecSchemaJson,
      },
    };
    openSpecSyncPreview(props.tab().id, nextEp);
  };

  const openContractDiff = () => {
    const res = response();
    if (!res) return;
    const statusKey = String(res.statusCode ?? 200);
    const docSchema = props.tab().endpoint.responseSchemas?.[statusKey] ?? "{}";
    diffModal.set({
      open: true,
      title: tr(`契约偏离对比 · HTTP ${statusKey} Schema`, `Contract Drift Diff · HTTP ${statusKey} Schema`),
      oldLabel: tr(`文档声明的 ${statusKey} Schema`, `Declared ${statusKey} Spec Schema`),
      newLabel: tr("实际响应合并后的 Schema", "Merged Actual Response Schema"),
      oldValue: docSchema,
      newValue: res.mergedSpecSchemaJson || res.inferredSchemaJson || "{}",
      language: "json",
      confirmLabel: tr("确认回写至文档 Spec", "Confirm & Write to Spec"),
      onConfirm: syncDriftToSpec,
    });
  };

  return (
    <View class="flex-1 flex-col gap-2 overflow-hidden">
      {/* Request URL & Send Bar */}
      <View class="flex-row items-center gap-1.5 min-w-0">
        <If
          when={showCustomMethodInput()}
          else={
            <AppSelect
              testID="http-method-select"
              value={(props.tab().endpoint.method || "GET").trim().toUpperCase()}
              options={methodOptions()}
              onChange={(val) => {
                if (!val) return;
                const tabId = props.tab().id;
                if (val === CUSTOM_METHOD_SENTINEL) {
                  customMethodTabs.update((prev) => ({ ...prev, [tabId]: true }));
                  if (isStandardMethod(props.tab().endpoint.method ?? "")) {
                    updateTabDraft(tabId, (ep) => ({ ...ep, method: "" }));
                  }
                  return;
                }
                customMethodTabs.update((prev) => ({ ...prev, [tabId]: false }));
                updateTabDraft(tabId, (ep) => ({ ...ep, method: val }));
              }}
              popupClass="w-64"
              listClass="max-h-96 gap-0.5"
              trigger={
                <View class="h-8 min-w-24 px-2.5 flex-row items-center justify-between gap-1.5 rounded bg-card hover:bg-accent border border-input shrink-0">
                  <Text
                    style={{ color: methodColor(props.tab().endpoint.method || "GET") }}
                    class="text-xs font-bold font-mono"
                  >
                    {(props.tab().endpoint.method || "GET").trim().toUpperCase()}
                  </Text>
                  <Text class="text-xs text-muted-foreground shrink-0">▾</Text>
                </View>
              }
            />
          }
        >
          <View class="flex-row items-center gap-1 shrink-0">
            <Input
              testID="http-custom-method-input"
              value={props.tab().endpoint.method ?? ""}
              placeholder="CUSTOM"
              onChange={(e) => {
                const token = sanitizeHttpMethodToken(e.value);
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, method: token }));
              }}
              onSubmit={() => void sendHttpForTab(props.tab().id)}
              class="h-8 w-28 px-2 text-xs font-bold font-mono text-pink-600 dark:text-pink-400 bg-card border border-primary/60 rounded shrink-0"
            />
            <AppSelect
              testID="http-method-select"
              value={
                isStandardMethod(props.tab().endpoint.method ?? "")
                  ? (props.tab().endpoint.method ?? "").trim().toUpperCase()
                  : CUSTOM_METHOD_SENTINEL
              }
              options={methodOptions()}
              onChange={(val) => {
                if (!val) return;
                const tabId = props.tab().id;
                if (val === CUSTOM_METHOD_SENTINEL) {
                  customMethodTabs.update((prev) => ({ ...prev, [tabId]: true }));
                  if (isStandardMethod(props.tab().endpoint.method ?? "")) {
                    updateTabDraft(tabId, (ep) => ({ ...ep, method: "" }));
                  }
                  return;
                }
                customMethodTabs.update((prev) => ({ ...prev, [tabId]: false }));
                updateTabDraft(tabId, (ep) => ({ ...ep, method: val }));
              }}
              popupClass="w-64"
              listClass="max-h-96 gap-0.5"
              trigger={
                <View class="h-8 w-7 items-center justify-center rounded bg-secondary hover:bg-accent border border-border shrink-0">
                  <Text class="text-xs text-muted-foreground">▾</Text>
                </View>
              }
            />
          </View>
        </If>

        <If when={serviceOptions().length > 0}>
          <AppSelect
            testID="http-service-select"
            value={
              props.tab().isScratchpad
                ? props.tab().endpoint.service?.trim() ||
                  resolveEffectiveEnvService(activeEnvironment()?.services, "default").key
                : props.tab().endpoint.service ?? ""
            }
            options={serviceOptions()}
            onChange={(val) => {
              if (val !== null) {
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, service: val }));
              }
            }}
            popupClass="min-w-80"
            trigger={
              <View class="h-8 px-2.5 flex-row items-center gap-1.5 rounded bg-secondary hover:bg-accent border border-border shrink-0">
                <Text class="text-[11px] font-mono text-secondary-foreground">
                  {serviceTriggerLabel()}
                </Text>
                <Text class="text-xs text-muted-foreground">▾</Text>
              </View>
            }
          />
        </If>

        <Input
          testID="http-path-input"
          value={props.tab().endpoint.path ?? ""}
          placeholder={tr("/v1/orders 或直接粘贴完整 URL / curl 命令...", "/v1/orders or paste full URL / curl command...")}
          onChange={(e) => {
            const val = e.value;
            if (val.trim().toLowerCase().startsWith("curl ")) {
              importCurlCommand(val);
              return;
            }
            const tabId = props.tab().id;
            const prevCache = pathParamCache()[tabId] ?? {};
            const { nextParams, nextCache } = syncPathParamsOnPathEdit(
              val,
              props.tab().endpoint.pathParams,
              prevCache,
            );
            pathParamCache.update((prev) => ({ ...prev, [tabId]: nextCache }));
            updateTabDraft(tabId, (ep) => ({ ...ep, path: val, pathParams: nextParams }));
          }}
          onSubmit={() => void sendHttpForTab(props.tab().id)}
          class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-border rounded"
        />

        <Button
          testID="send-http-btn"
          disabled={props.tab().loading}
          onPress={() => void sendHttpForTab(props.tab().id)}
          class="h-8 px-4 rounded bg-primary hover:bg-primary/90 items-center justify-center disabled:opacity-50"
        >
          <Text class="text-xs font-semibold text-primary-foreground">
            {props.tab().loading ? tr("发送中...", "Sending...") : "Send ⌘↩"}
          </Text>
        </Button>
      </View>

      {/* Live Resolved Multi-Service URL Preview */}
      <View class="flex-row items-center justify-between gap-2 px-2 py-0.5 rounded bg-muted/40 border border-border/60 min-w-0">
        <Text testID="resolved-url-preview" class="text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1">
          → {props.tab().resolvedUrl}
        </Text>
        <View class="flex-row items-center gap-2 shrink-0">
          <If when={!props.tab().isScratchpad && Boolean(props.tab().endpoint.folderPath)}>
            <Button
              testID="http-jump-folder-btn"
              onPress={() => openFolderSettingsTab(props.tab().endpoint.folderPath ?? "", "overview")}
              class="px-1.5 py-0.5 rounded bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30"
            >
              <Text class="text-[10px] font-medium text-sky-600 dark:text-sky-400">
                {tr("目录", "Folder")}: {owningFolderName()} ↗
              </Text>
            </Button>
          </If>
          <Text class="text-[10px] font-mono text-muted-foreground shrink-0">
            {activeEnvironment()?.network?.insecureTls ? "TLS: skip-verify" : "TLS: strict"} ·{" "}
            proxy: {activeEnvironment()?.network?.proxy || "direct"}
          </Text>
        </View>
      </View>

      {/* Main Vertical Split: Request Editor (Top) + Response & Contract Inspector (Bottom) */}
      <ResizablePanelGroup
        axis="vertical"
        class="flex-1 min-h-0"
        handleClass="bg-transparent hover:bg-primary/40"
      >
        {/* Top Panel: Request Builder */}
        <ResizablePanel size={300} minSize={150} class="flex-col min-h-0 overflow-hidden gap-1.5 pb-1.5">
          <Tabs orientation="horizontal" class="flex-row items-center gap-1 border-b border-border pb-1">
            {(
              [
                ["query", `Query (${(props.tab().endpoint.query ?? []).length})`],
                ["path", `Path (${(props.tab().endpoint.pathParams ?? []).length})`],
                ["headers", `Headers (${(props.tab().endpoint.headers ?? []).length})`],
                ["body", "Body"],
                ["auth", `Auth (${props.tab().endpoint.auth?.authType || "inherit"})`],
                [
                  "pipeline",
                  tr(
                    `提取与断言 (${(props.tab().endpoint.pipeline?.assertions ?? []).length})`,
                    `Extract & Assert (${(props.tab().endpoint.pipeline?.assertions ?? []).length})`,
                  ),
                ],
                ["scripts", tr("Pre/Post 脚本", "Pre/Post Scripts")],
              ] as const
            ).map(([id, label]) => (
              <Tab
                testID={`http-subtab-${id}`}
                selected={reqSubTab() === id}
                onPress={() => setReqSubTab(id)}
                class="px-2.5 py-1 rounded text-xs selected:bg-primary/15"
              >
                <Text
                  class={
                    reqSubTab() === id
                      ? "text-xs font-semibold text-primary"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </Tab>
            ))}
          </Tabs>

          <If when={reqSubTab() === "query"}>
            <View class="flex-1 min-h-0 flex-col gap-1.5 overflow-hidden">
              <If when={(props.tab().endpoint.pathParams ?? []).length > 0}>
                <View
                  testID="http-inline-path-card"
                  class="bg-card border border-border rounded-md overflow-hidden shrink-0"
                >
                  <View class="flex-row items-center justify-between bg-muted/60 border-b border-border px-2 py-1 gap-2">
                    <Text class="text-[11px] font-semibold text-foreground">
                      {tr(
                        `Path 参数 (${(props.tab().endpoint.pathParams ?? []).length})`,
                        `Path Params (${(props.tab().endpoint.pathParams ?? []).length})`,
                      )}
                    </Text>
                    <Button
                      testID="http-jump-path-tab-btn"
                      onPress={() => setReqSubTab("path")}
                      class="px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                    >
                      <Text class="text-[10px] text-secondary-foreground">
                        {tr("Path 规范与详情 ↗", "Path Spec & Details ↗")}
                      </Text>
                    </Button>
                  </View>
                  <Scroll class="max-h-24">
                    <View>
                      <Each of={props.tab().endpoint.pathParams ?? []} key="index">
                        {(row, idx) => {
                          const hasEnums = () => (row().enumValues ?? []).length > 0;
                          return (
                            <View class="flex-row items-center border-b border-border/50 px-2 py-1 gap-2">
                              <View class="w-6 items-center justify-center shrink-0">
                                <Checkbox
                                  checked={row().enabled ?? true}
                                  onChange={(e) =>
                                    updatePathParamRow(idx(), { enabled: e.checked })
                                  }
                                  class="items-center justify-center"
                                  indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary checked:border-primary items-center justify-center"
                                  indicator={
                                    <If when={row().enabled ?? true}>
                                      <Text class="text-[10px] font-bold text-primary-foreground">
                                        ✓
                                      </Text>
                                    </If>
                                  }
                                />
                              </View>
                              <View class="min-w-24 max-w-44 px-2 py-0.5 rounded bg-muted/70 border border-border/70 shrink-0">
                                <Text class="text-xs font-mono font-semibold text-foreground line-clamp-1">
                                  {`{${row().key ?? ""}}`}
                                </Text>
                              </View>
                              <View class="flex-1 min-w-36">
                                <If
                                  when={hasEnums()}
                                  else={
                                    <Input
                                      testID={`http-inline-path-val-${idx()}`}
                                      value={row().value ?? ""}
                                      placeholder={row().example || tr("输入路径参数值 或 {{var}}", "Path param value or {{var}}")}
                                      onChange={(e) =>
                                        updatePathParamRow(idx(), { value: e.value })
                                      }
                                      onSubmit={() => void sendHttpForTab(props.tab().id)}
                                      class="h-7 px-2 text-xs font-mono text-foreground bg-background border border-border rounded"
                                    />
                                  }
                                >
                                  <AppSelect
                                    testID={`http-inline-path-val-${idx()}`}
                                    value={row().value || null}
                                    options={(row().enumValues ?? []).map((v) => ({
                                      value: v,
                                      title: v,
                                    }))}
                                    onChange={(val) => {
                                      if (val !== null) updatePathParamRow(idx(), { value: val });
                                    }}
                                    popupClass="min-w-40"
                                    trigger={
                                      <View class="h-7 px-2 flex-row items-center justify-between bg-background border border-primary/50 hover:bg-accent/50 rounded">
                                        <Text class="text-xs font-mono text-foreground line-clamp-1">
                                          {row().value || row().enumValues?.[0] || tr("选择枚举", "Select enum")}
                                        </Text>
                                        <Text class="text-xs text-muted-foreground shrink-0">
                                          ▾
                                        </Text>
                                      </View>
                                    }
                                  />
                                </If>
                              </View>
                              <If when={props.showDocMeta()}>
                                <View class="flex-row items-center gap-1.5 shrink-0 max-w-52">
                                  <If when={row().required ?? true}>
                                    <Text class="text-[10px] font-semibold text-destructive shrink-0">
                                      {tr("*必填", "*Req")}
                                    </Text>
                                  </If>
                                  <If when={Boolean(row().description)}>
                                    <Text class="text-[11px] text-muted-foreground line-clamp-1">
                                      {row().description}
                                    </Text>
                                  </If>
                                </View>
                              </If>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </Scroll>
                </View>
              </If>

              <UnifiedKvTable
                rows={() => props.tab().endpoint.query ?? []}
                inheritedRows={() => inheritedQuery()}
                showDocMeta={props.showDocMeta}
                emptyLabel={tr("无 Query 参数", "No query parameters")}
                addLabel={tr("+ 添加 Query", "+ Add Query")}
                testIDPrefix="http-query"
                onChange={(rows, isSpec) =>
                  updateTabDraft(props.tab().id, (ep) => ({ ...ep, query: rows }), isSpec)
                }
              />
            </View>
          </If>

          <If when={reqSubTab() === "path"}>
            <UnifiedKvTable
              rows={() => props.tab().endpoint.pathParams ?? []}
              showDocMeta={props.showDocMeta}
              keyPlaceholder="id"
              valuePlaceholder={tr("路径参数值 或 {{var}}", "Path value or {{var}}")}
              emptyLabel={tr(
                "无 Path 参数（在上方请求路径中输入 {id} 或 :id 将自动识别）",
                "No path parameters (enter {id} or :id in the request path above to auto-detect)",
              )}
              addLabel={tr("+ 添加 Path", "+ Add Path")}
              testIDPrefix="http-path"
              onChange={(rows, isSpec) =>
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, pathParams: rows }), isSpec)
              }
            />
          </If>

          <If when={reqSubTab() === "headers"}>
            <UnifiedKvTable
              rows={() => props.tab().endpoint.headers ?? []}
              inheritedRows={() => inheritedHeaders()}
              showDocMeta={props.showDocMeta}
              emptyLabel={tr("无自定义 Header（默认继承项目与目录公共 Header）", "No custom headers (inherits project and folder headers)")}
              addLabel={tr("+ 添加 Header", "+ Add Header")}
              testIDPrefix="http-header"
              onChange={(rows, isSpec) =>
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, headers: rows }), isSpec)
              }
            />
          </If>

          <If when={reqSubTab() === "body"}>
            <View class="flex-1 min-w-0 min-h-0 gap-1 overflow-hidden">
              <View class="flex-row items-center gap-1.5 min-w-0">
                <BodyTypeSelector tab={props.tab} />
                <If when={props.showDocMeta() && schemaFields().length > 0}>
                  <View class="flex-row gap-1.5">
                    <Button
                      onPress={applySampleFromSchema}
                      class="px-2 py-0.5 rounded bg-secondary border border-border"
                    >
                      <Text class="text-[10px] text-secondary-foreground">{tr("填入文档示例", "Fill Spec Example")}</Text>
                    </Button>
                    <Button
                      onPress={() => showSchemaSidebar.update((v) => !v)}
                      class="px-2 py-0.5 rounded bg-secondary border border-border"
                    >
                      <Text class="text-[10px] text-secondary-foreground">
                        {showSchemaSidebar()
                          ? tr("收起约束侧栏", "Hide Schema Sidebar")
                          : tr("展开约束侧栏", "Show Schema Sidebar")}
                      </Text>
                    </Button>
                  </View>
                </If>
              </View>
              <View class="flex-1 min-h-0 flex-row gap-2 overflow-hidden">
                <RequestBodyEditor tab={props.tab} schemaFields={schemaFields} />
                {/* Blended Mode Inline Body Schema Constraints Sidebar */}
                <If when={props.showDocMeta() && showSchemaSidebar() && schemaFields().length > 0}>
                  <View class="w-64 bg-sidebar border border-border rounded-md p-2 flex-col gap-1.5">
                    <Text class="text-[11px] font-semibold text-foreground">
                      {tr("📖 Body 字段约束", "📖 Body Field Constraints")} ({props.tab().endpoint.bodySchemaRef || "Inline Schema"})
                    </Text>
                    <Scroll class="flex-1">
                      <View class="gap-1.5">
                        <Each of={schemaFields()} key={(f) => f.key ?? ""}>
                          {(f) => (
                            <View class="p-1.5 rounded bg-card border border-border/70 gap-0.5">
                              <View class="flex-row items-center justify-between">
                                <Text class="text-[11px] font-mono font-semibold text-foreground">
                                  {f().key}
                                </Text>
                                <Text
                                  class={
                                    f().required
                                      ? "text-[10px] font-mono text-destructive"
                                      : "text-[10px] font-mono text-muted-foreground"
                                  }
                                >
                                  {f().paramType}
                                  {f().required ? "*" : ""}
                                </Text>
                              </View>
                              <If when={Boolean(f().description)}>
                                <Text class="text-[10px] text-muted-foreground">
                                  {f().description}
                                </Text>
                              </If>
                            </View>
                          )}
                        </Each>
                      </View>
                    </Scroll>
                  </View>
                </If>
              </View>
            </View>
          </If>

          <If when={reqSubTab() === "auth"}>
            <Scroll class="flex-1 p-3 bg-card border border-border rounded-md">
              <View class="gap-3">
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs font-medium text-foreground w-24 shrink-0">{tr("鉴权类型", "Auth Type")}</Text>
                  <AppSelect
                    value={props.tab().endpoint.auth?.authType || "inherit"}
                    options={[
                      { value: "inherit", title: "Inherit", subtitle: tr("继承目录 / 项目鉴权", "Inherit folder / project auth") },
                      { value: "none", title: "No Auth", subtitle: tr("不使用鉴权", "No authentication") },
                      { value: "bearer", title: "Bearer Token", subtitle: "Authorization: Bearer" },
                      { value: "basic", title: "Basic Auth", subtitle: "Username & Password" },
                      { value: "apiKey", title: "API Key", subtitle: tr("Header / Query 注入", "Header / Query injection") },
                    ]}
                    onChange={(val) => {
                      if (val) {
                        updateTabDraft(props.tab().id, (ep) => ({
                          ...ep,
                          auth: { ...(ep.auth ?? {}), authType: val },
                        }));
                      }
                    }}
                    popupClass="min-w-72"
                    trigger={
                      <View class="h-8 px-3 flex-row items-center justify-between w-64 bg-background hover:bg-accent/50 border border-input rounded">
                        <Text class="text-xs text-foreground">
                          {props.tab().endpoint.auth?.authType || "inherit"}
                        </Text>
                        <Text class="text-xs text-muted-foreground">▾</Text>
                      </View>
                    }
                  />
                </View>

                <If when={(props.tab().endpoint.auth?.authType || "inherit") === "inherit"}>
                  <If
                    when={!props.tab().isScratchpad && Boolean(project())}
                    else={
                      <Text class="text-xs text-muted-foreground pl-26">
                        {tr(
                          "当前接口自动继承所属目录 (_folder.yaml) 或项目 (project.yaml) 的公共鉴权配置。",
                          "Automatically inherits shared auth from its parent folder (_folder.yaml) or project (project.yaml).",
                        )}
                      </Text>
                    }
                  >
                    <View class="p-3 rounded-md bg-muted/40 border border-border flex-row items-center justify-between gap-3">
                      <View class="gap-1 flex-1 min-w-0">
                        <View class="flex-row items-center gap-1.5">
                          <TitleIcon name="key" size={13} />
                          <Text class="text-xs font-semibold text-foreground">
                            {tr("当前生效:", "Effective:")}{" "}
                            {(() => {
                              const a = inheritedAuth().auth;
                              const t = a?.authType || "none";
                              if (t === "bearer") return `Bearer Token (${a?.token || tr("未设置", "not set")})`;
                              if (t === "basic") return `Basic Auth (${a?.username || tr("未设置", "not set")})`;
                              if (t === "apiKey" || t === "apikey") {
                                return `API Key · ${a?.apiKeyName || "X-API-Key"} (${a?.apiKeyIn || "header"})`;
                              }
                              return tr("No Auth（无鉴权）", "No Auth");
                            })()}
                          </Text>
                        </View>
                        <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
                          {tr("继承来源:", "Inherited from:")}{" "}
                          {inheritedAuth().sourceKind === "folder"
                            ? `${inheritedAuth().folderPath}/_folder.yaml`
                            : "project.yaml"}
                        </Text>
                      </View>
                      <Button
                        testID="http-auth-jump-source-btn"
                        onPress={() => {
                          const src = inheritedAuth();
                          if (src.sourceKind === "folder" && src.folderPath) {
                            openFolderSettingsTab(src.folderPath, "auth");
                          } else {
                            openProjectSettingsTab("auth");
                          }
                        }}
                        class="h-7 px-2.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 items-center justify-center shrink-0"
                      >
                        <Text class="text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                          {tr("来自", "From")} {inheritedAuth().sourceKind === "project" ? "Project" : inheritedAuth().sourceLabel} ↗
                        </Text>
                      </Button>
                    </View>
                  </If>
                </If>

                <If when={props.tab().endpoint.auth?.authType === "bearer"}>
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs text-muted-foreground w-24 shrink-0">Token</Text>
                    <Input
                      value={props.tab().endpoint.auth?.token ?? ""}
                      placeholder="{{access_token}}"
                      onChange={(e) =>
                        updateTabDraft(props.tab().id, (ep) => ({
                          ...ep,
                          auth: { ...(ep.auth ?? {}), token: e.value },
                        }))
                      }
                      class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                    />
                  </View>
                </If>

                <If when={props.tab().endpoint.auth?.authType === "basic"}>
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs text-muted-foreground w-24 shrink-0">{tr("凭据", "Credentials")}</Text>
                    <Input
                      value={props.tab().endpoint.auth?.username ?? ""}
                      placeholder="Username"
                      onChange={(e) =>
                        updateTabDraft(props.tab().id, (ep) => ({
                          ...ep,
                          auth: { ...(ep.auth ?? {}), username: e.value },
                        }))
                      }
                      class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                    />
                    <If
                      when={showBasicPassword()}
                      else={
                        <Input
                          value={props.tab().endpoint.auth?.password ?? ""}
                          placeholder="Password"
                          masked={true}
                          onChange={(e) =>
                            updateTabDraft(props.tab().id, (ep) => ({
                              ...ep,
                              auth: { ...(ep.auth ?? {}), password: e.value },
                            }))
                          }
                          class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                        />
                      }
                    >
                      <Input
                        value={props.tab().endpoint.auth?.password ?? ""}
                        placeholder="Password"
                        masked={false}
                        onChange={(e) =>
                          updateTabDraft(props.tab().id, (ep) => ({
                            ...ep,
                            auth: { ...(ep.auth ?? {}), password: e.value },
                          }))
                        }
                        class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-primary/50 rounded"
                      />
                    </If>
                    <Button
                      onPress={() => showBasicPassword.update((v) => !v)}
                      class="h-8 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
                    >
                      <Text class="text-[11px] text-secondary-foreground">
                        {showBasicPassword() ? tr("隐藏", "Hide") : tr("显示", "Show")}
                      </Text>
                    </Button>
                  </View>
                </If>

                <If
                  when={
                    props.tab().endpoint.auth?.authType === "apiKey" ||
                    props.tab().endpoint.auth?.authType === "apikey"
                  }
                >
                  <View class="gap-2">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-xs text-muted-foreground w-24 shrink-0">{tr("Key 名称", "Key Name")}</Text>
                      <Input
                        value={props.tab().endpoint.auth?.apiKeyName ?? ""}
                        placeholder="X-API-Key"
                        onChange={(e) =>
                          updateTabDraft(props.tab().id, (ep) => ({
                            ...ep,
                            auth: { ...(ep.auth ?? {}), apiKeyName: e.value },
                          }))
                        }
                        class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                      />
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Text class="text-xs text-muted-foreground w-24 shrink-0">{tr("Key 值", "Key Value")}</Text>
                      <Input
                        value={props.tab().endpoint.auth?.apiKeyValue ?? ""}
                        placeholder="{{API_KEY}}"
                        onChange={(e) =>
                          updateTabDraft(props.tab().id, (ep) => ({
                            ...ep,
                            auth: { ...(ep.auth ?? {}), apiKeyValue: e.value },
                          }))
                        }
                        class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                      />
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Text class="text-xs text-muted-foreground w-24 shrink-0">{tr("注入位置", "Add To")}</Text>
                      <AppSelect
                        value={props.tab().endpoint.auth?.apiKeyIn || "header"}
                        options={[
                          { value: "header", title: "Header", subtitle: tr("请求头", "Request header") },
                          { value: "query", title: "Query", subtitle: tr("URL 查询参数", "URL query parameter") },
                        ]}
                        onChange={(val) => {
                          if (val) {
                            updateTabDraft(props.tab().id, (ep) => ({
                              ...ep,
                              auth: { ...(ep.auth ?? {}), apiKeyIn: val },
                            }));
                          }
                        }}
                        popupClass="min-w-44"
                        trigger={
                          <View class="h-8 px-3 flex-row items-center justify-between w-40 bg-background hover:bg-accent/50 border border-input rounded">
                            <Text class="text-xs font-mono text-foreground">
                              {props.tab().endpoint.auth?.apiKeyIn || "header"}
                            </Text>
                            <Text class="text-xs text-muted-foreground">▾</Text>
                          </View>
                        }
                      />
                    </View>
                  </View>
                </If>
              </View>
            </Scroll>
          </If>

          <If when={reqSubTab() === "pipeline"}>
            <Scroll class="flex-1 p-2.5 bg-card border border-border rounded-md">
              <View class="gap-3">
                <View class="gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs font-semibold text-foreground">
                      {tr("零代码变量提取 (Rust JSONPath → Runtime 变量)", "Zero-Code Variable Extraction (Rust JSONPath → Runtime Vars)")}
                    </Text>
                    <Button
                      onPress={() =>
                        updateTabDraft(props.tab().id, (ep) => ({
                          ...ep,
                          pipeline: {
                            ...(ep.pipeline ?? {}),
                            extract: [
                              ...(ep.pipeline?.extract ?? []),
                              { varName: "new_var", source: "body.jsonpath", expr: "$.data" },
                            ],
                          },
                        }))
                      }
                      class="px-2 py-0.5 rounded bg-secondary border border-border"
                    >
                      <Text class="text-[10px] text-secondary-foreground">{tr("+ 提取规则", "+ Add Rule")}</Text>
                    </Button>
                  </View>
                  <Each of={props.tab().endpoint.pipeline?.extract ?? []} key="index">
                    {(rule, idx) => (
                      <View class="flex-row items-center gap-1.5">
                        <Input
                          value={rule().varName ?? ""}
                          placeholder={tr("变量名", "Variable name")}
                          onChange={(e) =>
                            updateTabDraft(props.tab().id, (ep) => {
                              const list = [...(ep.pipeline?.extract ?? [])];
                              list[idx()] = { ...list[idx()], varName: e.value };
                              return { ...ep, pipeline: { ...(ep.pipeline ?? {}), extract: list } };
                            })
                          }
                          class="w-32 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                        />
                        <AppSelect
                          value={rule().source || "body.jsonpath"}
                          options={[
                            { value: "body.jsonpath", title: "JSONPath", subtitle: tr("响应体 JSON", "Response JSON body") },
                            { value: "header", title: "Header", subtitle: tr("响应头字段", "Response header") },
                            { value: "status", title: "Status", subtitle: tr("状态码", "Status code") },
                          ]}
                          onChange={(val) => {
                            if (val) {
                              updateTabDraft(props.tab().id, (ep) => {
                                const list = [...(ep.pipeline?.extract ?? [])];
                                list[idx()] = { ...list[idx()], source: val };
                                return { ...ep, pipeline: { ...(ep.pipeline ?? {}), extract: list } };
                              });
                            }
                          }}
                          popupClass="min-w-44"
                          trigger={
                            <View class="h-7 px-2 flex-row items-center gap-1 rounded bg-secondary hover:bg-accent border border-border shrink-0">
                              <Text class="text-[11px] font-mono text-secondary-foreground">
                                {rule().source || "body.jsonpath"}
                              </Text>
                              <Text class="text-[10px] text-muted-foreground">▾</Text>
                            </View>
                          }
                        />
                        <Input
                          value={rule().expr ?? ""}
                          placeholder={tr("$.order_id 或 X-Request-Id", "$.order_id or X-Request-Id")}
                          onChange={(e) =>
                            updateTabDraft(props.tab().id, (ep) => {
                              const list = [...(ep.pipeline?.extract ?? [])];
                              list[idx()] = { ...list[idx()], expr: e.value };
                              return { ...ep, pipeline: { ...(ep.pipeline ?? {}), extract: list } };
                            })
                          }
                          class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                        />
                        <Button
                          onPress={() =>
                            updateTabDraft(props.tab().id, (ep) => ({
                              ...ep,
                              pipeline: {
                                ...(ep.pipeline ?? {}),
                                extract: (ep.pipeline?.extract ?? []).filter((_, i) => i !== idx()),
                              },
                            }))
                          }
                          class="size-7 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                        >
                          <Text class="text-xs text-muted-foreground">×</Text>
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>

                <View class="gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs font-semibold text-foreground">
                      {tr("声明式断言 (Rust 原生执行 < 0.1ms)", "Declarative Assertions (Native Rust < 0.1ms)")}
                    </Text>
                    <Button
                      onPress={() =>
                        updateTabDraft(props.tab().id, (ep) => ({
                          ...ep,
                          pipeline: {
                            ...(ep.pipeline ?? {}),
                            assertions: [
                              ...(ep.pipeline?.assertions ?? []),
                              { name: tr("新断言", "New Assertion"), expr: "status == 200", enabled: true },
                            ],
                          },
                        }))
                      }
                      class="px-2 py-0.5 rounded bg-secondary border border-border"
                    >
                      <Text class="text-[10px] text-secondary-foreground">{tr("+ 断言", "+ Add Assertion")}</Text>
                    </Button>
                  </View>
                  <Each of={props.tab().endpoint.pipeline?.assertions ?? []} key="index">
                    {(rule, idx) => (
                      <View class="flex-row items-center gap-1.5">
                        <Checkbox
                          checked={rule().enabled ?? true}
                          onChange={(e) =>
                            updateTabDraft(props.tab().id, (ep) => {
                              const list = [...(ep.pipeline?.assertions ?? [])];
                              list[idx()] = { ...list[idx()], enabled: e.checked };
                              return { ...ep, pipeline: { ...(ep.pipeline ?? {}), assertions: list } };
                            })
                          }
                          class="items-center justify-center shrink-0"
                          indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary items-center justify-center"
                          indicator={
                            <If when={rule().enabled ?? true}>
                              <Text class="text-[10px] text-primary-foreground">✓</Text>
                            </If>
                          }
                        />
                        <Input
                          value={rule().name ?? ""}
                          placeholder={tr("断言名称", "Assertion name")}
                          onChange={(e) =>
                            updateTabDraft(props.tab().id, (ep) => {
                              const list = [...(ep.pipeline?.assertions ?? [])];
                              list[idx()] = { ...list[idx()], name: e.value };
                              return { ...ep, pipeline: { ...(ep.pipeline ?? {}), assertions: list } };
                            })
                          }
                          class="w-36 h-7 px-2 text-xs bg-background text-foreground border border-input rounded"
                        />
                        <Input
                          value={rule().expr ?? ""}
                          placeholder="status == 200 / latency_ms < 500 / $.code == 0"
                          onChange={(e) =>
                            updateTabDraft(props.tab().id, (ep) => {
                              const list = [...(ep.pipeline?.assertions ?? [])];
                              list[idx()] = { ...list[idx()], expr: e.value };
                              return { ...ep, pipeline: { ...(ep.pipeline ?? {}), assertions: list } };
                            })
                          }
                          class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                        />
                        <Button
                          onPress={() =>
                            updateTabDraft(props.tab().id, (ep) => ({
                              ...ep,
                              pipeline: {
                                ...(ep.pipeline ?? {}),
                                assertions: (ep.pipeline?.assertions ?? []).filter(
                                  (_, i) => i !== idx(),
                                ),
                              },
                            }))
                          }
                          class="size-7 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                        >
                          <Text class="text-xs text-muted-foreground">×</Text>
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </Scroll>
          </If>

          <If when={reqSubTab() === "scripts"}>
            <View class="flex-1 flex-row gap-2">
              <SmartCodeEditor
                toolbarLabel="Pre-request Script (wd.* / pm.*)"
                language={() => "javascript"}
                value={() => props.tab().endpoint.pipeline?.preScript ?? ""}
                placeholder={tr("// 示例: wd.env.set('req_ts', Date.now());", "// Example: wd.env.set('req_ts', Date.now());")}
                onChange={(val) =>
                  updateTabDraft(props.tab().id, (ep) => ({
                    ...ep,
                    pipeline: { ...(ep.pipeline ?? {}), preScript: val },
                  }))
                }
              />
              <SmartCodeEditor
                toolbarLabel="Post-response Script (wd.* / pm.*)"
                language={() => "javascript"}
                value={() => props.tab().endpoint.pipeline?.postScript ?? ""}
                placeholder={tr(
                  "// 示例: pm.test('ok', () => pm.expect(pm.response.code).to.eql(200));",
                  "// Example: pm.test('ok', () => pm.expect(pm.response.code).to.eql(200));",
                )}
                onChange={(val) =>
                  updateTabDraft(props.tab().id, (ep) => ({
                    ...ep,
                    pipeline: { ...(ep.pipeline ?? {}), postScript: val },
                  }))
                }
              />
            </View>
          </If>
        </ResizablePanel>

        {/* Bottom Panel: Response + 5-Stage Timing Waterfall + Contract Drift */}
        <ResizablePanel minSize={150} class="flex-col min-h-0 overflow-hidden gap-1.5 pt-1.5">
          <If
            when={response()}
            else={
              <View class="flex-1 bg-card border border-border rounded-md items-center justify-center gap-1 p-4">
                <If when={Boolean(props.tab().error)}>
                  <Text class="text-xs font-mono text-destructive">{props.tab().error}</Text>
                </If>
                <Text class="text-xs text-muted-foreground">
                  {tr(
                    "点击「Send ⌘↩」执行请求 — 将采集 DNS / TCP / TLS / TTFB / 下载五段微秒耗时并自动执行契约偏离检测",
                    'Click "Send ⌘↩" to execute — captures 5-stage microsecond timings (DNS/TCP/TLS/TTFB/Download) and checks contract drift',
                  )}
                </Text>
              </View>
            }
          >
            {(res) => (
              <View class="flex-1 flex-col gap-1.5 overflow-hidden">
                {/* Response Status & Metrics Strip */}
                <View class="flex-row items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 rounded bg-card border border-border">
                  <View class="flex-row items-center gap-2.5">
                    <View
                      class={
                        (res().statusCode ?? 0) >= 200 && (res().statusCode ?? 0) < 300
                          ? "px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40"
                          : "px-2 py-0.5 rounded bg-destructive/15 border border-destructive/40"
                      }
                    >
                      <Text
                        class={
                          (res().statusCode ?? 0) >= 200 && (res().statusCode ?? 0) < 300
                            ? "text-xs font-bold font-mono text-emerald-500"
                            : "text-xs font-bold font-mono text-destructive"
                        }
                      >
                        {res().statusCode} {res().statusText}
                      </Text>
                    </View>
                    <Text class="text-xs font-mono text-foreground">
                      {((res().timing?.totalUs ?? 0) / 1000).toFixed(1)} ms
                    </Text>
                    <Text class="text-xs font-mono text-muted-foreground">
                      {((res().sizeBytes ?? 0) / 1024).toFixed(2)} KB · {res().httpVersion}
                    </Text>
                  </View>

                  <View class="flex-row items-center gap-1.5">
                    <If when={(res().contractDrift ?? []).length > 0}>
                      <Button
                        onPress={openContractDiff}
                        class="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/50"
                      >
                        <Text class="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          {tr(
                            `⚠️ 契约偏离 (${(res().contractDrift ?? []).length}) · 查看 Diff`,
                            `⚠️ Contract Drift (${(res().contractDrift ?? []).length}) · View Diff`,
                          )}
                        </Text>
                      </Button>
                    </If>
                    <If when={Boolean(res().mergedSpecSchemaJson)}>
                      <Button
                        onPress={syncDriftToSpec}
                        class="px-2 py-0.5 rounded bg-primary/15 border border-primary/40"
                      >
                        <Text class="text-[11px] font-medium text-primary">
                          {tr(`同步至 ${res().statusCode} 响应文档`, `Sync to ${res().statusCode} Spec`)}
                        </Text>
                      </Button>
                    </If>
                  </View>
                </View>

                {/* Response Sub-Tabs */}
                <Tabs orientation="horizontal" class="flex-row items-center gap-1">
                  {(
                    [
                      ["body", tr("响应 Body", "Response Body")],
                      ["headers", `Headers (${(res().headers ?? []).length})`],
                      ["waterfall", tr("五段耗时瀑布 & TLS", "Timing Waterfall & TLS")],
                      [
                        "assertions",
                        tr(
                          `断言 (${(res().assertions ?? []).filter((a) => a.passed).length}/${(res().assertions ?? []).length})`,
                          `Assertions (${(res().assertions ?? []).filter((a) => a.passed).length}/${(res().assertions ?? []).length})`,
                        ),
                      ],
                      ["spec", tr("期望响应文档", "Expected Spec")],
                    ] as const
                  ).map(([id, label]) => (
                    <Tab
                      selected={respSubTab() === id}
                      onPress={() => respSubTab.set(id)}
                      class="px-2 py-0.5 rounded selected:bg-primary/15"
                    >
                      <Text
                        class={
                          respSubTab() === id
                            ? "text-[11px] font-semibold text-primary"
                            : "text-[11px] text-muted-foreground"
                        }
                      >
                        {label}
                      </Text>
                    </Tab>
                  ))}
                </Tabs>

                <If when={respSubTab() === "body"}>
                  <SmartCodeEditor
                    value={() => res().body ?? ""}
                    language={() => "json"}
                    readOnly={true}
                    toolbarLabel={`Response Body · ${res().remoteAddr}`}
                  />
                </If>

                <If when={respSubTab() === "headers"}>
                  <Scroll class="flex-1 bg-card border border-border rounded-md p-2">
                    <View class="gap-1">
                      <Each of={res().headers ?? []} key="index">
                        {(h) => (
                          <View class="flex-row gap-2 py-0.5 border-b border-border/50">
                            <Text class="w-48 text-xs font-mono font-semibold text-foreground">
                              {h().key}
                            </Text>
                            <Text class="flex-1 text-xs font-mono text-muted-foreground">
                              {h().value}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </Scroll>
                </If>

                <If when={respSubTab() === "waterfall"}>
                  <View class="flex-1 bg-card border border-border rounded-md p-3 gap-2">
                    <Text class="text-xs font-semibold text-foreground">
                      {tr("五段微秒级耗时瀑布", "5-Stage Microsecond Timing Waterfall")} · {res().remoteAddr} · {res().tlsSummary}
                    </Text>
                    {(
                      [
                        [tr("DNS 解析", "DNS Lookup"), res().timing?.dnsUs ?? 0, "#38bdf8"],
                        [tr("TCP 握手", "TCP Handshake"), res().timing?.tcpUs ?? 0, "#22c55e"],
                        [tr("TLS 握手", "TLS Handshake"), res().timing?.tlsUs ?? 0, "#a855f7"],
                        [tr("TTFB 首包", "TTFB"), res().timing?.ttfbUs ?? 0, "#f59e0b"],
                        [tr("正文下载", "Download"), res().timing?.downloadUs ?? 0, "#3b82f6"],
                      ] as const
                    ).map(([label, us, color]) => {
                      const total = Math.max(res().timing?.totalUs ?? 1, 1);
                      const pct = Math.max(2, Math.min(100, Math.round((us / total) * 100)));
                      return (
                        <View class="flex-row items-center gap-2">
                          <Text class="w-20 text-xs text-muted-foreground">{label}</Text>
                          <View class="flex-1 h-3 rounded bg-muted overflow-hidden">
                            <View
                              style={{
                                width: `${pct}%`,
                                height: "100%",
                                backgroundColor: color,
                              }}
                            />
                          </View>
                          <Text class="w-20 text-right text-xs font-mono text-foreground">
                            {(us / 1000).toFixed(2)} ms
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </If>

                <If when={respSubTab() === "assertions"}>
                  <Scroll class="flex-1 bg-card border border-border rounded-md p-2.5">
                    <View class="gap-1.5">
                      <Each of={res().assertions ?? []} key="index">
                        {(a) => (
                          <View class="p-2 rounded bg-background border border-border flex-row items-center justify-between">
                            <Text class="text-xs font-medium text-foreground">
                              {a().passed ? "✅ " : "❌ "}
                              {a().name} ({a().expr})
                            </Text>
                            <Text class="text-[11px] font-mono text-muted-foreground">
                              {a().message}
                            </Text>
                          </View>
                        )}
                      </Each>
                      <If when={Object.keys(res().extractedVars ?? {}).length > 0}>
                        <View class="mt-2 p-2 rounded bg-primary/10 border border-primary/30 gap-1">
                          <Text class="text-xs font-semibold text-primary">
                            {tr("已提取至本地 Runtime 变量（未改动 Git 文件）：", "Extracted to local Runtime variables (Git files untouched):")}
                          </Text>
                          <Each of={Object.entries(res().extractedVars ?? {})} key={(e) => e[0]}>
                            {(entry) => (
                              <Text class="text-xs font-mono text-foreground">
                                {entry()[0]} = {entry()[1]}
                              </Text>
                            )}
                          </Each>
                        </View>
                      </If>
                    </View>
                  </Scroll>
                </If>

                <If when={respSubTab() === "spec"}>
                  <Scroll class="flex-1 bg-card border border-border rounded-md p-3">
                    <If
                      when={Boolean(props.tab().endpoint.responseSchemas?.[String(res().statusCode ?? 200)])}
                      else={
                        <Text class="text-xs text-muted-foreground">
                          {tr(
                            `尚未定义 HTTP ${res().statusCode ?? 200} 的期望响应文档结构`,
                            `No expected response schema defined for HTTP ${res().statusCode ?? 200}`,
                          )}
                        </Text>
                      }
                    >
                      <SchemaDocTreeView
                        schemaJson={() =>
                          props.tab().endpoint.responseSchemas?.[String(res().statusCode ?? 200)] ?? "{}"
                        }
                      />
                    </If>
                  </Scroll>
                </If>
              </View>
            )}
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
