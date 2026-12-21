//! Mode A Workbench Tab Editor for Project Settings (`project.yaml`).
//! Manages Project Overview, Public Auth, Public Headers & Query, Global Variables (`globals`),
//! Project Pre/Post Scripts & Common Assertions, gRPC `.proto` Include Dirs, and Live YAML Preview.

import { computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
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
import { TitleIcon } from "../shell/TitleIcon";
import {
  editProjectSettingsTab,
  envModalOpen,
  project,
  resetProjectSettingsDraft,
  saveProjectSettingsTab,
  setProjectSettingsSubTab,
  toggleProjectSettingsYaml,
  type ProjectSettingsSubTab,
  type ProjectSettingsTab,
} from "../state/store";

interface GlobalRow {
  id: number;
  key: string;
  value: string;
}

export function ProjectSettingsEditor(props: { tab: () => ProjectSettingsTab }) {
  const paramsKind = signal<"headers" | "query">("headers");
  const showBasicPassword = signal(false);
  const scriptKind = signal<"pre" | "post">("pre");

  let globalRowSeq = 1;
  const globalRows = linkedSignal<GlobalRow[]>(() =>
    Object.entries(props.tab().settings.globals ?? {}).map(([key, value]) => ({
      id: globalRowSeq++,
      key,
      value,
    })),
  );

  const commitGlobalRows = (nextRows: GlobalRow[]) => {
    const map: Record<string, string> = {};
    for (const r of nextRows) {
      const k = r.key.trim();
      if (k) map[k] = r.value;
    }
    editProjectSettingsTab((prev) => ({ ...prev, globals: map }));
    globalRows.set(nextRows);
  };

  const settings = () => props.tab().settings;

  const yamlPreview = computed(() => {
    if (!props.tab().showYaml) return "";
    try {
      return WorkspaceApi.previewProjectYaml(settings());
    } catch (err) {
      return `# YAML 预览失败: ${String(err)}`;
    }
  });

  const envOptions = computed(() =>
    (project()?.environments ?? []).map((env) => ({
      value: env.id ?? "",
      title: env.name || env.id || "",
      subtitle: env.id ?? "",
    })),
  );

  const subTabs = computed<{ id: ProjectSettingsSubTab; label: string }[]>(() => {
    const s = settings();
    const hdrCount = (s.headers ?? []).length;
    const qryCount = (s.query ?? []).length;
    const globCount = Object.keys(s.globals ?? {}).length;
    const assertCount = (s.pipeline?.assertions ?? []).length;
    const protoCount = (s.protoDirs ?? []).length;
    return [
      { id: "overview", label: "概览" },
      { id: "auth", label: `公共鉴权 (${s.auth?.authType || "none"})` },
      { id: "params", label: `公共参数 (${hdrCount + qryCount})` },
      { id: "globals", label: `全局变量 (${globCount})` },
      { id: "pipeline", label: `脚本与断言 (${assertCount})` },
      { id: "protos", label: `gRPC Proto (${protoCount})` },
    ];
  });

  const renderFormBody = () => (
    <View class="flex-1 flex-col min-h-0 min-w-0 overflow-hidden gap-2.5">
      {/* Sub-Tab Bar */}
      <Tabs orientation="horizontal" class="flex-row items-center gap-1 border-b border-border pb-1.5 flex-wrap">
        <Each of={subTabs()} key={(t) => t.id}>
          {(item) => (
            <Tab
              testID={`project-subtab-${item().id}`}
              selected={props.tab().subTab === item().id}
              onPress={() => setProjectSettingsSubTab(item().id)}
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

      {/* 1. Overview */}
      <If when={props.tab().subTab === "overview"}>
        <Scroll class="flex-1">
          <View class="gap-3 pb-4">
            <View class="p-3 rounded-lg bg-card border border-border gap-3">
              <View class="flex-row items-center gap-3 flex-wrap">
                <View class="flex-1 min-w-48 gap-1">
                  <Text class="text-[11px] font-medium text-muted-foreground">项目名称</Text>
                  <Input
                    value={settings().name ?? ""}
                    placeholder="Payment Platform API"
                    onChange={(e) =>
                      editProjectSettingsTab((prev) => ({ ...prev, name: e.value }))
                    }
                    class="h-8 px-2.5 text-xs bg-background text-foreground border border-input rounded-md"
                  />
                </View>

                <View class="w-36 gap-1">
                  <Text class="text-[11px] font-medium text-muted-foreground">API 版本 (OpenAPI)</Text>
                  <Input
                    testID="project-settings-version-input"
                    value={settings().version ?? ""}
                    placeholder="1.0.0"
                    onChange={(e) =>
                      editProjectSettingsTab((prev) => ({ ...prev, version: e.value }))
                    }
                    class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>

                <View class="w-56 gap-1">
                  <Text class="text-[11px] font-medium text-muted-foreground">默认激活环境</Text>
                  <AppSelect
                    testID="project-settings-default-env-select"
                    value={settings().defaultEnvironment || null}
                    options={envOptions()}
                    onChange={(val) => {
                      if (val !== null) {
                        editProjectSettingsTab((prev) => ({
                          ...prev,
                          defaultEnvironment: val,
                        }));
                      }
                    }}
                    popupClass="min-w-56"
                    trigger={
                      <View class="h-8 px-2.5 flex-row items-center justify-between bg-background hover:bg-accent/50 border border-input rounded-md">
                        <Text class="text-xs font-mono text-foreground line-clamp-1">
                          {envOptions().find((o) => o.value === settings().defaultEnvironment)?.title ||
                            settings().defaultEnvironment ||
                            "local"}
                        </Text>
                        <Text class="text-xs text-muted-foreground">▾</Text>
                      </View>
                    }
                  />
                </View>
              </View>

              <View class="gap-1">
                <Text class="text-[11px] font-medium text-muted-foreground">项目说明文档 (Markdown)</Text>
                <Input
                  testID="project-settings-desc-input"
                  multiline={true}
                  value={settings().description ?? ""}
                  placeholder="补充项目架构说明、联调规范或鉴权约定..."
                  onChange={(e) =>
                    editProjectSettingsTab((prev) => ({ ...prev, description: e.value }))
                  }
                  class="min-h-28 p-2.5 text-xs bg-background text-foreground border border-input rounded-md"
                />
              </View>
            </View>

            {/* Compact Asset Summary Cards */}
            <View class="flex-row items-center gap-2 flex-wrap">
              {(
                [
                  ["目录数", String((project()?.folders ?? []).length), "collections/**/_folder.yaml"],
                  ["接口资产", String((project()?.endpoints ?? []).length), "HTTP / WS / SSE / MCP / gRPC"],
                  ["运行环境", String((project()?.environments ?? []).length), "environments/*.yaml"],
                  ["共享模型", String((project()?.schemas ?? []).length), "schemas/*.schema.yaml"],
                ] as const
              ).map(([title, count, sub]) => (
                <View class="flex-1 min-w-36 p-2.5 rounded-lg bg-card border border-border gap-0.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-[11px] text-muted-foreground">{title}</Text>
                    <Text class="text-sm font-bold font-mono text-foreground">{count}</Text>
                  </View>
                  <Text class="text-[10px] font-mono text-muted-foreground/80 line-clamp-1">{sub}</Text>
                </View>
              ))}
            </View>

            <View class="px-3 py-2 rounded-lg bg-muted/30 border border-border flex-row items-center justify-between gap-2">
              <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1 flex-1">
                {project()?.rootPath}
              </Text>
              <Button
                onPress={() => envModalOpen.set(true)}
                class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
              >
                <Text class="text-[11px] text-secondary-foreground">管理环境与密钥 ↗</Text>
              </Button>
            </View>
          </View>
        </Scroll>
      </If>

      {/* 2. Public Auth */}
      <If when={props.tab().subTab === "auth"}>
        <Scroll class="flex-1">
          <View class="p-3 rounded-lg bg-card border border-border gap-3">
            <View class="flex-row items-center gap-2">
              <Text class="text-xs font-medium text-foreground w-24 shrink-0">默认鉴权</Text>
              <AppSelect
                testID="project-auth-type-select"
                value={settings().auth?.authType || "none"}
                options={[
                  { value: "none", title: "No Auth", subtitle: "项目默认不附加鉴权" },
                  { value: "bearer", title: "Bearer Token", subtitle: "Authorization: Bearer <token>" },
                  { value: "basic", title: "Basic Auth", subtitle: "Username & Password" },
                  { value: "apiKey", title: "API Key", subtitle: "Header 或 Query 注入" },
                ]}
                onChange={(val) => {
                  if (val) {
                    editProjectSettingsTab((prev) => ({
                      ...prev,
                      auth: { ...(prev.auth ?? {}), authType: val },
                    }));
                  }
                }}
                popupClass="min-w-72"
                trigger={
                  <View class="h-8 px-3 flex-row items-center justify-between w-64 bg-background hover:bg-accent/50 border border-input rounded-md">
                    <Text class="text-xs font-mono text-foreground">
                      {settings().auth?.authType || "none"}
                    </Text>
                    <Text class="text-xs text-muted-foreground">▾</Text>
                  </View>
                }
              />
            </View>

            <If when={settings().auth?.authType === "bearer"}>
              <View class="flex-row items-center gap-2">
                <Text class="text-xs text-muted-foreground w-24 shrink-0">Token</Text>
                <Input
                  testID="project-auth-token-input"
                  value={settings().auth?.token ?? ""}
                  placeholder="{{access_token}}"
                  onChange={(e) =>
                    editProjectSettingsTab((prev) => ({
                      ...prev,
                      auth: { ...(prev.auth ?? {}), token: e.value },
                    }))
                  }
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                />
              </View>
            </If>

            <If when={settings().auth?.authType === "basic"}>
              <View class="flex-row items-center gap-2">
                <Text class="text-xs text-muted-foreground w-24 shrink-0">凭据</Text>
                <Input
                  testID="project-auth-basic-user"
                  value={settings().auth?.username ?? ""}
                  placeholder="Username"
                  onChange={(e) =>
                    editProjectSettingsTab((prev) => ({
                      ...prev,
                      auth: { ...(prev.auth ?? {}), username: e.value },
                    }))
                  }
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                />
                <Input
                  testID="project-auth-basic-pass"
                  value={settings().auth?.password ?? ""}
                  placeholder="Password"
                  masked={!showBasicPassword()}
                  onChange={(e) =>
                    editProjectSettingsTab((prev) => ({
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
                    {showBasicPassword() ? "隐藏" : "显示"}
                  </Text>
                </Button>
              </View>
            </If>

            <If
              when={
                settings().auth?.authType === "apiKey" ||
                settings().auth?.authType === "apikey"
              }
            >
              <View class="gap-2">
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs text-muted-foreground w-24 shrink-0">Key 名称</Text>
                  <Input
                    testID="project-auth-apikey-name"
                    value={settings().auth?.apiKeyName ?? ""}
                    placeholder="X-API-Key"
                    onChange={(e) =>
                      editProjectSettingsTab((prev) => ({
                        ...prev,
                        auth: { ...(prev.auth ?? {}), apiKeyName: e.value },
                      }))
                    }
                    class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs text-muted-foreground w-24 shrink-0">Key 值</Text>
                  <Input
                    testID="project-auth-apikey-val"
                    value={settings().auth?.apiKeyValue ?? ""}
                    placeholder="{{API_KEY}}"
                    onChange={(e) =>
                      editProjectSettingsTab((prev) => ({
                        ...prev,
                        auth: { ...(prev.auth ?? {}), apiKeyValue: e.value },
                      }))
                    }
                    class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                  />
                </View>
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs text-muted-foreground w-24 shrink-0">注入位置</Text>
                  <AppSelect
                    testID="project-auth-apikey-in"
                    value={settings().auth?.apiKeyIn || "header"}
                    options={[
                      { value: "header", title: "Header", subtitle: "请求头注入" },
                      { value: "query", title: "Query", subtitle: "URL 查询参数注入" },
                    ]}
                    onChange={(val) => {
                      if (val) {
                        editProjectSettingsTab((prev) => ({
                          ...prev,
                          auth: { ...(prev.auth ?? {}), apiKeyIn: val },
                        }));
                      }
                    }}
                    popupClass="min-w-44"
                    trigger={
                      <View class="h-8 px-3 flex-row items-center justify-between w-40 bg-background hover:bg-accent/50 border border-input rounded-md">
                        <Text class="text-xs font-mono text-foreground">
                          {settings().auth?.apiKeyIn || "header"}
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

      {/* 3. Public Headers & Query */}
      <If when={props.tab().subTab === "params"}>
        <View class="flex-1 flex-col min-h-0 gap-2 overflow-hidden">
          <View class="flex-row items-center gap-1.5">
            <Button
              testID="project-params-headers-tab"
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
                公共 Headers ({(settings().headers ?? []).length})
              </Text>
            </Button>
            <Button
              testID="project-params-query-tab"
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
                公共 Query ({(settings().query ?? []).length})
              </Text>
            </Button>
          </View>

          <If when={paramsKind() === "headers"}>
            <UnifiedKvTable
              rows={() => settings().headers ?? []}
              showDocMeta={() => false}
              keyPlaceholder="X-Tenant-Id"
              valuePlaceholder="{{tenant_id}}"
              emptyLabel="暂无项目公共 Header"
              addLabel="+ 添加公共 Header"
              testIDPrefix="project-header"
              onChange={(rows) =>
                editProjectSettingsTab((prev) => ({ ...prev, headers: rows }))
              }
            />
          </If>

          <If when={paramsKind() === "query"}>
            <UnifiedKvTable
              rows={() => settings().query ?? []}
              showDocMeta={() => false}
              keyPlaceholder="region"
              valuePlaceholder="{{region}}"
              emptyLabel="暂无项目公共 Query"
              addLabel="+ 添加公共 Query"
              testIDPrefix="project-query"
              onChange={(rows) =>
                editProjectSettingsTab((prev) => ({ ...prev, query: rows }))
              }
            />
          </If>
        </View>
      </If>

      {/* 4. Project Global Variables (`globals`) */}
      <If when={props.tab().subTab === "globals"}>
        <View class="flex-1 flex-col min-h-0 gap-2 overflow-hidden">
          <View class="px-3 py-2 rounded-lg bg-muted/40 border border-border flex-row items-center justify-between gap-2 flex-wrap">
            <View class="flex-row items-center gap-1.5 flex-wrap">
              <Text class="text-[11px] font-medium text-muted-foreground">四层变量优先级:</Text>
              <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
                <Text class="text-[10px] font-mono text-muted-foreground">Runtime</Text>
              </View>
              <Text class="text-[10px] text-muted-foreground">&gt;</Text>
              <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
                <Text class="text-[10px] font-mono text-muted-foreground">.env.local</Text>
              </View>
              <Text class="text-[10px] text-muted-foreground">&gt;</Text>
              <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
                <Text class="text-[10px] font-mono text-muted-foreground">环境 YAML</Text>
              </View>
              <Text class="text-[10px] text-muted-foreground">&gt;</Text>
              <View class="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/40">
                <Text class="text-[10px] font-mono font-semibold text-blue-600 dark:text-blue-400">
                  项目 globals
                </Text>
              </View>
            </View>
            <Button
              onPress={() => envModalOpen.set(true)}
              class="h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
            >
              <Text class="text-[10px] text-secondary-foreground">环境与密钥 ↗</Text>
            </Button>
          </View>

          <View class="flex-1 flex-col bg-card border border-border rounded-lg overflow-hidden">
            <View class="flex-row items-center justify-between px-2.5 py-1.5 bg-muted/60 border-b border-border">
              <Text class="text-[11px] font-semibold text-muted-foreground">
                project.yaml · globals
              </Text>
              <Button
                testID="project-globals-add-btn"
                onPress={() =>
                  commitGlobalRows([
                    ...globalRows(),
                    { id: globalRowSeq++, key: "", value: "" },
                  ])
                }
                class="px-2 py-0.5 rounded bg-primary/15 hover:bg-primary/25 border border-primary/40"
              >
                <Text class="text-[10px] font-semibold text-primary">+ 添加变量</Text>
              </Button>
            </View>
            <Scroll class="flex-1">
              <View class="p-2 gap-1.5">
                <If
                  when={globalRows().length > 0}
                  else={
                    <View class="py-8 items-center justify-center gap-2">
                      <Text class="text-xs text-muted-foreground">暂无项目全局变量</Text>
                    </View>
                  }
                >
                  <Each of={globalRows()} key={(r) => r.id}>
                    {(row, idx) => (
                      <View class="flex-row items-center gap-2">
                        <Input
                          testID={`project-global-key-${idx()}`}
                          value={row().key}
                          placeholder="变量名（如 app_id）"
                          onChange={(e) => {
                            const next = globalRows().map((r) =>
                              r.id === row().id ? { ...r, key: e.value } : r,
                            );
                            commitGlobalRows(next);
                          }}
                          class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                        />
                        <Input
                          testID={`project-global-val-${idx()}`}
                          value={row().value}
                          placeholder="默认值"
                          onChange={(e) => {
                            const next = globalRows().map((r) =>
                              r.id === row().id ? { ...r, value: e.value } : r,
                            );
                            commitGlobalRows(next);
                          }}
                          class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                        />
                        <Button
                          onPress={() =>
                            commitGlobalRows(globalRows().filter((r) => r.id !== row().id))
                          }
                          class="size-7 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                        >
                          <Text class="text-xs text-muted-foreground">×</Text>
                        </Button>
                      </View>
                    )}
                  </Each>
                </If>
              </View>
            </Scroll>
          </View>
        </View>
      </If>

      {/* 5. Global Pipeline (Pre/Post Scripts & Common Assertions) */}
      <If when={props.tab().subTab === "pipeline"}>
        <View class="flex-1 flex-col min-h-0 gap-2 overflow-hidden">
          <View class="px-3 py-1.5 rounded-lg bg-muted/40 border border-border flex-row items-center gap-1.5 flex-wrap">
            <Text class="text-[11px] text-muted-foreground">执行级联顺序:</Text>
            <View class="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-500/40">
              <Text class="text-[10px] font-semibold text-blue-600 dark:text-blue-400">1. Project</Text>
            </View>
            <Text class="text-[10px] text-muted-foreground">→</Text>
            <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
              <Text class="text-[10px] text-muted-foreground">2. 目录 (_folder.yaml)</Text>
            </View>
            <Text class="text-[10px] text-muted-foreground">→</Text>
            <View class="px-1.5 py-0.5 rounded bg-secondary border border-border">
              <Text class="text-[10px] text-muted-foreground">3. 子接口</Text>
            </View>
          </View>

          <ResizablePanelGroup
            axis="vertical"
            class="flex-1 min-h-0"
            handleClass="bg-transparent hover:bg-primary/40"
          >
            <ResizablePanel size={220} minSize={120} class="flex-col min-h-0 gap-1.5 pb-1.5 overflow-hidden">
              <View class="flex-row items-center gap-1.5">
                <Button
                  testID="project-script-pre-tab"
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
                    前置脚本 (Pre-request)
                  </Text>
                </Button>
                <Button
                  testID="project-script-post-tab"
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
                    后置脚本 (Post-response)
                  </Text>
                </Button>
              </View>
              <If when={scriptKind() === "pre"}>
                <SmartCodeEditor
                  testID="project-prescript-editor"
                  value={() => settings().pipeline?.preScript ?? ""}
                  language={() => "javascript"}
                  toolbarLabel="Project Pre-request JS"
                  placeholder="// wd.env.set('req_ts', String(Date.now()));"
                  onChange={(val) =>
                    editProjectSettingsTab((prev) => ({
                      ...prev,
                      pipeline: { ...(prev.pipeline ?? {}), preScript: val },
                    }))
                  }
                />
              </If>
              <If when={scriptKind() === "post"}>
                <SmartCodeEditor
                  testID="project-postscript-editor"
                  value={() => settings().pipeline?.postScript ?? ""}
                  language={() => "javascript"}
                  toolbarLabel="Project Post-response JS"
                  placeholder="// wd.test('status 2xx', () => wd.response.status < 400);"
                  onChange={(val) =>
                    editProjectSettingsTab((prev) => ({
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
                    项目公共断言 (Rust 原生执行 · 级联所有接口)
                  </Text>
                  <Button
                    testID="project-assertion-add-btn"
                    onPress={() =>
                      editProjectSettingsTab((prev) => ({
                        ...prev,
                        pipeline: {
                          ...(prev.pipeline ?? {}),
                          assertions: [
                            ...(prev.pipeline?.assertions ?? []),
                            { name: "响应耗时", expr: "latency_ms < 2000", enabled: true },
                          ],
                        },
                      }))
                    }
                    class="px-2 py-0.5 rounded bg-primary/15 hover:bg-primary/25 border border-primary/40"
                  >
                    <Text class="text-[10px] font-semibold text-primary">+ 公共断言</Text>
                  </Button>
                </View>
                <Scroll class="flex-1">
                  <View class="p-2 gap-1.5">
                    <Each of={settings().pipeline?.assertions ?? []} key="index">
                      {(rule, idx) => (
                        <View class="flex-row items-center gap-1.5">
                          <Checkbox
                            checked={rule().enabled ?? true}
                            onChange={(e) =>
                              editProjectSettingsTab((prev) => {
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
                            placeholder="断言名称"
                            onChange={(e) =>
                              editProjectSettingsTab((prev) => {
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
                              editProjectSettingsTab((prev) => {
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
                              editProjectSettingsTab((prev) => ({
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

      {/* 6. gRPC `.proto` Include Directories */}
      <If when={props.tab().subTab === "protos"}>
        <View class="flex-1 flex-col bg-card border border-border rounded-lg overflow-hidden">
          <View class="flex-row items-center justify-between px-3 py-2 bg-muted/60 border-b border-border">
            <Text class="text-[11px] font-semibold text-muted-foreground">
              protos.include_dirs · gRPC Protobuf 搜索根目录
            </Text>
            <Button
              testID="project-proto-add-btn"
              onPress={() =>
                editProjectSettingsTab((prev) => ({
                  ...prev,
                  protoDirs: [...(prev.protoDirs ?? []), "./protos"],
                }))
              }
              class="px-2 py-0.5 rounded bg-primary/15 hover:bg-primary/25 border border-primary/40"
            >
              <Text class="text-[10px] font-semibold text-primary">+ 添加目录</Text>
            </Button>
          </View>
          <Scroll class="flex-1">
            <View class="p-3 gap-2">
              <Each of={settings().protoDirs ?? []} key="index">
                {(dir, idx) => (
                  <View class="flex-row items-center gap-2">
                    <Input
                      testID={`project-proto-dir-${idx()}`}
                      value={dir()}
                      placeholder="./protos 或相对/绝对路径"
                      onChange={(e) =>
                        editProjectSettingsTab((prev) => {
                          const list = [...(prev.protoDirs ?? [])];
                          list[idx()] = e.value;
                          return { ...prev, protoDirs: list };
                        })
                      }
                      class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                    />
                    <Button
                      onPress={() =>
                        editProjectSettingsTab((prev) => ({
                          ...prev,
                          protoDirs: (prev.protoDirs ?? []).filter((_, i) => i !== idx()),
                        }))
                      }
                      class="size-8 rounded-md hover:bg-destructive/15 items-center justify-center shrink-0"
                    >
                      <Text class="text-xs text-muted-foreground">×</Text>
                    </Button>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>
    </View>
  );

  return (
    <View
      testID="project-settings-editor"
      class="flex-1 flex-col p-3 gap-2.5 min-h-0 min-w-0 overflow-hidden bg-background"
    >
      {/* Top Header Bar */}
      <View class="flex-row items-center justify-between gap-2 min-w-0">
        <View class="flex-1 flex-row items-center gap-2 min-w-0">
          <View class="px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-500/40 shrink-0">
            <Text class="text-[11px] font-semibold text-blue-600 dark:text-blue-400">项目</Text>
          </View>
          <Input
            testID="project-settings-name-input"
            value={settings().name ?? ""}
            placeholder="项目名称"
            onChange={(e) =>
              editProjectSettingsTab((prev) => ({ ...prev, name: e.value }))
            }
            class="flex-1 max-w-72 h-8 px-2.5 rounded-md border border-input bg-card text-foreground text-sm font-semibold"
          />
          <View class="px-2 py-0.5 rounded bg-muted border border-border shrink-0">
            <Text class="text-[11px] font-mono text-muted-foreground">project.yaml</Text>
          </View>
          <Text class="text-[11px] text-muted-foreground shrink-0">
            {props.tab().hasDraft ? "未保存" : "已保存"}
          </Text>
        </View>

        <View class="flex-row items-center gap-1.5 shrink-0">
          <Button
            testID="project-settings-yaml-toggle"
            onPress={toggleProjectSettingsYaml}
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
              testID="project-settings-reset-btn"
              onPress={resetProjectSettingsDraft}
              class="h-8 px-2.5 rounded-md bg-muted hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-muted-foreground">重置</Text>
            </Button>
          </If>
          <Button
            testID="project-settings-save-btn"
            disabled={props.tab().saving || !props.tab().hasDraft}
            onPress={() => void saveProjectSettingsTab()}
            class="h-8 px-3 rounded-md bg-primary items-center justify-center disabled:opacity-50"
          >
            <Text class="text-xs font-semibold text-primary-foreground">
              {props.tab().saving ? "保存中…" : "保存 YAML  ⌘S"}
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
              testID="project-yaml-preview"
              value={() => yamlPreview()}
              language={() => "yaml"}
              readOnly={true}
              toolbarLabel="project.yaml (实时预览)"
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>
    </View>
  );
}
