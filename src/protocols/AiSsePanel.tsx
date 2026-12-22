//! AI SSE native streaming workbench:
//! - Multi-provider adapters (`openai-chat`, `openai-responses`, `anthropic`, `gemini`, `ollama`, `generic`)
//! - Live `AI SSE × MCP` closed-loop tool injection & tool_calls execution continuation
//! - `<TextView options={{ streaming: true }} />` incremental Markdown + `<Collapsible>` Thinking block
//! - Live TTFT / TPS / Token Telemetry + `<DiffView>` Benchmark comparison

import { computed, Scroll, signal, Text, View } from "nsh";
import {
  Button,
  Collapsible,
  Input,
  ResizablePanel,
  ResizablePanelGroup,
  Tab,
  Tabs,
  TextView,
} from "nsh/base";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { UnifiedKvTable } from "../editors/UnifiedKvTable";
import { FrameTimeline } from "../inspectors/FrameTimeline";
import {
  activeEnvironment,
  diffModal,
  executeAiToolCallAndContinue,
  type OpenTab,
  project,
  resolveEffectiveEnvService,
  startStreamForTab,
  stopStream,
  streamStates,
  updateTabDraft,
} from "../state/store";

export interface AiSsePanelProps {
  tab: () => OpenTab;
  showDocMeta: () => boolean;
}

const ADAPTERS = [
  { value: "openai-chat", title: "OpenAI Chat Completions", subtitle: "openai-chat" },
  { value: "openai-responses", title: "OpenAI Responses API", subtitle: "openai-responses" },
  { value: "anthropic", title: "Anthropic Messages", subtitle: "anthropic" },
  { value: "gemini", title: "Google Gemini", subtitle: "gemini" },
  { value: "ollama", title: "Ollama NDJSON", subtitle: "ollama" },
  { value: "generic", title: "Generic SSE", subtitle: "generic" },
];

export function AiSsePanel(props: AiSsePanelProps) {
  const reqTab = signal<"body" | "vars" | "mcp" | "headers">("body");
  const respTab = signal<"rendered" | "raw">("rendered");
  const thinkingOpen = signal<boolean>(true);
  const mockOutputs = signal<Record<string, string>>({});

  const st = computed(() => streamStates()[props.tab().id]);
  const isStreaming = computed(
    () => st()?.status === "active" || st()?.status === "connecting",
  );
  const tel = computed(() => st()?.aiTelemetry ?? null);

  const projectMcpServers = computed(() =>
    (project()?.endpoints ?? []).filter((e) => e.kind === "mcp"),
  );

  const isMcpMounted = (relPath: string) =>
    (props.tab().endpoint.aiMcpMounts ?? []).some((m) => m.mcpRelPath === relPath);

  const toggleMcpMount = (relPath: string) => {
    updateTabDraft(props.tab().id, (ep) => {
      const mounts = ep.aiMcpMounts ?? [];
      if (mounts.some((m) => m.mcpRelPath === relPath)) {
        return { ...ep, aiMcpMounts: mounts.filter((m) => m.mcpRelPath !== relPath) };
      }
      return {
        ...ep,
        aiMcpMounts: [
          ...mounts,
          { mcpRelPath: relPath, executionMode: "confirm", allowedTools: [] },
        ],
      };
    });
  };

  const resolvedService = computed(() =>
    resolveEffectiveEnvService(
      activeEnvironment()?.services,
      props.tab().endpoint.service || "ai_gateway",
    ),
  );
  const serviceOptions = computed(() => {
    const services = activeEnvironment()?.services ?? {};
    const list = Object.entries(services).map(([k, u]) => ({
      value: k,
      title: k,
      subtitle: u,
    }));
    const explicitSvc = (props.tab().endpoint.service ?? "").trim();
    if (explicitSvc && !Object.prototype.hasOwnProperty.call(services, explicitSvc)) {
      const resolved = resolvedService();
      list.unshift({
        value: explicitSvc,
        title: resolved.fallback ? `${explicitSvc} → ${resolved.key}` : resolved.key,
        subtitle: resolved.fallback
          ? resolved.url
            ? `当前环境未定义 ${explicitSvc}，已自动回退至 ${resolved.url}`
            : `当前环境未定义 ${explicitSvc}`
          : resolved.url,
      });
    }
    return list;
  });
  const serviceTriggerLabel = computed(() => {
    const explicitSvc = (props.tab().endpoint.service ?? "").trim();
    const resolved = resolvedService();
    if (explicitSvc) {
      return resolved.fallback && resolved.url ? `${explicitSvc} → ${resolved.key}` : explicitSvc;
    }
    return resolved.key;
  });

  const openBenchmarkDiff = () => {
    diffModal.set({
      open: true,
      title: `AI 输出回归对比 · ${props.tab().endpoint.name}`,
      oldLabel: "文档标杆输出 (Benchmark)",
      newLabel: "本次流式输出",
      oldValue: props.tab().endpoint.aiBenchmarkOutput || "(文档尚未设置标杆输出)",
      newValue: tel()?.contentText || "(尚无本次输出)",
      language: "markdown",
    });
  };

  return (
    <View class="flex-1 flex-col gap-2 overflow-hidden">
      {/* Top Endpoint + Adapter + Stream Button */}
      <View class="flex-row items-center gap-1.5 min-w-0">
        <View class="h-8 px-2.5 rounded bg-purple-500/15 border border-purple-500/40 items-center justify-center shrink-0">
          <Text class="text-xs font-bold font-mono text-purple-600 dark:text-purple-400">AI SSE</Text>
        </View>

        <AppSelect
          value={props.tab().endpoint.aiAdapter || "openai-chat"}
          options={ADAPTERS}
          onChange={(val) => {
            if (val) {
              updateTabDraft(props.tab().id, (ep) => ({ ...ep, aiAdapter: val }));
            }
          }}
          popupClass="min-w-64"
          trigger={
            <View class="h-8 px-2.5 flex-row items-center gap-1.5 rounded bg-card hover:bg-accent border border-input shrink-0">
              <Text class="text-[11px] font-mono text-foreground">
                {props.tab().endpoint.aiAdapter || "openai-chat"}
              </Text>
              <Text class="text-xs text-muted-foreground">▾</Text>
            </View>
          }
        />

        <If when={serviceOptions().length > 0}>
          <AppSelect
            value={props.tab().endpoint.service?.trim() || resolvedService().key}
            options={serviceOptions()}
            onChange={(val) => {
              if (val) updateTabDraft(props.tab().id, (ep) => ({ ...ep, service: val }));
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
          value={props.tab().endpoint.path ?? ""}
          placeholder="/v1/chat/completions 或完整 LLM URL"
          onChange={(e) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, path: e.value }))}
          class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-border rounded"
        />

        <Button
          testID="aisse-stream-btn"
          onPress={() => {
            if (isStreaming()) {
              stopStream(props.tab().id);
            } else {
              void startStreamForTab(props.tab().id);
            }
          }}
          class={
            isStreaming()
              ? "h-8 px-4 rounded bg-destructive items-center justify-center"
              : "h-8 px-4 rounded bg-primary items-center justify-center"
          }
        >
          <Text class="text-xs font-semibold text-primary-foreground">
            {isStreaming() ? "停止生成" : "Stream ⌘↩"}
          </Text>
        </Button>
      </View>

      <View class="flex-row items-center justify-between gap-2 px-2 py-0.5 rounded bg-muted/40 border border-border/60 min-w-0">
        <Text class="text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1">
          → {props.tab().resolvedUrl}
        </Text>
        <Text class="text-[10px] font-mono text-purple-600 dark:text-purple-400 shrink-0">
          已挂载 MCP Server: {(props.tab().endpoint.aiMcpMounts ?? []).length} 个
        </Text>
      </View>

      <ResizablePanelGroup
        axis="vertical"
        class="flex-1 min-h-0"
        handleClass="bg-transparent hover:bg-primary/40"
      >
        {/* Top: Request / Prompt Variables / MCP Mounts */}
        <ResizablePanel size={270} minSize={140} class="flex-col min-h-0 overflow-hidden gap-1.5 pb-1.5">
          <Tabs orientation="horizontal" class="flex-row items-center gap-1 border-b border-border pb-1">
            {(
              [
                ["body", "请求体 JSON"],
                ["vars", `Prompt 变量 (${(props.tab().endpoint.query ?? []).length})`],
                ["mcp", `🔌 挂载 MCP (${(props.tab().endpoint.aiMcpMounts ?? []).length})`],
                ["headers", `Headers (${(props.tab().endpoint.headers ?? []).length})`],
              ] as const
            ).map(([id, label]) => (
              <Tab
                selected={reqTab() === id}
                onPress={() => reqTab.set(id)}
                class="px-2.5 py-1 rounded selected:bg-primary/15"
              >
                <Text
                  class={
                    reqTab() === id
                      ? "text-xs font-semibold text-primary"
                      : "text-xs text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </Tab>
            ))}
          </Tabs>

          <If when={reqTab() === "body"}>
            <SmartCodeEditor
              value={() => props.tab().endpoint.body ?? ""}
              language={() => "json"}
              toolbarLabel="LLM Request Payload (发包时自动注入已挂载的 MCP Tools)"
              onChange={(val) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, body: val }))}
            />
          </If>

          <If when={reqTab() === "vars"}>
            <UnifiedKvTable
              rows={() => props.tab().endpoint.query ?? []}
              showDocMeta={props.showDocMeta}
              keyPlaceholder="user_question"
              valuePlaceholder="替换进 body 里的 {{user_question}}"
              emptyLabel="暂无 Prompt 模板变量"
              addLabel="+ 添加变量"
              onChange={(rows, isSpec) =>
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, query: rows }), isSpec)
              }
            />
          </If>

          <If when={reqTab() === "mcp"}>
            <Scroll class="flex-1 bg-card border border-border rounded-md p-2.5">
              <View class="gap-2">
                <Text class="text-xs font-semibold text-foreground">
                  AI SSE × MCP 本地工具联调闭环
                </Text>
                <Text class="text-[11px] text-muted-foreground">
                  勾选下方项目内 MCP Server 后，发送请求时 Rust 引擎将自动把其 `tools/list` 注入大模型 `tools` 字段；收到模型 `tool_calls` 后可一键由本地 MCP 执行并自动续写下一轮流式对话。
                </Text>
                <Each of={projectMcpServers()} key={(m) => m.relPath ?? ""}>
                  {(mcp) => (
                    <Button
                      onPress={() => toggleMcpMount(mcp().relPath ?? "")}
                      class={
                        isMcpMounted(mcp().relPath ?? "")
                          ? "p-2.5 rounded bg-primary/10 border border-primary/50 flex-row items-center justify-between"
                          : "p-2.5 rounded bg-background border border-border flex-row items-center justify-between"
                      }
                    >
                      <View class="gap-0.5">
                        <Text class="text-xs font-semibold text-foreground">
                          {isMcpMounted(mcp().relPath ?? "") ? "☑ " : "☐ "}
                          {mcp().name} ({mcp().mcpTransportType})
                        </Text>
                        <Text class="text-[10px] font-mono text-muted-foreground">
                          {(mcp().mcpToolsSnapshot ?? []).map((t) => t.name).join(", ") || mcp().relPath}
                        </Text>
                      </View>
                      <Text class="text-[10px] font-semibold text-primary">
                        {isMcpMounted(mcp().relPath ?? "") ? "已挂载" : "点击挂载"}
                      </Text>
                    </Button>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>

          <If when={reqTab() === "headers"}>
            <UnifiedKvTable
              rows={() => props.tab().endpoint.headers ?? []}
              showDocMeta={props.showDocMeta}
              addLabel="+ 添加 Header"
              onChange={(rows, isSpec) =>
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, headers: rows }), isSpec)
              }
            />
          </If>
        </ResizablePanel>

        {/* Bottom: Live AI Streaming Renderer + Telemetry + Raw SSE Stream */}
        <ResizablePanel minSize={160} class="flex-col min-h-0 overflow-hidden gap-1.5 pt-1.5">
          {/* Telemetry Bar */}
          <View class="flex-row items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 rounded bg-card border border-border">
            <View class="flex-row items-center gap-3 flex-wrap">
              <Text class="text-xs font-bold font-mono text-purple-600 dark:text-purple-400">
                {st()?.status ?? "idle"}
              </Text>
              <Text class="text-xs font-mono text-foreground">
                TTFT: {tel()?.ttftMs ?? 0}ms
              </Text>
              <Text class="text-xs font-mono text-emerald-500">
                {tel()?.tps ?? 0} tok/s
              </Text>
              <Text class="text-xs font-mono text-muted-foreground">
                Tokens: P {tel()?.promptTokens ?? 0} / R {tel()?.reasoningTokens ?? 0} / C{" "}
                {tel()?.completionTokens ?? 0}
              </Text>
            </View>

            <View class="flex-row items-center gap-1.5">
              <Button
                onPress={openBenchmarkDiff}
                class="px-2 py-0.5 rounded bg-secondary border border-border"
              >
                <Text class="text-[11px] text-secondary-foreground">对比标杆 Diff</Text>
              </Button>
              <Tabs orientation="horizontal" class="flex-row gap-1">
                <Tab
                  selected={respTab() === "rendered"}
                  onPress={() => respTab.set("rendered")}
                  class="px-2 py-0.5 rounded selected:bg-primary/15"
                >
                  <Text class="text-[11px] text-foreground">✨ 流式渲染</Text>
                </Tab>
                <Tab
                  selected={respTab() === "raw"}
                  onPress={() => respTab.set("raw")}
                  class="px-2 py-0.5 rounded selected:bg-primary/15"
                >
                  <Text class="text-[11px] text-foreground">
                    📊 Raw SSE ({(st()?.frames ?? []).length})
                  </Text>
                </Tab>
              </Tabs>
            </View>
          </View>

          <If when={respTab() === "rendered"}>
            <Scroll class="flex-1 bg-card border border-border rounded-md p-3">
              <View class="gap-3">
                <If when={Boolean(st()?.error)}>
                  <View class="p-2 rounded bg-destructive/15 border border-destructive/40">
                    <Text class="text-xs font-mono text-destructive">{st()?.error}</Text>
                  </View>
                </If>

                {/* Collapsible Thinking / Reasoning Block */}
                <If when={Boolean(tel()?.reasoningText)}>
                  <Collapsible
                    open={thinkingOpen()}
                    class="rounded-md bg-muted/50 border border-border p-2"
                    content={
                      <View class="pt-2 border-t border-border/60 mt-1.5">
                        <Text class="text-xs font-mono text-muted-foreground">
                          {tel()?.reasoningText}
                        </Text>
                      </View>
                    }
                  >
                    <Button
                      onPress={() => thinkingOpen.update((v) => !v)}
                      class="flex-row items-center justify-between"
                    >
                      <Text class="text-xs font-semibold text-foreground">
                        {thinkingOpen() ? "▾" : "▸"} 🧠 Thinking / 深度思考链
                      </Text>
                      <Text class="text-[10px] font-mono text-muted-foreground">
                        {(tel()?.reasoningText ?? "").length} chars
                      </Text>
                    </Button>
                  </Collapsible>
                </If>

                {/* Streaming Markdown Output via Native `<TextView options={{ streaming: true }} />` */}
                <If
                  when={Boolean(tel()?.contentText)}
                  else={
                    <If when={!tel()?.reasoningText && (tel()?.toolCalls ?? []).length === 0}>
                      <Text class="text-xs text-muted-foreground">
                        点击「Stream ⌘↩」开始流式推理 — 支持增量 Markdown、公式、代码块、Thinking 折叠及 MCP Tool Call 闭环执行。
                      </Text>
                    </If>
                  }
                >
                  <TextView
                    markdown={tel()?.contentText ?? ""}
                    options={{ streaming: true }}
                    selectable={true}
                    class="flex-1"
                  />
                </If>

                {/* Interactive Tool Call Cards (AI SSE × MCP Bridge!) */}
                <If when={(tel()?.toolCalls ?? []).length > 0}>
                  <View class="gap-2">
                    <Text class="text-xs font-semibold text-primary">
                      🔧 模型触发 Tool Calls ({(tel()?.toolCalls ?? []).length})
                    </Text>
                    <Each of={tel()?.toolCalls ?? []} key={(tc) => tc.id || tc.name || ""}>
                      {(tc) => (
                        <View class="p-2.5 rounded-md bg-background border border-primary/40 gap-2">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-xs font-bold font-mono text-primary">
                              {tc().name} ({tc().id || "call"})
                            </Text>
                            <View class="flex-row gap-1.5">
                              <Button
                                onPress={() =>
                                  void executeAiToolCallAndContinue(
                                    props.tab().id,
                                    tc().id ?? "",
                                    tc().name ?? "",
                                    tc().argumentsJson ?? "{}",
                                  )
                                }
                                class="px-2.5 py-1 rounded bg-primary"
                              >
                                <Text class="text-[11px] font-semibold text-primary-foreground">
                                  ⚡ 经本地 MCP 执行并续写
                                </Text>
                              </Button>
                              <Button
                                onPress={() =>
                                  void executeAiToolCallAndContinue(
                                    props.tab().id,
                                    tc().id ?? "",
                                    tc().name ?? "",
                                    tc().argumentsJson ?? "{}",
                                    mockOutputs()[tc().id ?? tc().name ?? ""] || '{"ok":true}',
                                  )
                                }
                                class="px-2.5 py-1 rounded bg-secondary border border-border"
                              >
                                <Text class="text-[11px] text-secondary-foreground">
                                  用模拟值续写
                                </Text>
                              </Button>
                            </View>
                          </View>
                          <Text class="text-[11px] font-mono text-muted-foreground">
                            Arguments: {tc().argumentsJson || "{}"}
                          </Text>
                          <Input
                            value={mockOutputs()[tc().id ?? tc().name ?? ""] ?? ""}
                            placeholder='可选：填入模拟 Tool 返回结果（如 {"status":"shipped"}）后点击「用模拟值续写」'
                            onChange={(e) => {
                              const k = tc().id ?? tc().name ?? "";
                              mockOutputs.update((prev) => ({ ...prev, [k]: e.value }));
                            }}
                            class="h-7 px-2 text-xs font-mono bg-card text-foreground border border-border rounded"
                          />
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            </Scroll>
          </If>

          <If when={respTab() === "raw"}>
            <FrameTimeline
              frames={() => st()?.frames ?? []}
              emptyText="流式开始后在此实时查看每条 SSE 原始帧与间隔毫秒数"
            />
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
