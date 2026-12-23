//! Model Context Protocol (MCP) Inspector workbench:
//! - Supports `stdio` subprocess (with stderr -> BottomDrawer `<Terminal readOnly />`),
//!   `streamable_http` (with `Mcp-Session-Id`), and `sse`
//! - Auto-discovers `tools/list`, renders interactive tool arguments editor & caller,
//!   supports snapshotting discovered tools into YAML for offline docs, and records full JSON-RPC frames

import { computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
import {
  Button,
  Input,
  ResizablePanel,
  ResizablePanelGroup,
  Tab,
  Tabs,
} from "nsh/base";
import type { McpToolSnapshot } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { tr } from "../i18n";
import { FrameTimeline } from "../inspectors/FrameTimeline";
import {
  bottomDrawerOpen,
  bottomDrawerTab,
  invokeMcpToolOnTab,
  notify,
  openSpecSyncPreview,
  type OpenTab,
  sendStreamMessage,
  startStreamForTab,
  stopStream,
  streamStates,
  updateTabDraft,
} from "../state/store";

export interface McpPanelProps {
  tab: () => OpenTab;
  showDocMeta: () => boolean;
}

function buildSampleArgsForTool(tool: McpToolSnapshot | null): string {
  if (!tool) return "{}";
  try {
    const schema = JSON.parse(tool.inputSchemaJson || "{}");
    const sample: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema.properties ?? {})) {
      const prop = v as Record<string, unknown>;
      sample[k] = prop.example ?? (prop.type === "integer" || prop.type === "number" ? 1 : "");
    }
    return JSON.stringify(sample, null, 2);
  } catch {
    return "{}";
  }
}

export function McpPanel(props: McpPanelProps) {
  const activeView = signal<"tools" | "wire">("tools");
  const st = computed(() => streamStates()[props.tab().id]);
  const isConnected = computed(
    () => st()?.status === "active" || st()?.status === "connecting",
  );

  // Use live discovered tools when connected, otherwise fall back to offline YAML snapshot!
  const effectiveTools = computed<McpToolSnapshot[]>(() => {
    const live = st()?.mcpTools ?? [];
    if (live.length > 0) return live;
    return props.tab().endpoint.mcpToolsSnapshot ?? [];
  });

  const selectedToolName = linkedSignal<string>(() => {
    const _tabId = props.tab().id;
    return effectiveTools()[0]?.name ?? "";
  });

  const selectedTool = computed<McpToolSnapshot | null>(() => {
    const list = effectiveTools();
    if (list.length === 0) return null;
    const name = selectedToolName();
    return list.find((t) => t.name === name) ?? list[0] ?? null;
  });

  const toolArgsJson = linkedSignal<string>(() => buildSampleArgsForTool(selectedTool()));
  const toolResult = linkedSignal<string>(() => {
    const _tabId = props.tab().id;
    return "";
  });
  const callingTool = signal<boolean>(false);

  const selectTool = (tool: McpToolSnapshot) => {
    selectedToolName.set(tool.name ?? "");
    toolArgsJson.set(buildSampleArgsForTool(tool));
  };

  const runSelectedTool = async () => {
    const tool = selectedTool();
    if (!tool?.name) return;
    callingTool.set(true);
    try {
      const out = await invokeMcpToolOnTab(props.tab().id, tool.name, toolArgsJson());
      toolResult.set(out);
    } catch (err) {
      toolResult.set(`Error: ${String(err)}`);
      notify(tr(`MCP Tool 执行失败: ${String(err)}`, `MCP tool call failed: ${String(err)}`), "error");
    } finally {
      callingTool.set(false);
    }
  };

  const syncSnapshotToYaml = () => {
    const live = st()?.mcpTools ?? [];
    if (live.length === 0) {
      notify(
        tr("请先连接 MCP Server 拉取最新 tools/list 后再固化快照", "Connect to the MCP Server to fetch tools/list before saving a snapshot"),
        "warn",
      );
      return;
    }
    openSpecSyncPreview(props.tab().id, {
      ...props.tab().endpoint,
      mcpToolsSnapshot: live,
    });
  };

  return (
    <View class="flex-1 flex-col gap-2 overflow-hidden">
      {/* Transport Configuration Bar */}
      <View class="flex-row items-center gap-1.5 min-w-0">
        <View class="h-8 px-2.5 rounded bg-pink-500/15 border border-pink-500/40 items-center justify-center shrink-0">
          <Text class="text-xs font-bold font-mono text-pink-600 dark:text-pink-400">MCP</Text>
        </View>

        <AppSelect
          value={props.tab().endpoint.mcpTransportType || "streamable_http"}
          options={[
            { value: "streamable_http", title: "Streamable HTTP", subtitle: tr("新版标准单端点", "Modern single-endpoint standard") },
            { value: "stdio", title: "stdio", subtitle: tr("本地子进程", "Local subprocess") },
            { value: "sse", title: "HTTP + SSE", subtitle: tr("Legacy 兼容模式", "Legacy compatibility mode") },
          ]}
          onChange={(val) => {
            if (val) {
              updateTabDraft(props.tab().id, (ep) => ({
                ...ep,
                mcpTransportType: val,
              }));
            }
          }}
          popupClass="min-w-60"
          trigger={
            <View class="h-8 px-2.5 flex-row items-center gap-1.5 rounded bg-card hover:bg-accent border border-input shrink-0">
              <Text class="text-xs font-mono text-foreground">
                {props.tab().endpoint.mcpTransportType || "streamable_http"}
              </Text>
              <Text class="text-xs text-muted-foreground">▾</Text>
            </View>
          }
        />

        <If
          when={(props.tab().endpoint.mcpTransportType || "streamable_http") === "stdio"}
          else={
            <Input
              value={props.tab().endpoint.mcpUrl ?? ""}
              placeholder="http://127.0.0.1:3001/mcp"
              onChange={(e) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, mcpUrl: e.value }))}
              class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-border rounded"
            />
          }
        >
          <Input
            value={props.tab().endpoint.mcpCommand ?? ""}
            placeholder="command (e.g. npx / uvx / python)"
            onChange={(e) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, mcpCommand: e.value }))}
            class="w-32 h-8 px-2 text-xs font-mono bg-card text-foreground border border-border rounded"
          />
          <Input
            value={(props.tab().endpoint.mcpArgs ?? []).join(" ")}
            placeholder={tr("args (空格分隔)", "args (space-separated)")}
            onChange={(e) =>
              updateTabDraft(props.tab().id, (ep) => ({
                ...ep,
                mcpArgs: e.value.trim() ? e.value.trim().split(/\s+/) : [],
              }))
            }
            class="flex-1 h-8 px-2 text-xs font-mono bg-card text-foreground border border-border rounded"
          />
        </If>

        <Button
          onPress={() => {
            bottomDrawerOpen.set(true);
            bottomDrawerTab.set("terminal");
          }}
          class="h-8 px-2.5 rounded bg-secondary border border-border items-center justify-center"
        >
          <Text class="text-xs text-secondary-foreground">{tr("Stderr 终端", "Stderr Terminal")}</Text>
        </Button>

        <Button
          testID="mcp-connect-btn"
          onPress={() => {
            if (isConnected()) {
              stopStream(props.tab().id);
            } else {
              void startStreamForTab(props.tab().id);
            }
          }}
          class={
            isConnected()
              ? "h-8 px-4 rounded bg-destructive items-center justify-center"
              : "h-8 px-4 rounded bg-primary items-center justify-center"
          }
        >
          <Text class="text-xs font-semibold text-primary-foreground">
            {isConnected() ? tr("断开 MCP", "Disconnect MCP") : tr("连接 MCP ⌘↩", "Connect MCP ⌘↩")}
          </Text>
        </Button>
      </View>

      {/* Status + Quick RPC Actions */}
      <View class="flex-row items-center justify-between gap-2 flex-wrap px-2 py-1 rounded bg-muted/40 border border-border/60">
        <View class="flex-row items-center gap-2">
          <Text class="text-[11px] font-mono text-foreground">
            {tr("状态:", "Status:")}{" "}
            {st()?.status ?? tr("offline (展示 YAML 离线文档快照)", "offline (showing YAML offline snapshot)")}
          </Text>
          <If when={Boolean(st()?.error)}>
            <Text class="text-[11px] font-mono text-destructive">· {st()?.error}</Text>
          </If>
        </View>
        <View class="flex-row items-center gap-1.5">
          <Button
            onPress={syncSnapshotToYaml}
            class="px-2 py-0.5 rounded bg-secondary border border-border"
          >
            <Text class="text-[10px] text-secondary-foreground">
              {tr("固化 Tools 快照至 YAML", "Save Tools Snapshot to YAML")}
            </Text>
          </Button>
          <Button
            disabled={!isConnected()}
            onPress={() => void sendStreamMessage(props.tab().id, "resources/list")}
            class="px-2 py-0.5 rounded bg-secondary border border-border disabled:opacity-40"
          >
            <Text class="text-[10px] font-mono text-secondary-foreground">resources/list</Text>
          </Button>
          <Button
            disabled={!isConnected()}
            onPress={() => void sendStreamMessage(props.tab().id, "prompts/list")}
            class="px-2 py-0.5 rounded bg-secondary border border-border disabled:opacity-40"
          >
            <Text class="text-[10px] font-mono text-secondary-foreground">prompts/list</Text>
          </Button>
          <Tabs orientation="horizontal" class="flex-row gap-1">
            <Tab
              selected={activeView() === "tools"}
              onPress={() => activeView.set("tools")}
              class="px-2 py-0.5 rounded selected:bg-primary/15"
            >
              <Text class="text-[11px] text-foreground">
                Tools ({effectiveTools().length})
              </Text>
            </Tab>
            <Tab
              selected={activeView() === "wire"}
              onPress={() => activeView.set("wire")}
              class="px-2 py-0.5 rounded selected:bg-primary/15"
            >
              <Text class="text-[11px] text-foreground">
                {tr(`JSON-RPC 抓包 (${(st()?.frames ?? []).length})`, `JSON-RPC Wire (${(st()?.frames ?? []).length})`)}
              </Text>
            </Tab>
          </Tabs>
        </View>
      </View>

      {/* Tools Discovery & Interactive Execution */}
      <If when={activeView() === "tools"}>
        <ResizablePanelGroup
          axis="horizontal"
          class="flex-1 min-h-0 border border-border rounded-md overflow-hidden"
          handleClass="bg-border group-hover:bg-primary"
        >
          <ResizablePanel size={250} minSize={180} class="bg-sidebar p-2 flex-col min-w-0 min-h-0 overflow-hidden gap-1.5">
            <Text class="text-[11px] font-semibold text-muted-foreground">
              {(st()?.mcpTools ?? []).length > 0
                ? tr("在线探测 Tools", "Live Discovered Tools")
                : tr("YAML 离线 Tools 快照", "Offline YAML Tools Snapshot")}
            </Text>
            <Scroll class="flex-1">
              <View class="gap-1.5">
                <Each of={effectiveTools()} key={(t) => t.name ?? ""}>
                  {(t) => (
                    <Button
                      onPress={() => selectTool(t())}
                      class={
                        selectedTool()?.name === t().name
                          ? "p-2 rounded bg-primary/15 border border-primary/50 items-start gap-0.5"
                          : "p-2 rounded bg-card border border-border hover:border-primary/40 items-start gap-0.5"
                      }
                    >
                      <Text class="text-xs font-bold font-mono text-foreground">{t().name}</Text>
                      <Text class="text-[10px] text-muted-foreground line-clamp-2">
                        {t().description || "No description"}
                      </Text>
                    </Button>
                  )}
                </Each>
              </View>
            </Scroll>
          </ResizablePanel>

          <ResizablePanel minSize={300} class="bg-card p-2.5 flex-col min-w-0 min-h-0 overflow-hidden gap-2">
            <If
              when={selectedTool()}
              else={
                <View class="flex-1 items-center justify-center">
                  <Text class="text-xs text-muted-foreground">
                    {tr("连接 MCP Server 后自动加载可用 Tools 列表", "Connect to the MCP Server to automatically discover available tools")}
                  </Text>
                </View>
              }
            >
              {(tool) => (
                <View class="flex-1 flex-col gap-2 overflow-hidden">
                  <View class="flex-row items-center justify-between">
                    <View class="flex-1">
                      <Text class="text-sm font-bold font-mono text-foreground">{tool().name}</Text>
                      <Text class="text-xs text-muted-foreground">{tool().description}</Text>
                    </View>
                    <Button
                      disabled={!isConnected() || callingTool()}
                      onPress={() => void runSelectedTool()}
                      class="h-8 px-3.5 rounded bg-primary items-center justify-center disabled:opacity-40"
                    >
                      <Text class="text-xs font-semibold text-primary-foreground">
                        {callingTool() ? tr("执行中...", "Running...") : tr("▶ 执行 tools/call", "▶ Run tools/call")}
                      </Text>
                    </Button>
                  </View>

                  <View class="flex-1 flex-row gap-2 overflow-hidden">
                    <SmartCodeEditor
                      value={toolArgsJson}
                      language={() => "json"}
                      toolbarLabel="Tool Arguments (JSON)"
                      onChange={(v) => toolArgsJson.set(v)}
                    />
                    <If when={props.showDocMeta()}>
                      <SmartCodeEditor
                        value={() => tool().inputSchemaJson || "{}"}
                        language={() => "json"}
                        readOnly={true}
                        toolbarLabel={tr("inputSchema 文档定义", "inputSchema Spec")}
                      />
                    </If>
                  </View>

                  <View class="h-44 flex-col">
                    <SmartCodeEditor
                      value={() => toolResult() || tr("// 点击「执行 tools/call」查看返回结果", '// Click "Run tools/call" to view the result')}
                      language={() => "json"}
                      readOnly={true}
                      toolbarLabel={tr("tools/call 返回结果", "tools/call Result")}
                    />
                  </View>
                </View>
              )}
            </If>
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>

      <If when={activeView() === "wire"}>
        <FrameTimeline
          frames={() => st()?.frames ?? []}
          emptyText={tr("连接后实时抓取全部 MCP JSON-RPC 2.0 报文", "All MCP JSON-RPC 2.0 messages will be captured here once connected")}
        />
      </If>
    </View>
  );
}
