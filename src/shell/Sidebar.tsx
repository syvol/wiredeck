//! Left Activity Bar + Multi-Protocol Asset Explorer (`<Tree>`),
//! Shared Schemas (`schemas/*.schema.yaml`), Collection Runner (M7), and SQLite History (M8).

import { Clipboard, computed, Scroll, signal, Text, View } from "nsh";
import { Button, Checkbox, Input, Tree, type TreeEntry, type TreeItem } from "nsh/base";
import { Menu } from "nsh/desktop";
import { InteropApi, type EndpointDoc, type ProtocolKind, type SchemaDoc } from "wiredeck-native";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import {
  activeEnvId,
  activeTab,
  archiveModalTabId,
  clearProjectHistory,
  createScratchpadTab,
  deleteEndpointFromProject,
  historyEntries,
  newEndpointDefaultFolder,
  newEndpointModalOpen,
  notify,
  openEndpointTab,
  openResponseDiffWithHistory,
  project,
  projectHubOpen,
  runCollectionAdvancedSuite,
  runnerBusy,
  runnerReport,
  saveSchemaModel,
  scratchpadModalOpen,
  sidebarFilter,
  sidebarSection,
  type SidebarSection,
} from "../state/store";

export function protocolBadgeStyle(kind?: ProtocolKind, method?: string): {
  label: string;
  color: string;
} {
  if (kind === "ws") return { label: "WS", color: "#0ea5e9" };
  if (kind === "aisse") return { label: "SSE", color: "#a855f7" };
  if (kind === "mcp") return { label: "MCP", color: "#ec4899" };
  if (kind === "grpc") return { label: "gRPC", color: "#06b6d4" };
  const m = (method ?? "GET").trim().toUpperCase() || "GET";
  if (m === "GET") return { label: "GET", color: "#22c55e" };
  if (m === "HEAD") return { label: "HEAD", color: "#64748b" };
  if (m === "POST") return { label: "POST", color: "#f59e0b" };
  if (m === "PUT") return { label: "PUT", color: "#3b82f6" };
  if (m === "DELETE") return { label: "DEL", color: "#ef4444" };
  if (m === "CONNECT") return { label: "CONN", color: "#06b6d4" };
  if (m === "OPTIONS") return { label: "OPT", color: "#0ea5e9" };
  if (m === "TRACE") return { label: "TRACE", color: "#14b8a6" };
  if (m === "PATCH") return { label: "PATCH", color: "#8b5cf6" };
  if (m === "QUERY") return { label: "QUERY", color: "#10b981" };
  return { label: m.slice(0, 6), color: "#ec4899" };
}

export function AppSidebar() {
  const selectedSchema = signal<SchemaDoc | null>(null);
  const schemaEditName = signal<string>("");
  const schemaEditJson = signal<string>("");
  const userExpandedIds = signal<string[] | null>(null);

  // M7 Collection Runner controls
  const runnerFolder = signal<string>("");
  const runnerConcurrency = signal<number>(1);
  const runnerIncludeCases = signal<boolean>(false);
  const runnerDatasetText = signal<string>("");
  const showDatasetInput = signal<boolean>(false);

  // M8 History search filter
  const historyFilter = signal<string>("");
  const filteredHistory = computed(() => {
    const q = historyFilter().trim().toLowerCase();
    const list = historyEntries();
    if (!q) return list;
    return list.filter(
      (h) =>
        (h.targetUrl ?? "").toLowerCase().includes(q) ||
        (h.methodOrRpc ?? "").toLowerCase().includes(q) ||
        (h.protocol ?? "").toLowerCase().includes(q) ||
        String(h.statusCode ?? "").includes(q),
    );
  });

  // Build hierarchical `<Tree>` items: Folder -> Endpoint -> Saved Cases
  const treeModel = computed(() => {
    const p = project();
    const filter = sidebarFilter().trim().toLowerCase();
    const endpoints = p?.endpoints ?? [];
    const folders = p?.folders ?? [];

    const metaMap = new Map<
      string,
      {
        type: "folder" | "endpoint" | "case";
        folderPath?: string;
        endpoint?: EndpointDoc;
        caseId?: string;
        badge?: { label: string; color: string };
      }
    >();

    const folderBuckets = new Map<string, EndpointDoc[]>();
    for (const ep of endpoints) {
      const hay = `${ep.name ?? ""} ${ep.path ?? ""} ${ep.kind ?? ""} ${ep.method ?? ""}`.toLowerCase();
      if (filter && !hay.includes(filter)) continue;
      const fp = ep.folderPath || (ep.kind === "mcp" ? "mcp" : "collections");
      const list = folderBuckets.get(fp) ?? [];
      list.push(ep);
      folderBuckets.set(fp, list);
    }

    const items: TreeItem[] = [];
    const seenFolders = new Set<string>();

    const buildFolderNode = (fp: string, title: string, eps: EndpointDoc[]): TreeItem => {
      const fid = `folder:${fp}`;
      metaMap.set(fid, { type: "folder", folderPath: fp });
      return {
        id: fid,
        label: title,
        expandable: true,
        children: eps.map((ep) => {
          const eid = `ep:${ep.relPath}`;
          metaMap.set(eid, {
            type: "endpoint",
            endpoint: ep,
            badge: protocolBadgeStyle(ep.kind, ep.method),
          });
          const cases = ep.cases ?? [];
          const children: TreeItem[] = cases.map((c) => {
            const cid = `case:${ep.relPath}::${c.id}`;
            metaMap.set(cid, {
              type: "case",
              endpoint: ep,
              caseId: c.id ?? "",
            });
            return {
              id: cid,
              label: c.name ?? c.id ?? "Case",
            };
          });
          return {
            id: eid,
            label: ep.name ?? ep.relPath ?? "Endpoint",
            children: children.length > 0 ? children : undefined,
          };
        }),
      };
    };

    for (const f of folders) {
      const fp = f.relPath ?? "";
      const eps = folderBuckets.get(fp) ?? [];
      if (eps.length === 0 && filter) continue;
      seenFolders.add(fp);
      items.push(buildFolderNode(fp, f.name || fp, eps));
    }

    for (const [fp, eps] of folderBuckets.entries()) {
      if (seenFolders.has(fp)) continue;
      const label = fp === "mcp" ? "MCP Servers" : fp;
      items.push(buildFolderNode(fp, label, eps));
    }

    return { items, metaMap };
  });

  const defaultExpandedIds = computed<string[]>(() => {
    const ids: string[] = [];
    for (const item of treeModel().items) {
      ids.push(item.id);
    }
    return ids;
  });

  const handleTreeSelect = (id: string) => {
    const meta = treeModel().metaMap.get(id);
    if (!meta) return;
    if (meta.type === "endpoint" && meta.endpoint) {
      openEndpointTab(meta.endpoint);
    } else if (meta.type === "case" && meta.endpoint) {
      openEndpointTab(meta.endpoint, meta.caseId ?? "");
    }
  };

  const navItems: { id: SidebarSection; icon: string; label: string }[] = [
    { id: "collections", icon: "📁", label: "接口" },
    { id: "schemas", icon: "🧱", label: "模型" },
    { id: "runner", icon: "🧪", label: "测试" },
    { id: "history", icon: "🕒", label: "历史" },
  ];

  return (
    <View class="flex-1 flex-row bg-sidebar border-r border-border">
      {/* Narrow Activity Bar */}
      <View class="w-12 bg-background/60 border-r border-border py-2 items-center gap-1.5">
        <Each of={navItems} key={(item) => item.id}>
          {(item) => (
            <Button
              testID={`nav-${item().id}`}
              onPress={() => sidebarSection.set(item().id)}
              class={
                sidebarSection() === item().id
                  ? "w-10 py-1.5 rounded-md bg-primary/15 border border-primary/40 items-center justify-center gap-0.5"
                  : "w-10 py-1.5 rounded-md hover:bg-accent items-center justify-center gap-0.5"
              }
            >
              <Text class="text-sm">{item().icon}</Text>
              <Text
                class={
                  sidebarSection() === item().id
                    ? "text-[9px] font-semibold text-primary"
                    : "text-[9px] text-muted-foreground"
                }
              >
                {item().label}
              </Text>
            </Button>
          )}
        </Each>
      </View>

      {/* Main Sidebar Panel */}
      <View class="flex-1 flex-col overflow-hidden">
        {/* Collections Section */}
        <If when={sidebarSection() === "collections"}>
          <View class="flex-1 flex-col min-h-0 overflow-hidden">
            <View class="p-2 border-b border-border gap-1.5">
              <View class="flex-row items-center justify-between">
                <Text class="text-xs font-semibold text-foreground">接口集合 (YAML)</Text>
                <View class="flex-row gap-1">
                  <Button
                    testID="new-scratchpad-btn"
                    onPress={() => scratchpadModalOpen.set(true)}
                    class="px-1.5 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
                  >
                    <Text class="text-[10px] text-secondary-foreground">⚡ 速调</Text>
                  </Button>
                  <Button
                    testID="new-endpoint-btn"
                    onPress={() => newEndpointModalOpen.set(true)}
                    class="px-1.5 py-0.5 rounded bg-primary"
                  >
                    <Text class="text-[10px] font-semibold text-primary-foreground">+ 新建</Text>
                  </Button>
                </View>
              </View>
              <Input
                value={sidebarFilter()}
                placeholder="筛选接口 / 协议 / 路径..."
                onChange={(e) => sidebarFilter.set(e.value)}
                class="h-7 px-2 text-xs bg-background text-foreground border border-border rounded"
              />
            </View>

            <If
              when={Boolean(project())}
              else={
                <View class="flex-1 p-3 items-center justify-center gap-2.5">
                  <Text class="text-xs font-semibold text-foreground">当前未打开项目</Text>
                  <Text class="text-[11px] text-muted-foreground">
                    打开本地 YAML 项目目录，或直接使用多协议速调
                  </Text>
                  <View class="gap-1.5 w-full">
                    <Button
                      onPress={() => {
                        archiveModalTabId.set(null);
                        projectHubOpen.set(true);
                      }}
                      class="h-7 px-2.5 rounded bg-primary items-center justify-center"
                    >
                      <Text class="text-xs font-semibold text-primary-foreground">
                        打开 / 新建项目
                      </Text>
                    </Button>
                    <Button
                      onPress={() => scratchpadModalOpen.set(true)}
                      class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                    >
                      <Text class="text-xs text-secondary-foreground">⚡ 新建多协议速调</Text>
                    </Button>
                  </View>
                </View>
              }
            >
              <Tree
              class="flex-1"
              listClass="p-1.5 gap-0.5"
              items={treeModel().items}
              expanded={userExpandedIds() ?? defaultExpandedIds()}
              onExpandedChange={(e) => userExpandedIds.set(e.expanded)}
              selected={
                activeTab()?.relPath ? `ep:${activeTab()?.relPath}` : null
              }
              onSelectedChange={(e) => handleTreeSelect(e.selected)}
              onAction={(e) => handleTreeSelect(e.id)}
              itemClass="rounded px-1.5 py-1 hover:bg-accent selected:bg-primary/15"
              renderItem={(entry: TreeEntry) => {
                const meta = treeModel().metaMap.get(entry.id);
                return (
                  <View
                    testID={`tree-item-${entry.id}`}
                    style={{ paddingLeft: entry.depth * 12 }}
                    class="flex-row items-center gap-1.5 w-full min-w-0"
                    onContextMenu={(ev) => {
                      if (!meta) return;
                      if (meta.type === "folder" && meta.folderPath) {
                        const fp = meta.folderPath;
                        Menu.popup(
                          [
                            {
                              label: "在此目录新建接口...",
                              onSelect: () => {
                                newEndpointDefaultFolder.set(fp);
                                newEndpointModalOpen.set(true);
                              },
                            },
                            {
                              label: "▶ 运行此目录集合测试",
                              onSelect: () => {
                                sidebarSection.set("runner");
                                runnerFolder.set(fp);
                                void runCollectionAdvancedSuite({
                                  folderFilter: fp,
                                  concurrency: runnerConcurrency(),
                                  datasetText: runnerDatasetText(),
                                  runSavedCases: runnerIncludeCases(),
                                });
                              },
                            },
                          ],
                          ev.pagePosition,
                        );
                      } else if (meta.type === "endpoint" && meta.endpoint) {
                        const ep = meta.endpoint;
                        Menu.popup(
                          [
                            {
                              label: "打开接口工作台",
                              onSelect: () => openEndpointTab(ep),
                            },
                            {
                              label: "复制 cURL / grpcurl 命令",
                              onSelect: async () => {
                                const code = InteropApi.generateCode(
                                  project()?.rootPath ?? "",
                                  activeEnvId(),
                                  ep,
                                  ep.kind === "grpc" ? "grpcurl" : "curl",
                                );
                                await Clipboard.writeText(code);
                                notify(`已复制 ${ep.name} 的调用命令`, "success");
                              },
                            },
                            { type: "separator" },
                            {
                              label: "删除此 YAML 接口文件",
                              onSelect: () => {
                                if (ep.relPath) void deleteEndpointFromProject(ep.relPath);
                              },
                            },
                          ],
                          ev.pagePosition,
                        );
                      } else if (meta.type === "case" && meta.endpoint) {
                        const ep = meta.endpoint;
                        const cid = meta.caseId ?? "";
                        Menu.popup(
                          [
                            {
                              label: "打开此调试用例",
                              onSelect: () => openEndpointTab(ep, cid),
                            },
                          ],
                          ev.pagePosition,
                        );
                      }
                    }}
                  >
                    <If
                      when={entry.folder}
                      else={
                        <If when={meta?.type === "endpoint"}>
                          <View class="w-2.5 shrink-0" />
                        </If>
                      }
                    >
                      <Text class="w-2.5 text-[10px] text-muted-foreground shrink-0">
                        {(userExpandedIds() ?? defaultExpandedIds()).includes(entry.id) ? "▾" : "▸"}
                      </Text>
                    </If>
                    <If when={meta?.type === "endpoint" && Boolean(meta.badge)}>
                      <View
                        style={{
                          backgroundColor: `${meta?.badge?.color ?? "#3b82f6"}22`,
                          borderColor: `${meta?.badge?.color ?? "#3b82f6"}66`,
                          borderWidth: 1,
                        }}
                        class="px-1 py-0.5 rounded min-w-9 items-center shrink-0"
                      >
                        <Text
                          style={{ color: meta?.badge?.color ?? "#3b82f6" }}
                          class="text-[9px] font-bold font-mono"
                        >
                          {meta?.badge?.label}
                        </Text>
                      </View>
                    </If>
                    <If when={meta?.type === "case"}>
                      <Text class="text-[10px] text-muted-foreground shrink-0">↳</Text>
                    </If>
                    <Text
                      class={
                        meta?.type === "folder"
                          ? "text-xs font-semibold text-foreground flex-1 min-w-0 line-clamp-1"
                          : meta?.type === "case"
                            ? "text-[11px] text-muted-foreground flex-1 min-w-0 line-clamp-1"
                            : "text-xs text-foreground flex-1 min-w-0 line-clamp-1"
                      }
                    >
                      {entry.label}
                    </Text>
                  </View>
                );
              }}
            />
            </If>
          </View>
        </If>

        {/* Shared Schemas Section */}
        <If when={sidebarSection() === "schemas"}>
          <View class="flex-1 flex-col p-2 gap-2 min-h-0 overflow-hidden">
            <View class="flex-row items-center justify-between">
              <Text class="text-xs font-semibold text-foreground">公共数据模型 ($ref)</Text>
              <Button
                onPress={() => {
                  const newSchema: SchemaDoc = {
                    relPath: "",
                    name: `Model${(project()?.schemas?.length ?? 0) + 1}`,
                    description: "新建复用数据模型",
                    schemaJson: JSON.stringify(
                      {
                        type: "object",
                        required: ["id"],
                        properties: { id: { type: "string", description: "唯一标识" } },
                      },
                      null,
                      2,
                    ),
                  };
                  selectedSchema.set(newSchema);
                  schemaEditName.set(newSchema.name ?? "");
                  schemaEditJson.set(newSchema.schemaJson ?? "{}");
                }}
                class="px-2 py-0.5 rounded bg-primary"
              >
                <Text class="text-[10px] text-primary-foreground">+ 模型</Text>
              </Button>
            </View>
            <Scroll class="flex-1">
              <View class="gap-1.5">
                <Each of={project()?.schemas ?? []} key={(s) => s.relPath ?? s.name ?? ""}>
                  {(s) => (
                    <Button
                      onPress={() => {
                        selectedSchema.set(s());
                        schemaEditName.set(s().name ?? "");
                        schemaEditJson.set(s().schemaJson ?? "{}");
                      }}
                      class="p-2 rounded bg-card border border-border hover:bg-accent/50 hover:border-primary/50 items-start gap-0.5"
                    >
                      <Text class="text-xs font-semibold font-mono text-foreground">
                        {s().name}
                      </Text>
                      <Text class="text-[10px] text-muted-foreground line-clamp-2">
                        {s().description || s().relPath}
                      </Text>
                    </Button>
                  )}
                </Each>
              </View>
            </Scroll>
            <If when={selectedSchema()}>
              {(sel) => (
                <View class="p-2 rounded bg-card border border-border gap-1.5">
                  <View class="flex-row items-center justify-between gap-1.5">
                    <Input
                      value={schemaEditName()}
                      placeholder="模型名"
                      onChange={(e) => schemaEditName.set(e.value)}
                      class="flex-1 h-6 px-1.5 text-xs font-semibold font-mono bg-background text-foreground border border-input rounded"
                    />
                    <Button
                      onPress={() => {
                        void saveSchemaModel({
                          ...sel(),
                          name: schemaEditName().trim() || sel().name,
                          schemaJson: schemaEditJson(),
                        });
                      }}
                      class="px-2 py-0.5 rounded bg-primary shrink-0"
                    >
                      <Text class="text-[10px] text-primary-foreground">保存 YAML</Text>
                    </Button>
                  </View>
                  <View class="h-48">
                    <SmartCodeEditor
                      value={schemaEditJson}
                      language={() => "json"}
                      toolbarLabel="JSON Schema"
                      onChange={(val) => schemaEditJson.set(val)}
                    />
                  </View>
                </View>
              )}
            </If>
          </View>
        </If>

        {/* Collection Runner Section (M7) */}
        <If when={sidebarSection() === "runner"}>
          <View class="flex-1 flex-col p-2.5 gap-2 overflow-hidden">
            <Text class="text-xs font-semibold text-foreground">批量集合测试 (Collection Runner)</Text>
            <Input
              value={runnerFolder()}
              placeholder="目录过滤（留空=运行全部，如 collections/order）"
              onChange={(e) => runnerFolder.set(e.value)}
              class="h-7 px-2 text-[11px] font-mono bg-background text-foreground border border-border rounded"
            />
            <View class="flex-row items-center gap-1">
              {([1, 4, 8] as const).map((c) => (
                <Button
                  onPress={() => runnerConcurrency.set(c)}
                  class={
                    runnerConcurrency() === c
                      ? "flex-1 py-1 rounded bg-primary/15 border border-primary/50 items-center"
                      : "flex-1 py-1 rounded bg-secondary border border-border items-center"
                  }
                >
                  <Text class="text-[10px] font-medium text-foreground">
                    {c === 1 ? "1x 链路" : `${c}x 并发`}
                  </Text>
                </Button>
              ))}
            </View>
            <View class="flex-row items-center justify-between">
              <Checkbox
                checked={runnerIncludeCases()}
                onChange={(e) => runnerIncludeCases.set(e.checked)}
                class="flex-row items-center gap-1.5"
                indicatorClass="size-3.5 rounded border border-input bg-background checked:bg-primary items-center justify-center"
                indicator={<Text class="text-[9px] text-primary-foreground">✓</Text>}
              >
                <Text class="text-[11px] text-foreground">展开 Saved Cases</Text>
              </Checkbox>
              <Button
                onPress={() => showDatasetInput.update((v) => !v)}
                class="px-1.5 py-0.5 rounded bg-secondary border border-border"
              >
                <Text class="text-[10px] text-secondary-foreground">
                  {showDatasetInput() ? "收起数据集" : "CSV/JSON 数据"}
                </Text>
              </Button>
            </View>
            <If when={showDatasetInput()}>
              <Input
                multiline={true}
                value={runnerDatasetText()}
                placeholder={"sku_id,quantity\nSKU_1,2\nSKU_2,5"}
                onChange={(e) => runnerDatasetText.set(e.value)}
                class="h-20 p-1.5 text-[11px] font-mono bg-background text-foreground border border-border rounded"
              />
            </If>
            <Button
              disabled={runnerBusy()}
              onPress={() =>
                void runCollectionAdvancedSuite({
                  folderFilter: runnerFolder(),
                  concurrency: runnerConcurrency(),
                  datasetText: runnerDatasetText(),
                  runSavedCases: runnerIncludeCases(),
                })
              }
              class="h-8 rounded bg-primary items-center justify-center disabled:opacity-50"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {runnerBusy() ? "执行中..." : "▶ 运行集合测试"}
              </Text>
            </Button>

            <If when={runnerReport()}>
              {(rep) => (
                <Scroll class="flex-1">
                  <View class="gap-1.5">
                    <View class="p-2 rounded bg-card border border-border gap-1">
                      <View class="flex-row items-center justify-between">
                        <Text class="text-xs font-semibold text-foreground">
                          通过 {rep().passed ?? 0} / {rep().total ?? 0} ({rep().iterations ?? 1} 轮)
                        </Text>
                        <Text class="text-[11px] font-mono text-muted-foreground">
                          {rep().totalDurationMs ?? 0}ms
                        </Text>
                      </View>
                      <Text class="text-[10px] font-mono text-muted-foreground">
                        Avg {rep().avgMs ?? 0}ms · P50 {rep().p50Ms ?? 0}ms · P95 {rep().p95Ms ?? 0}ms · P99 {rep().p99Ms ?? 0}ms
                      </Text>
                    </View>
                    <Each of={rep().items ?? []} key="index">
                      {(item) => (
                        <View class="p-2 rounded bg-card border border-border gap-0.5">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-xs font-medium text-foreground flex-1 line-clamp-1">
                              {item().passed ? "✅ " : "❌ "}
                              {item().name}
                              {item().caseName && item().caseName !== "Default"
                                ? ` [${item().caseName}]`
                                : ""}
                            </Text>
                            <Text class="text-[10px] font-mono text-muted-foreground">
                              #{item().iteration ?? 1} · {item().statusCode} · {item().durationMs}ms
                            </Text>
                          </View>
                          <If when={Boolean(item().error)}>
                            <Text class="text-[10px] text-destructive line-clamp-2">
                              {item().error}
                            </Text>
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </Scroll>
              )}
            </If>
          </View>
        </If>

        {/* History Section (M8) */}
        <If when={sidebarSection() === "history"}>
          <View class="flex-1 flex-col p-2 gap-2 overflow-hidden">
            <View class="flex-row items-center justify-between">
              <Text class="text-xs font-semibold text-foreground">本地执行历史 (SQLite)</Text>
              <Button
                onPress={clearProjectHistory}
                class="px-2 py-0.5 rounded bg-secondary border border-border"
              >
                <Text class="text-[10px] text-muted-foreground">清空</Text>
              </Button>
            </View>
            <Input
              value={historyFilter()}
              placeholder="按 URL / 方法 / 状态码检索历史..."
              onChange={(e) => historyFilter.set(e.value)}
              class="h-7 px-2 text-xs bg-background text-foreground border border-border rounded"
            />
            <Scroll class="flex-1">
              <If
                when={filteredHistory().length > 0}
                else={
                  <View class="py-8 items-center">
                    <Text class="text-xs text-muted-foreground">尚无匹配执行记录</Text>
                  </View>
                }
              >
                <View class="gap-1.5">
                  <Each of={filteredHistory()} key={(h) => h.id ?? ""}>
                    {(h) => (
                      <View class="p-2 rounded bg-card border border-border hover:border-primary/50 gap-1">
                        <View class="w-full flex-row items-center justify-between gap-1">
                          <Text class="text-[10px] font-bold font-mono text-primary">
                            {h().methodOrRpc} · {h().statusCode}
                          </Text>
                          <Text class="text-[10px] font-mono text-muted-foreground">
                            {h().envName ? `${h().envName} · ` : ""}
                            {h().durationMs}ms
                          </Text>
                        </View>
                        <Text class="text-[11px] font-mono text-foreground line-clamp-1">
                          {h().targetUrl}
                        </Text>
                        <View class="flex-row items-center justify-end gap-1.5 pt-0.5">
                          <Button
                            onPress={() => openResponseDiffWithHistory(h())}
                            class="px-1.5 py-0.5 rounded bg-secondary border border-border"
                          >
                            <Text class="text-[10px] text-secondary-foreground">🔀 Diff 对比</Text>
                          </Button>
                          <Button
                            onPress={() => {
                              const match = (project()?.endpoints ?? []).find(
                                (e) => e.relPath === h().assetRelPath,
                              );
                              if (match) {
                                openEndpointTab(match);
                              } else {
                                createScratchpadTab(h().protocol ?? "http", {
                                  kind: h().protocol ?? "http",
                                  name: `${h().methodOrRpc} History`,
                                  method: h().methodOrRpc ?? "GET",
                                  path: h().targetUrl ?? "",
                                });
                              }
                            }}
                            class="px-1.5 py-0.5 rounded bg-primary/15 border border-primary/40"
                          >
                            <Text class="text-[10px] font-medium text-primary">还原回放</Text>
                          </Button>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </Scroll>
          </View>
        </If>
      </View>
    </View>
  );
}
