//! Mode A Workbench Tab Editor for Folder Settings (`collections/**/_folder.yaml`).
//! Manages Folder Overview, Service & `path_prefix` (with live resolved URL preview),
//! Folder Auth with 1-click provenance jump, Inherited + Local Headers & Query,
//! Folder Pre/Post Scripts & Common Assertions, subfolder creation, safe delete, and Live YAML Preview.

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
import { WorkspaceApi } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { UnifiedKvTable } from "../editors/UnifiedKvTable";
import { tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import {
  activeEnvId,
  activeEnvironment,
  deleteFolderFromProject,
  editFolderSettingsTab,
  getAncestorFolders,
  newEndpointDefaultFolder,
  newEndpointModalOpen,
  openFolderSettingsTab,
  openImportModal,
  openNewFolderModal,
  openProjectSettingsTab,
  parentFolderPathOf,
  project,
  resetFolderSettingsDraft,
  resolveEffectiveEnvService,
  resolveInheritedAuthInfo,
  resolveInheritedKvRows,
  resolveInheritedServiceInfo,
  saveFolderSettingsTab,
  setFolderSettingsSubTab,
  toggleFolderSettingsYaml,
  type FolderSettingsSubTab,
  type FolderSettingsTab,
} from "../state/store";

function formatAuthSummary(auth?: {
  authType?: string;
  token?: string;
  username?: string;
  apiKeyName?: string;
  apiKeyIn?: string;
}): string {
  const t = auth?.authType || "none";
  if (t === "bearer") return `Bearer Token (${auth?.token || tr("未设置", "unset")})`;
  if (t === "basic") return `Basic Auth (${auth?.username || tr("未设置", "unset")})`;
  if (t === "apiKey" || t === "apikey") {
    return `API Key · ${auth?.apiKeyName || "X-API-Key"} (${auth?.apiKeyIn || "header"})`;
  }
  return tr("No Auth（无鉴权）", "No Auth");
}

export function FolderSettingsEditor(props: { tab: () => FolderSettingsTab }) {
  const paramsKind = signal<"headers" | "query">("headers");
  const showBasicPassword = signal(false);
  const scriptKind = signal<"pre" | "post">("pre");
  const confirmDelete = signal(false);

  const folder = () => props.tab().folder;
  const folderPath = () => props.tab().folderPath;
  const canCreateSubfolder = () =>
    folderPath() === "collections" || folderPath().startsWith("collections/");
  const canDeleteFolder = () => folderPath().startsWith("collections/");

  const parentAncestors = computed(() => {
    const parent = parentFolderPathOf(folderPath());
    return parent ? getAncestorFolders(parent, project()?.folders ?? []) : [];
  });

  const inheritedService = computed(() =>
    resolveInheritedServiceInfo(folderPath(), project(), false),
  );

  const serviceOptions = computed(() => {
    const svcs = activeEnvironment()?.services ?? {};
    const inh = inheritedService();
    const resolvedInh = resolveEffectiveEnvService(svcs, inh.serviceKey);
    const list: { value: string; title: string; subtitle?: string }[] = [
      {
        value: "",
        title:
          resolvedInh.fallback && resolvedInh.url
            ? tr(
                `继承上级服务 (${inh.serviceKey} → ${resolvedInh.key})`,
                `Inherit parent service (${inh.serviceKey} → ${resolvedInh.key})`,
              )
            : tr(`继承上级服务 (${resolvedInh.key})`, `Inherit parent service (${resolvedInh.key})`),
        subtitle: resolvedInh.url
          ? resolvedInh.fallback
            ? tr(
                `${inh.sourceLabel} · 已回退至 ${resolvedInh.url}`,
                `${inh.sourceLabel} · fell back to ${resolvedInh.url}`,
              )
            : `${inh.sourceLabel} · ${resolvedInh.url}`
          : inh.sourceLabel,
      },
    ];
    const explicitSvc = (folder().service ?? "").trim();
    if (explicitSvc && !Object.prototype.hasOwnProperty.call(svcs, explicitSvc)) {
      const resolved = resolveEffectiveEnvService(svcs, explicitSvc);
      list.push({
        value: explicitSvc,
        title: resolved.fallback ? `${explicitSvc} → ${resolved.key}` : resolved.key,
        subtitle: resolved.fallback
          ? resolved.url
            ? tr(
                `当前环境未定义 ${explicitSvc}，已自动回退至 ${resolved.url}`,
                `Service ${explicitSvc} not in active env; fell back to ${resolved.url}`,
              )
            : tr(`当前环境未定义 ${explicitSvc}`, `Service ${explicitSvc} not in active env`)
          : resolved.url,
      });
    }
    for (const [key, url] of Object.entries(svcs)) {
      list.push({ value: key, title: key, subtitle: url });
    }
    return list;
  });

  const serviceTriggerLabel = computed(() => {
    const svcs = activeEnvironment()?.services ?? {};
    const explicitSvc = (folder().service ?? "").trim();
    if (explicitSvc) {
      const resolved = resolveEffectiveEnvService(svcs, explicitSvc);
      return resolved.fallback && resolved.url ? `${explicitSvc} → ${resolved.key}` : explicitSvc;
    }
    const resolvedInh = resolveEffectiveEnvService(svcs, inheritedService().serviceKey);
    return tr(`继承 (${resolvedInh.key})`, `Inherit (${resolvedInh.key})`);
  });

  const resolvedFolderUrl = computed(() => {
    const p = project();
    try {
      return WorkspaceApi.previewFolderUrl(
        p?.rootPath ?? "",
        activeEnvId(),
        folder(),
      );
    } catch {
      return folder().pathPrefix || "";
    }
  });

  const inheritedAuth = computed(() =>
    resolveInheritedAuthInfo(folderPath(), project(), false),
  );

  const inheritedHeaders = computed(() =>
    resolveInheritedKvRows(
      folderPath(),
      project(),
      "headers",
      folder().headers ?? [],
      false,
    ),
  );

  const inheritedQuery = computed(() =>
    resolveInheritedKvRows(
      folderPath(),
      project(),
      "query",
      folder().query ?? [],
      false,
    ),
  );

  const inheritedAssertions = computed(() => {
    const p = project();
    const out: { name: string; expr: string; sourceLabel: string; onJump: () => void }[] = [];
    for (const a of p?.pipeline?.assertions ?? []) {
      if (a.enabled === false) continue;
      out.push({
        name: a.name || a.expr || "",
        expr: a.expr || "",
        sourceLabel: "Project",
        onJump: () => openProjectSettingsTab("pipeline"),
      });
    }
    for (const anc of parentAncestors()) {
      for (const a of anc.pipeline?.assertions ?? []) {
        if (a.enabled === false) continue;
        const fp = anc.relPath ?? "";
        out.push({
          name: a.name || a.expr || "",
          expr: a.expr || "",
          sourceLabel: anc.name || fp,
          onJump: () => openFolderSettingsTab(fp, "pipeline"),
        });
      }
    }
    return out;
  });

  const yamlPreview = computed(() => {
    if (!props.tab().showYaml) return "";
    try {
      return WorkspaceApi.previewFolderYaml(folder());
    } catch (err) {
      return tr(`# YAML 预览失败: ${String(err)}`, `# YAML preview failed: ${String(err)}`);
    }
  });

  const subTabs = computed<{ id: FolderSettingsSubTab; label: string }[]>(() => {
    const f = folder();
    const paramCount = (f.headers ?? []).length + (f.query ?? []).length;
    const assertCount = (f.pipeline?.assertions ?? []).length;
    return [
      { id: "overview", label: tr("概览与服务", "Overview & Service") },
      {
        id: "auth",
        label: tr(
          `目录鉴权 (${f.auth?.authType || "inherit"})`,
          `Auth (${f.auth?.authType || "inherit"})`,
        ),
      },
      { id: "params", label: tr(`公共参数 (${paramCount})`, `Common Params (${paramCount})`) },
      {
        id: "pipeline",
        label: tr(`脚本与断言 (${assertCount})`, `Scripts & Assertions (${assertCount})`),
      },
    ];
  });

  const renderFormBody = () => (
    <View class="flex-1 flex-col min-h-0 min-w-0 overflow-hidden gap-2.5">
      {/* Sub-Tab Bar */}
      <Tabs orientation="horizontal" class="flex-row items-center gap-1 border-b border-border pb-1.5 flex-wrap">
        <Each of={subTabs()} key={(t) => t.id}>
          {(item) => (
            <Tab
              testID={`folder-subtab-${item().id}`}
              selected={props.tab().subTab === item().id}
              onPress={() => setFolderSettingsSubTab(props.tab().id, item().id)}
              class="px-2.5 py-1 rounded-md hover:bg-accent/60 selected:bg-primary/15"
            >
              <Text
                class={
                  props.tab().subTab === item().id
                    ? "text-xs font-semibold text-primary"
                    : "text-xs text-muted-foreground"
                }
              >
                {item().label}
              </Text>
            </Tab>
          )}
        </Each>
      </Tabs>

      {/* 1. Overview & Service + path_prefix */}
      <If when={props.tab().subTab === "overview"}>
        <Scroll class="flex-1">
          <View class="gap-3 pb-4">
            <View class="p-3 rounded-lg bg-card border border-border gap-3">
              <View class="flex-row items-center gap-3 flex-wrap">
                <View class="flex-1 min-w-44 gap-1">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {tr("目录显示名称", "Folder Display Name")}
                  </Text>
                  <Input
                    value={folder().name ?? ""}
                    placeholder={tr("订单中心", "Order Service")}
                    onChange={(e) =>
                      editFolderSettingsTab(props.tab().id, (prev) => ({
                        ...prev,
                        name: e.value,
                      }))
                    }
                    class="h-8 px-2.5 text-xs bg-background text-foreground border border-input rounded-md"
                  />
                </View>

                <View class="w-28 gap-1">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {tr("排序权重 (order)", "Sort Order")}
                  </Text>
                  <Input
                    testID="folder-settings-order-input"
                    value={String(folder().order ?? 0)}
                    placeholder="0"
                    onChange={(e) => {
                      const parsed = Number.parseInt(e.value.trim(), 10);
                      editFolderSettingsTab(props.tab().id, (prev) => ({
                        ...prev,
                        order: Number.isNaN(parsed) ? 0 : parsed,
                      }));
                    }}
                    class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>
              </View>

              <View class="flex-row items-center gap-3 flex-wrap">
                <View class="w-60 gap-1">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {tr("默认前置服务 (service)", "Default Service (service)")}
                  </Text>
                  <AppSelect
                    testID="folder-service-select"
                    value={folder().service ?? ""}
                    options={serviceOptions()}
                    onChange={(val) => {
                      if (val !== null) {
                        editFolderSettingsTab(props.tab().id, (prev) => ({
                          ...prev,
                          service: val,
                        }));
                      }
                    }}
                    popupClass="min-w-80"
                    trigger={
                      <View class="h-8 px-2.5 flex-row items-center justify-between bg-background hover:bg-accent/50 border border-input rounded-md">
                        <Text class="text-xs font-mono text-foreground line-clamp-1">
                          {serviceTriggerLabel()}
                        </Text>
                        <Text class="text-xs text-muted-foreground">▾</Text>
                      </View>
                    }
                  />
                </View>

                <View class="flex-1 min-w-52 gap-1">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {tr("统一路径前缀 (path_prefix)", "Path Prefix (path_prefix)")}
                  </Text>
                  <Input
                    testID="folder-path-prefix-input"
                    value={folder().pathPrefix ?? ""}
                    placeholder={tr("/api/v1 或留空", "/api/v1 or leave empty")}
                    onChange={(e) =>
                      editFolderSettingsTab(props.tab().id, (prev) => ({
                        ...prev,
                        pathPrefix: e.value,
                      }))
                    }
                    class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>
              </View>

              {/* Live Resolved Base URL Preview */}
              <View class="px-2.5 py-2 rounded-md bg-muted/40 border border-border/70 flex-row items-center justify-between gap-2">
                <Text
                  testID="folder-resolved-url-preview"
                  class="text-[11px] font-mono text-foreground flex-1 min-w-0 line-clamp-1"
                >
                  → {resolvedFolderUrl() || tr("（未配置服务地址）", "(No service URL configured)")}
                </Text>
                <View class="px-1.5 py-0.5 rounded bg-secondary border border-border shrink-0">
                  <Text class="text-[10px] font-mono text-muted-foreground">
                    {activeEnvironment()?.name || activeEnvId()}
                  </Text>
                </View>
              </View>

              <View class="gap-1">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  {tr("目录说明文档 (Markdown)", "Folder Documentation (Markdown)")}
                </Text>
                <Input
                  testID="folder-settings-desc-input"
                  multiline={true}
                  value={folder().description ?? ""}
                  placeholder={tr(
                    "补充该业务模块的职责边界、错误码约定或测试账号...",
                    "Document this module's scope, error codes, or test accounts...",
                  )}
                  onChange={(e) =>
                    editFolderSettingsTab(props.tab().id, (prev) => ({
                      ...prev,
                      description: e.value,
                    }))
                  }
                  class="min-h-24 p-2.5 text-xs bg-background text-foreground border border-input rounded-md"
                />
              </View>
            </View>
          </View>
        </Scroll>
      </If>

      {/* 2. Folder Auth */}
      <If when={props.tab().subTab === "auth"}>
        <Scroll class="flex-1">
          <View class="p-3 rounded-lg bg-card border border-border gap-3">
            <View class="flex-row items-center gap-2">
              <Text class="text-xs font-medium text-foreground w-24 shrink-0">
                {tr("目录鉴权", "Folder Auth")}
              </Text>
              <AppSelect
                testID="folder-auth-type-select"
                value={folder().auth?.authType || "inherit"}
                options={[
                  { value: "inherit", title: "Inherit", subtitle: tr("继承上级目录 / 项目鉴权", "Inherit from parent folder / project") },
                  { value: "none", title: "No Auth", subtitle: tr("阻断继承，本目录不使用鉴权", "Disable inherited auth for this folder") },
                  { value: "bearer", title: "Bearer Token", subtitle: "Authorization: Bearer <token>" },
                  { value: "basic", title: "Basic Auth", subtitle: "Username & Password" },
                  { value: "apiKey", title: "API Key", subtitle: tr("Header 或 Query 注入", "Inject via Header or Query") },
                ]}
                onChange={(val) => {
                  if (val) {
                    editFolderSettingsTab(props.tab().id, (prev) => ({
                      ...prev,
                      auth: { ...(prev.auth ?? {}), authType: val },
                    }));
                  }
                }}
                popupClass="min-w-72"
                trigger={
                  <View class="h-8 px-3 flex-row items-center justify-between w-64 bg-background hover:bg-accent/50 border border-input rounded-md">
                    <Text class="text-xs font-mono text-foreground">
                      {folder().auth?.authType || "inherit"}
                    </Text>
                    <Text class="text-xs text-muted-foreground">▾</Text>
                  </View>
                }
              />
            </View>

            <If when={(folder().auth?.authType || "inherit") === "inherit"}>
              <View class="p-3 rounded-md bg-muted/40 border border-border flex-row items-center justify-between gap-3">
                <View class="gap-1 flex-1 min-w-0">
                  <View class="flex-row items-center gap-1.5">
                    <TitleIcon name="key" size={13} />
                    <Text class="text-xs font-semibold text-foreground">
                      {tr("当前生效:", "Effective:")} {formatAuthSummary(inheritedAuth().auth)}
                    </Text>
                  </View>
                  <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
                    {tr("继承来源:", "Inherited from:")}{" "}
                    {inheritedAuth().sourceKind === "project"
                      ? "project.yaml"
                      : `${inheritedAuth().folderPath}/_folder.yaml`}
                  </Text>
                </View>
                <Button
                  testID="folder-auth-jump-source-btn"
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
                    {tr(
                      `来自 ${inheritedAuth().sourceKind === "project" ? "Project" : inheritedAuth().sourceLabel} ↗`,
                      `From ${inheritedAuth().sourceKind === "project" ? "Project" : inheritedAuth().sourceLabel} ↗`,
                    )}
                  </Text>
                </Button>
              </View>
            </If>

            <If when={folder().auth?.authType === "none"}>
              <View class="px-3 py-2 rounded-md bg-amber-500/10 border border-amber-500/30">
                <Text class="text-xs text-amber-600 dark:text-amber-400">
                  {tr(
                    "已显式设为 No Auth，将阻断来自项目或上级目录的默认鉴权（适用于公开回调 / 登录接口目录）。",
                    "Explicitly set to No Auth, overriding inherited project/parent auth (ideal for public callbacks or login folders).",
                  )}
                </Text>
              </View>
            </If>

            <If when={folder().auth?.authType === "bearer"}>
              <View class="flex-row items-center gap-2">
                <Text class="text-xs text-muted-foreground w-24 shrink-0">Token</Text>
                <Input
                  value={folder().auth?.token ?? ""}
                  placeholder="{{access_token}}"
                  onChange={(e) =>
                    editFolderSettingsTab(props.tab().id, (prev) => ({
                      ...prev,
                      auth: { ...(prev.auth ?? {}), token: e.value },
                    }))
                  }
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                />
              </View>
            </If>

            <If when={folder().auth?.authType === "basic"}>
              <View class="flex-row items-center gap-2">
                <Text class="text-xs text-muted-foreground w-24 shrink-0">
                  {tr("凭据", "Credentials")}
                </Text>
                <Input
                  value={folder().auth?.username ?? ""}
                  placeholder="Username"
                  onChange={(e) =>
                    editFolderSettingsTab(props.tab().id, (prev) => ({
                      ...prev,
                      auth: { ...(prev.auth ?? {}), username: e.value },
                    }))
                  }
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                />
                <Input
                  value={folder().auth?.password ?? ""}
                  placeholder="Password"
                  masked={!showBasicPassword()}
                  onChange={(e) =>
                    editFolderSettingsTab(props.tab().id, (prev) => ({
                      ...prev,
                      auth: { ...(prev.auth ?? {}), password: e.value },
                    }))
                  }
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                />
                <Button
                  onPress={() => showBasicPassword.update((v) => !v)}
                  class="h-8 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
                >
                  <Text class="text-[11px] text-secondary-foreground">
                    {showBasicPassword() ? tr("隐藏", "Hide") : tr("显示", "Show")}
                  </Text>
                </Button>
              </View>
            </If>

            <If
              when={
                folder().auth?.authType === "apiKey" ||
                folder().auth?.authType === "apikey"
              }
            >
              <View class="gap-2">
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs text-muted-foreground w-24 shrink-0">
                    {tr("Key 名称", "Key Name")}
                  </Text>
                  <Input
                    value={folder().auth?.apiKeyName ?? ""}
                    placeholder="X-Module-Key"
                    onChange={(e) =>
                      editFolderSettingsTab(props.tab().id, (prev) => ({
                        ...prev,
                        auth: { ...(prev.auth ?? {}), apiKeyName: e.value },
                      }))
                    }
                    class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs text-muted-foreground w-24 shrink-0">
                    {tr("Key 值", "Key Value")}
                  </Text>
                  <Input
                    value={folder().auth?.apiKeyValue ?? ""}
                    placeholder="{{MODULE_KEY}}"
                    onChange={(e) =>
                      editFolderSettingsTab(props.tab().id, (prev) => ({
                        ...prev,
                        auth: { ...(prev.auth ?? {}), apiKeyValue: e.value },
                      }))
                    }
                    class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs text-muted-foreground w-24 shrink-0">
                    {tr("注入位置", "Add To")}
                  </Text>
                  <AppSelect
                    value={folder().auth?.apiKeyIn || "header"}
                    options={[
                      { value: "header", title: "Header", subtitle: tr("请求头", "Request header") },
                      { value: "query", title: "Query", subtitle: tr("URL 查询参数", "URL query param") },
                    ]}
                    onChange={(val) => {
                      if (val) {
                        editFolderSettingsTab(props.tab().id, (prev) => ({
                          ...prev,
                          auth: { ...(prev.auth ?? {}), apiKeyIn: val },
                        }));
                      }
                    }}
                    popupClass="min-w-44"
                    trigger={
                      <View class="h-8 px-3 flex-row items-center justify-between w-40 bg-background hover:bg-accent/50 border border-input rounded-md">
                        <Text class="text-xs font-mono text-foreground">
                          {folder().auth?.apiKeyIn || "header"}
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

      {/* 3. Public Headers & Query (with Inherited Rows from Project & Parent Folders) */}
      <If when={props.tab().subTab === "params"}>
        <View class="flex-1 flex-col min-h-0 gap-2 overflow-hidden">
          <View class="flex-row items-center gap-1.5">
            <Button
              testID="folder-params-headers-tab"
              onPress={() => paramsKind.set("headers")}
              class={
                paramsKind() === "headers"
                  ? "h-7 px-3 rounded-md bg-primary/15 border border-primary/40 items-center justify-center"
                  : "h-7 px-3 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
              }
            >
              <Text
                class={
                  paramsKind() === "headers"
                    ? "text-xs font-semibold text-primary"
                    : "text-xs text-secondary-foreground"
                }
              >
                {tr(
                  `目录 Headers (${(folder().headers ?? []).length})`,
                  `Folder Headers (${(folder().headers ?? []).length})`,
                )}
              </Text>
            </Button>
            <Button
              testID="folder-params-query-tab"
              onPress={() => paramsKind.set("query")}
              class={
                paramsKind() === "query"
                  ? "h-7 px-3 rounded-md bg-primary/15 border border-primary/40 items-center justify-center"
                  : "h-7 px-3 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
              }
            >
              <Text
                class={
                  paramsKind() === "query"
                    ? "text-xs font-semibold text-primary"
                    : "text-xs text-secondary-foreground"
                }
              >
                {tr(
                  `目录 Query (${(folder().query ?? []).length})`,
                  `Folder Query (${(folder().query ?? []).length})`,
                )}
              </Text>
            </Button>
          </View>

          <If when={paramsKind() === "headers"}>
            <UnifiedKvTable
              rows={() => folder().headers ?? []}
              inheritedRows={() => inheritedHeaders()}
              showDocMeta={() => false}
              keyPlaceholder="X-Module"
              valuePlaceholder="order-core"
              emptyLabel={tr("暂无当前目录自定义 Header", "No custom headers for this folder")}
              addLabel={tr("+ 添加目录 Header", "+ Add Folder Header")}
              testIDPrefix="folder-header"
              onChange={(rows) =>
                editFolderSettingsTab(props.tab().id, (prev) => ({ ...prev, headers: rows }))
              }
            />
          </If>

          <If when={paramsKind() === "query"}>
            <UnifiedKvTable
              rows={() => folder().query ?? []}
              inheritedRows={() => inheritedQuery()}
              showDocMeta={() => false}
              keyPlaceholder="channel"
              valuePlaceholder="app"
              emptyLabel={tr("暂无当前目录自定义 Query", "No custom query params for this folder")}
              addLabel={tr("+ 添加目录 Query", "+ Add Folder Query")}
              testIDPrefix="folder-query"
              onChange={(rows) =>
                editFolderSettingsTab(props.tab().id, (prev) => ({ ...prev, query: rows }))
              }
            />
          </If>
        </View>
      </If>

      {/* 4. Folder Pipeline (Pre/Post Scripts & Common Assertions) */}
      <If when={props.tab().subTab === "pipeline"}>
        <View class="flex-1 flex-col min-h-0 gap-2 overflow-hidden">
          <View class="px-3 py-1.5 rounded-lg bg-muted/40 border border-border flex-row items-center gap-1.5 flex-wrap">
            <Text class="text-[11px] text-muted-foreground">
              {tr("执行级联顺序:", "Cascade Order:")}
            </Text>
            <Button
              onPress={() => openProjectSettingsTab("pipeline")}
              class="px-1.5 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
            >
              <Text class="text-[10px] text-secondary-foreground">1. Project ↗</Text>
            </Button>
            <Text class="text-[10px] text-muted-foreground">→</Text>
            <View class="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/40">
              <Text class="text-[10px] font-semibold text-sky-600 dark:text-sky-400">
                2. {folder().name || folderPath()}
              </Text>
            </View>
            <Text class="text-[10px] text-muted-foreground">→</Text>
            <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
              <Text class="text-[10px] text-muted-foreground">{tr("3. 子接口", "3. Endpoint")}</Text>
            </View>
          </View>

          <ResizablePanelGroup
            axis="vertical"
            class="flex-1 min-h-0"
            handleClass="bg-transparent hover:bg-primary/40"
          >
            <ResizablePanel size={210} minSize={120} class="flex-col min-h-0 gap-1.5 pb-1.5 overflow-hidden">
              <View class="flex-row items-center gap-1.5">
                <Button
                  testID="folder-script-pre-tab"
                  onPress={() => scriptKind.set("pre")}
                  class={
                    scriptKind() === "pre"
                      ? "h-6 px-2.5 rounded bg-primary/15 border border-primary/40"
                      : "h-6 px-2.5 rounded bg-secondary border border-border"
                  }
                >
                  <Text
                    class={
                      scriptKind() === "pre"
                        ? "text-[11px] font-semibold text-primary"
                        : "text-[11px] text-secondary-foreground"
                    }
                  >
                    {tr("前置脚本 (Pre-request)", "Pre-request Script")}
                  </Text>
                </Button>
                <Button
                  testID="folder-script-post-tab"
                  onPress={() => scriptKind.set("post")}
                  class={
                    scriptKind() === "post"
                      ? "h-6 px-2.5 rounded bg-primary/15 border border-primary/40"
                      : "h-6 px-2.5 rounded bg-secondary border border-border"
                  }
                >
                  <Text
                    class={
                      scriptKind() === "post"
                        ? "text-[11px] font-semibold text-primary"
                        : "text-[11px] text-secondary-foreground"
                    }
                  >
                    {tr("后置脚本 (Post-response)", "Post-response Script")}
                  </Text>
                </Button>
              </View>
              <If when={scriptKind() === "pre"}>
                <SmartCodeEditor
                  testID="folder-prescript-editor"
                  value={() => folder().pipeline?.preScript ?? ""}
                  language={() => "javascript"}
                  toolbarLabel="Folder Pre-request JS"
                  placeholder="// wd.env.set('module_sign', '...');"
                  onChange={(val) =>
                    editFolderSettingsTab(props.tab().id, (prev) => ({
                      ...prev,
                      pipeline: { ...(prev.pipeline ?? {}), preScript: val },
                    }))
                  }
                />
              </If>
              <If when={scriptKind() === "post"}>
                <SmartCodeEditor
                  testID="folder-postscript-editor"
                  value={() => folder().pipeline?.postScript ?? ""}
                  language={() => "javascript"}
                  toolbarLabel="Folder Post-response JS"
                  placeholder="// wd.test('module ok', () => wd.response.status === 200);"
                  onChange={(val) =>
                    editFolderSettingsTab(props.tab().id, (prev) => ({
                      ...prev,
                      pipeline: { ...(prev.pipeline ?? {}), postScript: val },
                    }))
                  }
                />
              </If>
            </ResizablePanel>

            <ResizablePanel minSize={120} class="flex-col min-h-0 pt-1.5 overflow-hidden">
              <View class="flex-1 flex-col bg-card border border-border rounded-lg overflow-hidden">
                <View class="flex-row items-center justify-between px-2.5 py-1.5 bg-muted/60 border-b border-border">
                  <Text class="text-[11px] font-semibold text-muted-foreground">
                    {tr(
                      `目录公共断言 (${(folder().pipeline?.assertions ?? []).length})`,
                      `Folder Common Assertions (${(folder().pipeline?.assertions ?? []).length})`,
                    )}
                  </Text>
                  <Button
                    testID="folder-assertion-add-btn"
                    onPress={() =>
                      editFolderSettingsTab(props.tab().id, (prev) => ({
                        ...prev,
                        pipeline: {
                          ...(prev.pipeline ?? {}),
                          assertions: [
                            ...(prev.pipeline?.assertions ?? []),
                            { name: tr("状态码正常", "Status OK"), expr: "status == 200", enabled: true },
                          ],
                        },
                      }))
                    }
                    class="px-2 py-0.5 rounded bg-primary/15 hover:bg-primary/25 border border-primary/40"
                  >
                    <Text class="text-[10px] font-semibold text-primary">
                      {tr("+ 目录断言", "+ Folder Assertion")}
                    </Text>
                  </Button>
                </View>
                <Scroll class="flex-1">
                  <View class="p-2 gap-1.5">
                    <If when={inheritedAssertions().length > 0}>
                      <View class="pb-1.5 mb-1 border-b border-border/60 gap-1">
                        <Each of={inheritedAssertions()} key="index">
                          {(item) => (
                            <View class="flex-row items-center justify-between gap-2 px-2 py-1 rounded bg-muted/35">
                              <Text class="text-[11px] font-mono text-muted-foreground flex-1 line-clamp-1">
                                ↳ {item().name}: {item().expr}
                              </Text>
                              <Button
                                onPress={() => item().onJump()}
                                class="px-1.5 py-0.5 rounded bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30 shrink-0"
                              >
                                <Text class="text-[10px] text-sky-600 dark:text-sky-400">
                                  {item().sourceLabel} ↗
                                </Text>
                              </Button>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>

                    <Each of={folder().pipeline?.assertions ?? []} key="index">
                      {(rule, idx) => (
                        <View class="flex-row items-center gap-1.5">
                          <Checkbox
                            checked={rule().enabled ?? true}
                            onChange={(e) =>
                              editFolderSettingsTab(props.tab().id, (prev) => {
                                const list = [...(prev.pipeline?.assertions ?? [])];
                                list[idx()] = { ...list[idx()], enabled: e.checked };
                                return {
                                  ...prev,
                                  pipeline: { ...(prev.pipeline ?? {}), assertions: list },
                                };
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
                              editFolderSettingsTab(props.tab().id, (prev) => {
                                const list = [...(prev.pipeline?.assertions ?? [])];
                                list[idx()] = { ...list[idx()], name: e.value };
                                return {
                                  ...prev,
                                  pipeline: { ...(prev.pipeline ?? {}), assertions: list },
                                };
                              })
                            }
                            class="w-36 h-7 px-2 text-xs bg-background text-foreground border border-input rounded"
                          />
                          <Input
                            value={rule().expr ?? ""}
                            placeholder="status == 200 / latency_ms < 500"
                            onChange={(e) =>
                              editFolderSettingsTab(props.tab().id, (prev) => {
                                const list = [...(prev.pipeline?.assertions ?? [])];
                                list[idx()] = { ...list[idx()], expr: e.value };
                                return {
                                  ...prev,
                                  pipeline: { ...(prev.pipeline ?? {}), assertions: list },
                                };
                              })
                            }
                            class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                          />
                          <Button
                            onPress={() =>
                              editFolderSettingsTab(props.tab().id, (prev) => ({
                                ...prev,
                                pipeline: {
                                  ...(prev.pipeline ?? {}),
                                  assertions: (prev.pipeline?.assertions ?? []).filter(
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
                </Scroll>
              </View>
            </ResizablePanel>
          </ResizablePanelGroup>
        </View>
      </If>
    </View>
  );

  return (
    <View
      testID="folder-settings-editor"
      class="flex-1 flex-col p-3 gap-2.5 min-h-0 min-w-0 overflow-hidden bg-background"
    >
      {/* Breadcrumb & Top Header Bar */}
      <View class="flex-row items-center justify-between gap-2 min-w-0 flex-wrap">
        <View class="flex-1 flex-row items-center gap-1.5 min-w-0 flex-wrap">
          <View class="px-2 py-0.5 rounded-md bg-sky-500/15 border border-sky-500/40 shrink-0">
            <Text class="text-[11px] font-semibold text-sky-600 dark:text-sky-400">
              {tr("目录", "Folder")}
            </Text>
          </View>
          <Button
            testID="folder-jump-project-btn"
            onPress={() => openProjectSettingsTab()}
            class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-[11px] text-secondary-foreground">Project ↗</Text>
          </Button>
          <Each of={parentAncestors()} key={(a) => a.relPath ?? ""}>
            {(anc) => (
              <View class="flex-row items-center gap-1 shrink-0">
                <Text class="text-xs text-muted-foreground">/</Text>
                <Button
                  onPress={() => openFolderSettingsTab(anc().relPath ?? "")}
                  class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                >
                  <Text class="text-[11px] text-secondary-foreground">
                    {anc().name || anc().relPath} ↗
                  </Text>
                </Button>
              </View>
            )}
          </Each>
          <Text class="text-xs text-muted-foreground">/</Text>
          <Input
            testID="folder-settings-name-input"
            value={folder().name ?? ""}
            placeholder={tr("目录名称", "Folder name")}
            onChange={(e) =>
              editFolderSettingsTab(props.tab().id, (prev) => ({
                ...prev,
                name: e.value,
              }))
            }
            class="w-44 h-8 px-2.5 rounded-md border border-input bg-card text-foreground text-sm font-semibold"
          />
          <View class="px-2 py-0.5 rounded bg-muted border border-border shrink-0">
            <Text class="text-[11px] font-mono text-muted-foreground">
              {folderPath()}/_folder.yaml
            </Text>
          </View>
          <Text class="text-[11px] text-muted-foreground shrink-0">
            {props.tab().hasDraft ? tr("未保存", "Unsaved") : tr("已保存", "Saved")}
          </Text>
        </View>

        <View class="flex-row items-center gap-1.5 shrink-0">
          <If when={canCreateSubfolder()}>
            <Button
              testID="folder-new-subfolder-btn"
              onPress={() => openNewFolderModal(folderPath())}
              class="h-8 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">
                {tr("+ 子目录", "+ Subfolder")}
              </Text>
            </Button>
          </If>
          <Button
            testID="folder-new-endpoint-btn"
            onPress={() => {
              newEndpointDefaultFolder.set(folderPath());
              newEndpointModalOpen.set(true);
            }}
            class="h-8 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">{tr("+ 接口", "+ Endpoint")}</Text>
          </Button>
          <Button
            testID="folder-import-btn"
            onPress={() =>
              openImportModal(
                folderPath(),
                folderPath() === "mcp" || folderPath().startsWith("mcp/") ? "mcp" : "curl",
              )
            }
            class="h-8 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">{tr("导入", "Import")}</Text>
          </Button>
          <If when={canDeleteFolder()}>
            <If
              when={confirmDelete()}
              else={
                <Button
                  testID="folder-delete-btn"
                  onPress={() => confirmDelete.set(true)}
                  class="h-8 px-2.5 rounded-md bg-secondary hover:bg-destructive/15 border border-border items-center justify-center"
                >
                  <Text class="text-xs text-destructive">{tr("删除目录", "Delete")}</Text>
                </Button>
              }
            >
              <View class="flex-row items-center gap-1">
                <Button
                  testID="folder-delete-confirm-btn"
                  onPress={() => {
                    confirmDelete.set(false);
                    void deleteFolderFromProject(folderPath());
                  }}
                  class="h-8 px-2.5 rounded-md bg-destructive items-center justify-center"
                >
                  <Text class="text-xs font-semibold text-white">
                    {tr("确认删除", "Confirm Delete")}
                  </Text>
                </Button>
                <Button
                  onPress={() => confirmDelete.set(false)}
                  class="h-8 px-2 rounded-md bg-secondary border border-border items-center justify-center"
                >
                  <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
                </Button>
              </View>
            </If>
          </If>
          <Button
            testID="folder-settings-yaml-toggle"
            onPress={() => toggleFolderSettingsYaml(props.tab().id)}
            class={
              props.tab().showYaml
                ? "h-8 px-2.5 rounded-md bg-primary/15 border border-primary/50 items-center justify-center"
                : "h-8 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
            }
          >
            <Text
              class={
                props.tab().showYaml
                  ? "text-xs font-mono font-semibold text-primary"
                  : "text-xs font-mono text-secondary-foreground"
              }
            >
              YAML
            </Text>
          </Button>
          <If when={props.tab().hasDraft}>
            <Button
              testID="folder-settings-reset-btn"
              onPress={() => resetFolderSettingsDraft(props.tab().id)}
              class="h-8 px-2.5 rounded-md bg-muted hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-muted-foreground">{tr("重置", "Reset")}</Text>
            </Button>
          </If>
          <Button
            testID="folder-settings-save-btn"
            disabled={props.tab().saving || !props.tab().hasDraft}
            onPress={() => void saveFolderSettingsTab(props.tab().id)}
            class="h-8 px-3 rounded-md bg-primary items-center justify-center disabled:opacity-50"
          >
            <Text class="text-xs font-semibold text-primary-foreground">
              {props.tab().saving ? tr("保存中…", "Saving…") : tr("保存 YAML  ⌘S", "Save YAML  ⌘S")}
            </Text>
          </Button>
        </View>
      </View>

      <If when={Boolean(props.tab().error)}>
        <View class="px-2.5 py-1.5 rounded-md bg-destructive/10 border border-destructive/40 flex-row items-center gap-2">
          <TitleIcon name="shield" size={14} color="#ef4444" />
          <Text class="text-xs text-destructive flex-1 line-clamp-2">{props.tab().error}</Text>
        </View>
      </If>

      {/* Main Content (with Optional Live YAML Split Pane) */}
      <If when={props.tab().showYaml} else={renderFormBody()}>
        <ResizablePanelGroup
          axis="horizontal"
          class="flex-1 min-h-0"
          handleClass="bg-transparent hover:bg-primary/40"
        >
          <ResizablePanel minSize={360} class="flex-col min-w-0 min-h-0 overflow-hidden pr-2">
            {renderFormBody()}
          </ResizablePanel>
          <ResizablePanel size={360} minSize={240} class="flex-col min-w-0 min-h-0 overflow-hidden pl-2 border-l border-border">
            <SmartCodeEditor
              testID="folder-yaml-preview"
              value={() => yamlPreview()}
              language={() => "yaml"}
              readOnly={true}
              toolbarLabel={tr(
                `${folderPath()}/_folder.yaml (实时预览)`,
                `${folderPath()}/_folder.yaml (Live Preview)`,
              )}
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>
  );
}
