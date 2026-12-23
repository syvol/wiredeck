//! Pure Documentation & Design Studio View (`📖 纯文档` mode & left pane of `◫ 分屏` mode).
//! Renders Markdown description via `<TextView>`, parameter/event/tool/proto specifications,
//! interactive edit toggle, multi-language codegen, and 1-click jump to Debug mode.

import { Clipboard, computed, Scroll, signal, Text, View } from "nsh";
import { Button, Input, Tab, Tabs, TextView } from "nsh/base";
import { InteropApi, type EndpointStatus } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { SchemaDocTreeView } from "../editors/VisualSchemaTree";
import { tr } from "../i18n";
import { protocolBadgeStyle } from "../shell/Sidebar";
import {
  activeEnvId,
  notify,
  openSpecSyncPreview,
  type OpenTab,
  project,
  setTabMode,
  updateTabDraft,
} from "../state/store";

export interface DocStudioViewProps {
  tab: () => OpenTab;
}

const CODEGEN_LANGS = [
  { id: "curl", label: "cURL" },
  { id: "rust", label: "Rust" },
  { id: "typescript", label: "TypeScript" },
  { id: "python", label: "Python" },
  { id: "go", label: "Go" },
  { id: "grpcurl", label: "grpcurl" },
] as const;

export function DocStudioView(props: DocStudioViewProps) {
  const editing = signal(false);
  const codeLang = signal<string>("curl");
  const selectedRespCode = signal<string>("");
  const isSplitCompact = computed(() => props.tab().mode === "split");

  const responseEntries = computed(() =>
    Object.entries(props.tab().endpoint.responseSchemas ?? {}),
  );

  const activeRespCode = computed(() => {
    const entries = responseEntries();
    if (entries.length === 0) return "";
    const chosen = selectedRespCode();
    if (chosen && entries.some(([k]) => k === chosen)) return chosen;
    if (entries.some(([k]) => k === "200")) return "200";
    return entries[0][0];
  });

  const activeRespSchema = computed(() => {
    const code = activeRespCode();
    if (!code) return "";
    return props.tab().endpoint.responseSchemas?.[code] ?? "";
  });

  const badge = computed(() =>
    protocolBadgeStyle(props.tab().endpoint.kind, props.tab().endpoint.method),
  );

  const generatedSnippet = computed(() => {
    const p = project();
    const ep = props.tab().endpoint;
    const lang = ep.kind === "grpc" && codeLang() === "curl" ? "grpcurl" : codeLang();
    try {
      return InteropApi.generateCode(p?.rootPath ?? "", activeEnvId(), ep, lang);
    } catch (err) {
      return `// Codegen error: ${String(err)}`;
    }
  });

  const copySnippet = async () => {
    await Clipboard.writeText(generatedSnippet());
    notify(
      tr(
        `已复制 ${codeLang().toUpperCase()} 调用代码`,
        `Copied ${codeLang().toUpperCase()} snippet`,
      ),
      "success",
    );
  };

  return (
    <Scroll testID="doc-studio-view" class="flex-1 bg-card border border-border rounded-md">
      <View class="p-4 gap-4">
        {/* Header: Title + Status + Actions */}
        <View class="flex-row items-start justify-between gap-3 border-b border-border pb-3 flex-wrap">
          <View class="flex-1 min-w-52 gap-1.5">
            <View class="flex-row items-center gap-2 flex-wrap">
              <View
                style={{
                  backgroundColor: `${badge().color}22`,
                  borderColor: `${badge().color}66`,
                  borderWidth: 1,
                }}
                class="px-2 py-0.5 rounded"
              >
                <Text
                  style={{ color: badge().color }}
                  class="text-xs font-bold font-mono"
                >
                  {badge().label}
                </Text>
              </View>
              <If
                when={editing()}
                else={
                  <Text class="text-lg font-bold text-foreground">
                    {props.tab().endpoint.name || tr("未命名接口", "Untitled Endpoint")}
                  </Text>
                }
              >
                <Input
                  value={props.tab().endpoint.name ?? ""}
                  onChange={(e) =>
                    updateTabDraft(props.tab().id, (ep) => ({ ...ep, name: e.value }), true)
                  }
                  class="h-8 px-2 text-sm font-bold bg-background text-foreground border border-border rounded min-w-56"
                />
              </If>

              <AppSelect
                value={props.tab().endpoint.status || "developing"}
                options={[
                  { value: "designing", title: tr("设计中", "Designing"), subtitle: "designing" },
                  { value: "developing", title: tr("开发中", "Developing"), subtitle: "developing" },
                  { value: "released", title: tr("已发布", "Released"), subtitle: "released" },
                  { value: "deprecated", title: tr("已废弃", "Deprecated"), subtitle: "deprecated" },
                ]}
                onChange={(val) => {
                  if (val) {
                    updateTabDraft(
                      props.tab().id,
                      (ep) => ({ ...ep, status: val as EndpointStatus }),
                      true,
                    );
                  }
                }}
                popupClass="min-w-48"
                trigger={
                  <View class="px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border flex-row items-center gap-1">
                    <Text class="text-[11px] font-medium text-secondary-foreground">
                      {props.tab().endpoint.status || "developing"}
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">▾</Text>
                  </View>
                }
              />
            </View>

            <Text class="text-xs font-mono text-muted-foreground">
              {props.tab().endpoint.service ? `[${props.tab().endpoint.service}] ` : ""}
              {props.tab().endpoint.path || props.tab().endpoint.mcpUrl || props.tab().endpoint.grpcService}
              {"  ·  "}
              {props.tab().resolvedUrl}
            </Text>
          </View>

          <View class="flex-row items-center gap-1.5">
            <Button
              onPress={() => editing.update((v) => !v)}
              class="h-7 px-2.5 rounded bg-secondary border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">
                {editing() ? tr("完成编辑", "Done") : tr("✎ 编辑说明", "✎ Edit Docs")}
              </Text>
            </Button>
            <Button
              onPress={() => openSpecSyncPreview(props.tab().id)}
              class="h-7 px-2.5 rounded bg-secondary border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">
                {tr("保存 YAML Spec", "Save YAML Spec")}
              </Text>
            </Button>
            <Button
              testID="doc-jump-debug-btn"
              onPress={() => setTabMode(props.tab().id, "blended")}
              class="h-7 px-3 rounded bg-primary items-center justify-center"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {tr("▶ 带入示例去调试", "▶ Try in Debugger")}
              </Text>
            </Button>
          </View>
        </View>

        {/* Markdown Description (Read or Edit) */}
        <View class="gap-1.5">
          <Text class="text-xs font-semibold text-muted-foreground uppercase">
            {tr("接口说明 (Markdown)", "Description (Markdown)")}
          </Text>
          <If
            when={editing()}
            else={
              <View class="p-3 rounded-md bg-background/60 border border-border/70">
                <TextView
                  markdown={
                    props.tab().endpoint.description ||
                    tr(
                      "_暂无接口说明，点击右上角「编辑说明」补充文档。_",
                      '_No description yet. Click "Edit Docs" above to add documentation._',
                    )
                  }
                  selectable={true}
                />
              </View>
            }
          >
            <Input
              multiline={true}
              value={props.tab().endpoint.description ?? ""}
              placeholder={tr(
                "支持完整 Markdown 语法编写接口业务规则与注意事项...",
                "Write endpoint rules and notes using Markdown...",
              )}
              onChange={(e) =>
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, description: e.value }), true)
              }
              class="h-32 p-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
            />
          </If>
        </View>

        {/* Parameters Specification Table */}
        <If
          when={
            (props.tab().endpoint.pathParams ?? []).length > 0 ||
            (props.tab().endpoint.headers ?? []).length > 0 ||
            (props.tab().endpoint.query ?? []).length > 0
          }
        >
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">
              {tr("请求参数与 Header 规范", "Request Parameters & Headers")}
            </Text>
            <View class="border border-border rounded-md overflow-hidden">
              <If
                when={isSplitCompact()}
                else={
                  <View>
                    <View class="flex-row bg-muted/60 px-3 py-1.5 border-b border-border gap-2">
                      <Text class="w-36 text-[11px] font-semibold text-muted-foreground shrink-0">
                        {tr("参数名", "Name")}
                      </Text>
                      <Text class="w-16 text-[11px] font-semibold text-muted-foreground shrink-0">
                        {tr("位置", "In")}
                      </Text>
                      <Text class="w-24 text-[11px] font-semibold text-muted-foreground shrink-0">
                        {tr("类型 / 必填", "Type / Req")}
                      </Text>
                      <Text class="flex-1 min-w-0 text-[11px] font-semibold text-muted-foreground">
                        {tr("说明与枚举", "Description & Enum")}
                      </Text>
                    </View>
                    <Each
                      of={[
                        ...(props.tab().endpoint.pathParams ?? []).map((p) => ({
                          ...p,
                          loc: "Path",
                        })),
                        ...(props.tab().endpoint.headers ?? []).map((h) => ({ ...h, loc: "Header" })),
                        ...(props.tab().endpoint.query ?? []).map((q) => ({
                          ...q,
                          loc: props.tab().endpoint.kind === "aisse" ? "Prompt Var" : "Query",
                        })),
                      ]}
                      key="index"
                    >
                      {(p) => (
                        <View class="flex-row px-3 py-1.5 border-b border-border/50 gap-2 items-center">
                          <Text class="w-36 text-xs font-mono font-semibold text-foreground shrink-0">
                            {p().key}
                          </Text>
                          <Text class="w-16 text-[11px] font-mono text-muted-foreground shrink-0">
                            {p().loc}
                          </Text>
                          <Text class="w-24 text-[11px] font-mono text-foreground shrink-0">
                            {p().paramType || "string"}
                            {p().required ? " *" : ""}
                          </Text>
                          <Text class="flex-1 min-w-0 text-xs text-muted-foreground">
                            {p().description || "-"}
                            {(p().enumValues ?? []).length > 0
                              ? ` [${(p().enumValues ?? []).join(" | ")}]`
                              : ""}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                }
              >
                <View>
                  <Each
                    of={[
                      ...(props.tab().endpoint.pathParams ?? []).map((p) => ({
                        ...p,
                        loc: "Path",
                      })),
                      ...(props.tab().endpoint.headers ?? []).map((h) => ({ ...h, loc: "Header" })),
                      ...(props.tab().endpoint.query ?? []).map((q) => ({
                        ...q,
                        loc: props.tab().endpoint.kind === "aisse" ? "Prompt Var" : "Query",
                      })),
                    ]}
                    key="index"
                  >
                    {(p) => (
                      <View class="px-3 py-2 border-b border-border/50 gap-1">
                        <View class="flex-row items-center justify-between gap-2 min-w-0">
                          <Text class="text-xs font-mono font-semibold text-foreground flex-1 min-w-0 line-clamp-1">
                            {p().key}
                          </Text>
                          <View class="flex-row items-center gap-1.5 shrink-0">
                            <View class="px-1.5 py-0.5 rounded bg-muted border border-border">
                              <Text class="text-[10px] font-mono text-muted-foreground">
                                {p().loc}
                              </Text>
                            </View>
                            <Text class="text-[11px] font-mono text-foreground">
                              {p().paramType || "string"}
                              {p().required ? " *" : ""}
                            </Text>
                          </View>
                        </View>
                        <Text class="text-xs text-muted-foreground">
                          {p().description || "-"}
                          {(p().enumValues ?? []).length > 0
                            ? ` [${(p().enumValues ?? []).join(" | ")}]`
                            : ""}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </View>
          </View>
        </If>

        {/* WebSocket Events Catalog */}
        <If when={props.tab().endpoint.kind === "ws" && (props.tab().endpoint.wsEvents ?? []).length > 0}>
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">
              {tr("WebSocket 收发消息事件字典 (Events Catalog)", "WebSocket Events Catalog")}
            </Text>
            <Each of={props.tab().endpoint.wsEvents ?? []} key="index">
              {(ev) => (
                <View class="p-2.5 rounded-md bg-background border border-border gap-1">
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs font-bold font-mono text-sky-600 dark:text-sky-400">
                      {ev().direction === "receive"
                        ? tr("↙ 服务端推送", "↙ Server Push")
                        : tr("↗ 客户端发送", "↗ Client Send")}
                    </Text>
                    <Text class="text-xs font-semibold text-foreground">{ev().name}</Text>
                    <If when={Boolean(ev().matchExpr)}>
                      <Text class="text-[10px] font-mono text-muted-foreground">
                        match: {ev().matchExpr}
                      </Text>
                    </If>
                  </View>
                  <Text class="text-xs text-muted-foreground">{ev().description}</Text>
                  <If when={Boolean(ev().example)}>
                    <Text class="text-[11px] font-mono text-foreground bg-muted/40 p-2 rounded">
                      {ev().example}
                    </Text>
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>

        {/* MCP Offline Tools Snapshot Documentation */}
        <If when={props.tab().endpoint.kind === "mcp"}>
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">
              {tr(
                `MCP Tools 离线文档快照 (${(props.tab().endpoint.mcpToolsSnapshot ?? []).length} 个工具)`,
                `MCP Tools Offline Snapshot (${(props.tab().endpoint.mcpToolsSnapshot ?? []).length} tool(s))`,
              )}
            </Text>
            <Each of={props.tab().endpoint.mcpToolsSnapshot ?? []} key={(t) => t.name ?? ""}>
              {(tool) => (
                <View class="p-2.5 rounded-md bg-background border border-border gap-1">
                  <Text class="text-xs font-bold font-mono text-pink-600 dark:text-pink-400">{tool().name}</Text>
                  <Text class="text-xs text-muted-foreground">{tool().description}</Text>
                  <If when={Boolean(tool().inputSchemaJson)}>
                    <SchemaDocTreeView
                      schemaJson={() => tool().inputSchemaJson ?? "{}"}
                      compact={true}
                    />
                  </If>
                </View>
              )}
            </Each>
          </View>
        </If>

        {/* gRPC Proto Documentation */}
        <If when={props.tab().endpoint.kind === "grpc" && props.tab().grpcServices.length > 0}>
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">
              {tr(
                "gRPC Protobuf 服务契约 (protox 自动解析源码注释)",
                "gRPC Protobuf Contract (parsed from .proto via protox)",
              )}
            </Text>
            <Each of={props.tab().grpcServices} key={(s) => s.fullName ?? ""}>
              {(svc) => (
                <View class="p-2.5 rounded-md bg-background border border-border gap-1.5">
                  <Text class="text-xs font-bold font-mono text-cyan-600 dark:text-cyan-400">{svc().fullName}</Text>
                  <If when={Boolean(svc().docComment)}>
                    <Text class="text-xs text-muted-foreground">{svc().docComment}</Text>
                  </If>
                  <Each of={svc().methods ?? []} key={(m) => m.name ?? ""}>
                    {(m) => (
                      <View class="pl-2 border-l-2 border-cyan-500/40 gap-0.5">
                        <Text class="text-xs font-mono font-semibold text-foreground">
                          rpc {m().name}({m().inputType}) → {m().outputType} [{m().callType}]
                        </Text>
                        <If when={Boolean(m().docComment)}>
                          <Text class="text-[11px] text-muted-foreground">{m().docComment}</Text>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </If>

        {/* Request & Response Structured Schemas (No Raw JSON) */}
        <If when={Boolean(props.tab().endpoint.bodySchemaJson)}>
          <View class="gap-1.5">
            <Text class="text-xs font-semibold text-muted-foreground">
              {tr("请求体数据结构", "Request Body Schema")}
            </Text>
            <SchemaDocTreeView
              schemaJson={() => props.tab().endpoint.bodySchemaJson ?? "{}"}
              schemaRef={props.tab().endpoint.bodySchemaRef}
              compact={isSplitCompact()}
            />
          </View>
        </If>

        <If when={responseEntries().length > 0}>
          <View class="gap-2">
            <View class="flex-row items-center justify-between gap-2 flex-wrap">
              <Text class="text-xs font-semibold text-muted-foreground">
                {tr("期望响应数据结构", "Expected Response Schema")}
              </Text>
              <View class="flex-row items-center gap-1 flex-wrap">
                <Each of={responseEntries()} key={(e) => e[0]}>
                  {(entry) => (
                    <Button
                      testID={`doc-resp-code-${entry()[0]}`}
                      onPress={() => selectedRespCode.set(entry()[0])}
                      class={
                        activeRespCode() === entry()[0]
                          ? "px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40"
                          : "px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
                      }
                    >
                      <Text
                        class={
                          activeRespCode() === entry()[0]
                            ? "text-[11px] font-mono font-semibold text-emerald-600 dark:text-emerald-400"
                            : "text-[11px] font-mono text-muted-foreground"
                        }
                      >
                        HTTP {entry()[0]}
                      </Text>
                    </Button>
                  )}
                </Each>
              </View>
            </View>
            <SchemaDocTreeView
              schemaJson={activeRespSchema}
              compact={isSplitCompact()}
            />
          </View>
        </If>

        {/* Multi-Language Client Code Generator */}
        <View class="gap-1.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-semibold text-muted-foreground">
              {tr("客户端调用代码生成 (Codegen)", "Client Code Generator (Codegen)")}
            </Text>
            <Button
              onPress={() => void copySnippet()}
              class="px-2.5 py-0.5 rounded bg-secondary border border-border"
            >
              <Text class="text-[11px] text-secondary-foreground">{tr("复制代码", "Copy Code")}</Text>
            </Button>
          </View>
          <Tabs orientation="horizontal" class="flex-row gap-1">
            {CODEGEN_LANGS.map((l) => (
              <Tab
                selected={codeLang() === l.id}
                onPress={() => codeLang.set(l.id)}
                class="px-2 py-0.5 rounded selected:bg-primary/15"
              >
                <Text
                  class={
                    codeLang() === l.id
                      ? "text-[11px] font-semibold text-primary"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  {l.label}
                </Text>
              </Tab>
            ))}
          </Tabs>
          <View class="h-44">
            <SmartCodeEditor
              value={generatedSnippet}
              language={() => (codeLang() === "typescript" ? "typescript" : codeLang() === "rust" ? "rust" : "text")}
              readOnly={true}
              showToolbar={false}
            />
          </View>
        </View>
      </View>
    </Scroll>
  );
}
