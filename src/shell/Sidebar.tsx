//! Left Activity Bar + Multi-Protocol Asset Explorer (`<Tree>`),
//! Shared Schemas (`schemas/*.schema.yaml`), Collection Runner (M7), and SQLite History (M8).

import { computed, Scroll, signal, Text, View } from "nsh";
import { Button, Input, Tree, type TreeEntry, type TreeItem } from "nsh/base";
import type { EndpointDoc, ProtocolKind, SchemaDoc } from "wiredeck-native";
import {
  activeTab,
  clearProjectHistory,
  createScratchpadTab,
  historyEntries,
  newEndpointModalOpen,
  openEndpointTab,
  project,
  runCollectionSuite,
  runnerBusy,
  runnerReport,
  saveSchemaModel,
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
  const m = (method ?? "GET").toUpperCase();
  if (m === "POST") return { label: "POST", color: "#f59e0b" };
  if (m === "PUT" || m === "PATCH") return { label: m, color: "#3b82f6" };
  if (m === "DELETE") return { label: "DEL", color: "#ef4444" };
  return { label: m, color: "#22c55e" };
}

export function AppSidebar() {
  const selectedSchema = signal<SchemaDoc | null>(null);
  const schemaEditJson = signal<string>("");
  const userExpandedIds = signal<string[] | null>(null);

  // Build hierarchical `<Tree>` items: Folder -> Endpoint -> Saved Cases
  const treeModel = computed(() => {
    const p = project();
    const filter = sidebarFilter().trim().toLowerCase();
    const endpoints = p?.endpoints ?? [];
    const folders = p?.folders ?? [];

    const metaMap = new Map<
      string,
      { type: "folder" | "endpoint" | "case"; endpoint?: EndpointDoc; caseId?: string; badge?: { label: string; color: string } }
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
      metaMap.set(fid, { type: "folder" });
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
          <View class="flex-1 flex-col">
            <View class="p-2 border-b border-border gap-1.5">
              <View class="flex-row items-center justify-between">
                <Text class="text-xs font-semibold text-foreground">接口集合 (YAML)</Text>
                <View class="flex-row gap-1">
                  <Button
                    testID="new-scratchpad-btn"
                    onPress={() => createScratchpadTab("http")}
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
                    style={{ paddingLeft: entry.depth * 12 }}
                    class="flex-row items-center gap-1.5"
                  >
                    <If when={entry.folder}>
                      <Text class="text-[10px] text-muted-foreground">▸</Text>
                    </If>
                    <If when={meta?.type === "endpoint" && Boolean(meta.badge)}>
                      <View
                        style={{
                          backgroundColor: `${meta?.badge?.color ?? "#3b82f6"}22`,
                          borderColor: `${meta?.badge?.color ?? "#3b82f6"}66`,
                          borderWidth: 1,
                        }}
                        class="px-1 py-0.5 rounded min-w-9 items-center"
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
                      <Text class="text-[10px] text-muted-foreground">↳</Text>
                    </If>
                    <Text
                      class={
                        meta?.type === "folder"
                          ? "text-xs font-semibold text-foreground flex-1 line-clamp-1"
                          : meta?.type === "case"
                            ? "text-[11px] text-muted-foreground flex-1 line-clamp-1"
                            : "text-xs text-foreground flex-1 line-clamp-1"
                      }
                    >
                      {entry.label}
                    </Text>
                  </View>
                );
              }}
            />
          </View>
        </If>

        {/* Shared Schemas Section */}
        <If when={sidebarSection() === "schemas"}>
          <View class="flex-1 flex-col p-2 gap-2">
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
                        schemaEditJson.set(s().schemaJson ?? "{}");
                      }}
                      class="p-2 rounded bg-card border border-border hover:border-primary/50 items-start gap-0.5"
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
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs font-semibold text-foreground">{sel().name}</Text>
                    <Button
                      onPress={() => {
                        void saveSchemaModel({
                          ...sel(),
                          schemaJson: schemaEditJson(),
                        });
                      }}
                      class="px-2 py-0.5 rounded bg-primary"
                    >
                      <Text class="text-[10px] text-primary-foreground">保存 YAML</Text>
                    </Button>
                  </View>
                  <Input
                    multiline={true}
                    value={schemaEditJson()}
                    onChange={(e) => schemaEditJson.set(e.value)}
                    class="h-36 p-1.5 text-[11px] font-mono bg-background text-foreground border border-border rounded"
                  />
                </View>
              )}
            </If>
          </View>
        </If>

        {/* Collection Runner Section (M7) */}
        <If when={sidebarSection() === "runner"}>
          <View class="flex-1 flex-col p-2.5 gap-2">
            <Text class="text-xs font-semibold text-foreground">批量集合测试 (Collection Runner)</Text>
            <Text class="text-[11px] text-muted-foreground">
              按当前环境依次执行项目内 HTTP & gRPC 接口并汇总声明式断言通过率。
            </Text>
            <Button
              disabled={runnerBusy()}
              onPress={() => void runCollectionSuite("")}
              class="h-8 rounded bg-primary items-center justify-center disabled:opacity-50"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {runnerBusy() ? "执行中..." : "▶ 运行全部接口用例"}
              </Text>
            </Button>

            <If when={runnerReport()}>
              {(rep) => (
                <Scroll class="flex-1">
                  <View class="gap-1.5">
                    <View class="p-2 rounded bg-card border border-border flex-row items-center justify-between">
                      <Text class="text-xs font-semibold text-foreground">
                        通过 {rep().passed ?? 0} / {rep().total ?? 0}
                      </Text>
                      <Text class="text-[11px] font-mono text-muted-foreground">
                        {rep().totalDurationMs ?? 0}ms
                      </Text>
                    </View>
                    <Each of={rep().items ?? []} key="index">
                      {(item) => (
                        <View class="p-2 rounded bg-card border border-border gap-0.5">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-xs font-medium text-foreground line-clamp-1">
                              {item().passed ? "✅ " : "❌ "}
                              {item().name}
                            </Text>
                            <Text class="text-[10px] font-mono text-muted-foreground">
                              {item().statusCode} · {item().durationMs}ms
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
          <View class="flex-1 flex-col p-2 gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-xs font-semibold text-foreground">本地执行历史 (SQLite)</Text>
              <Button
                onPress={clearProjectHistory}
                class="px-2 py-0.5 rounded bg-secondary border border-border"
              >
                <Text class="text-[10px] text-muted-foreground">清空</Text>
              </Button>
            </View>
            <Scroll class="flex-1">
              <If
                when={historyEntries().length > 0}
                else={
                  <View class="py-8 items-center">
                    <Text class="text-xs text-muted-foreground">尚无执行记录</Text>
                  </View>
                }
              >
                <View class="gap-1.5">
                  <Each of={historyEntries()} key={(h) => h.id ?? ""}>
                    {(h) => (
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
                        class="p-2 rounded bg-card border border-border hover:border-primary/50 items-start gap-0.5"
                      >
                        <View class="w-full flex-row items-center justify-between">
                          <Text class="text-[10px] font-bold font-mono text-primary">
                            {h().methodOrRpc} · {h().statusCode}
                          </Text>
                          <Text class="text-[10px] font-mono text-muted-foreground">
                            {h().durationMs}ms
                          </Text>
                        </View>
                        <Text class="text-[11px] font-mono text-foreground line-clamp-1">
                          {h().targetUrl}
                        </Text>
                      </Button>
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
