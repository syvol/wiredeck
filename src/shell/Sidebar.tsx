//! Left Activity Bar + Multi-Protocol Asset Explorer (`<Tree>`),
//! Shared Schemas (`schemas/*.schema.yaml`), Collection Runner (M7), and SQLite History (M8).

import { Clipboard, colorScheme, computed, linkedSignal, List, Scroll, signal, Text, token, View } from "nsh";
import { Button, Checkbox, Input, Popover, Tooltip, Tree, type TreeEntry, type TreeItem } from "nsh/base";
import { Menu } from "nsh/desktop";
import { InteropApi, type EndpointDoc, type ProtocolKind } from "wiredeck-native";
import { summarizeSchemaDoc } from "../editors/VisualSchemaTree";
import { tr } from "../i18n";
import { buildFolderTree, type FolderNode } from "../state/folders";
import { formatKeystroke, resolveShortcut } from "../state/shortcuts";
import { TitleIcon, type TitleIconName } from "./TitleIcon";
import {
  activeEnvId,
  activeTab,
  activeWorkbenchTab,
  archiveModalTabId,
  clearProjectHistory,
  collectionTreeSource,
  createScratchpadTab,
  deleteEndpointFromProject,
  requestFolderDeletion,
  globalSettings,
  historyEntries,
  isFolderSettingsTab,
  newEndpointDefaultFolder,
  newEndpointModalOpen,
  notify,
  openEndpointTab,
  openExportModal,
  openFolderSettingsTab,
  openImportModal,
  openNewFolderModal,
  openProjects,
  openProjectSettingsTab,
  openResponseDiffWithHistory,
  project,
  projectHubOpen,
  replayHistoryEntry,
  runCollectionAdvancedSuite,
  runnerBusy,
  runnerReport,
  openSchemaTab,
  scratchpadModalOpen,
  sidebarFilter,
  sidebarSection,
  sidebarState,
  workspaceKey,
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

export function ProtocolBadge(props: { label: string; color: string }) {
  return (
    <View class="h-[18px] min-w-9 px-1 rounded items-center justify-center shrink-0">
      <View class="absolute inset-0 rounded opacity-[0.12]" style={{ backgroundColor: props.color }} />
      <Text
        class="text-[10px] font-bold font-mono"
        style={{ color: props.color, filter: colorScheme() === "dark" ? "brightness(1.25)" : "brightness(0.7)" }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function CollectionAction(props: {
  id: string;
  icon: TitleIconName;
  label: string;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.id}
      accessibilityLabel={props.label}
      tooltip={
        <Tooltip placement="bottom" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
          <Text class="text-xs text-popover-foreground">{props.label}</Text>
        </Tooltip>
      }
      onPress={props.onPress}
      class="w-5 h-[26px] rounded-md hover:bg-accent focus-visible:bg-accent items-center justify-center shrink-0"
    >
      <TitleIcon name={props.icon} size={16} />
    </Button>
  );
}

export function AppSidebar() {
  const headerWidth = signal(0);
  const activeSchemaPath = computed(() => {
    const tab = activeWorkbenchTab();
    return tab && "schema" in tab ? tab.schema.relPath : undefined;
  });
  const {
    schemaFilter,
    runnerFolder,
    runnerConcurrency,
    runnerIncludeCases,
    runnerDatasetText,
    showDatasetInput,
    historyFilter,
  } = sidebarState;
  const filteredSchemas = computed(() => {
    const q = schemaFilter().trim().toLowerCase();
    const list = project()?.schemas ?? [];
    const matched = q
      ? list.filter(
          (s) =>
            (s.name ?? "").toLowerCase().includes(q) ||
            (s.description ?? "").toLowerCase().includes(q),
        )
      : list;
    return matched.map((doc) => ({
      doc,
      meta: summarizeSchemaDoc(doc.schemaJson),
    }));
  });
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

  const createMenuOpen = linkedSignal<boolean>(() => {
    workspaceKey();
    return false;
  });

  const navItems: { id: SidebarSection; icon: TitleIconName; zh: string; en: string }[] = [
    { id: "collections", icon: "folder", zh: "接口", en: "APIs" },
    { id: "schemas", icon: "layers", zh: "模型", en: "Models" },
    { id: "runner", icon: "play", zh: "测试", en: "Runner" },
    { id: "history", icon: "clock", zh: "历史", en: "History" },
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
                  ? "w-10 h-11 rounded-md bg-accent border border-primary/25 items-center justify-center gap-1"
                  : "w-10 h-11 rounded-md hover:bg-accent items-center justify-center gap-1"
              }
            >
              <TitleIcon
                name={item().icon}
                size={17}
                color={sidebarSection() === item().id ? token("primary") : undefined}
              />
              <Text
                class={
                  sidebarSection() === item().id
                    ? "text-[10px] font-semibold text-primary"
                    : "text-[10px] text-muted-foreground"
                }
              >
                {tr(item().zh, item().en)}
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
            <View
              testID="sidebar-collections-header"
              onLayout={(e) => headerWidth.set(e.bounds.size.width)}
              class="p-2 border-b border-border/70 gap-2"
            >
              <View class="flex-row items-center justify-between gap-1 min-w-0">
                <Text testID="collections-heading" class="text-[13px] font-semibold text-foreground flex-1 min-w-0 line-clamp-1">
                  {tr("接口集合", "Collections")}
                </Text>
                {/* The settings icon's 4px inset plus this gap leave 9px before the filled button. */}
                <View class="flex-row items-center gap-[5px] shrink-0">
                  <If when={Boolean(project())}>
                    <CollectionAction
                      id="sidebar-project-settings-btn"
                      icon="sliders"
                      label={tr("项目设置", "Project Settings")}
                      onPress={() => openProjectSettingsTab()}
                    />
                  </If>
                  <Popover
                    open={createMenuOpen()}
                    onOpenChange={(e) => createMenuOpen.set(e.open)}
                    placement="bottom"
                    align="end"
                    offset={6}
                    popupClass="w-44 bg-popover border border-border rounded-lg shadow-xl p-1 gap-0.5"
                    trigger={
                      <View
                        testID="sidebar-create-menu-btn"
                        accessibilityLabel={project() ? tr("新建、导入或导出", "Create, Import or Export") : tr("新建或导入 cURL", "Create or Import cURL")}
                        class="h-[26px] px-1.5 rounded-md bg-primary hover:bg-primary/90 flex-row items-center justify-center gap-0.5 shrink-0"
                      >
                        <TitleIcon name="plus" size={14} color={token("primary-foreground")} />
                        <If when={headerWidth() >= 190}>
                          <TitleIcon name="chevron" size={11} color={token("primary-foreground")} />
                        </If>
                      </View>
                    }
                  >
                    <Button
                      testID="new-endpoint-btn"
                      onPress={() => {
                        createMenuOpen.set(false);
                        if (project()) newEndpointModalOpen.set(true);
                        else projectHubOpen.set(true);
                      }}
                      class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2"
                    >
                      <TitleIcon name="plus" size={14} color={token("primary")} />
                      <Text class="text-xs font-medium text-popover-foreground flex-1">
                        {tr("新建接口", "New Endpoint")}
                      </Text>
                    </Button>
                    <If when={Boolean(project())}>
                      <Button
                        testID="new-folder-btn"
                        onPress={() => {
                          createMenuOpen.set(false);
                          openNewFolderModal("collections");
                        }}
                        class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2"
                      >
                        <TitleIcon name="folderPlus" size={14} />
                        <Text class="text-xs font-medium text-popover-foreground flex-1">
                          {tr("新建目录", "New Folder")}
                        </Text>
                      </Button>
                    </If>
                    <View class="h-px bg-border/70 my-0.5 mx-1" />
                    <Button
                      testID="sidebar-import-btn"
                      onPress={() => {
                        createMenuOpen.set(false);
                        openImportModal("collections", "curl");
                      }}
                      class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2"
                    >
                      <TitleIcon name="import" size={14} />
                      <Text class="text-xs font-medium text-popover-foreground flex-1">
                        {project() ? tr("导入接口…", "Import APIs…") : tr("导入 cURL…", "Import cURL…")}
                      </Text>
                    </Button>
                    <If when={Boolean(project())}>
                      <Button
                        testID="sidebar-export-btn"
                        onPress={() => {
                          createMenuOpen.set(false);
                          openExportModal();
                        }}
                        class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2"
                      >
                        <TitleIcon name="export" size={14} />
                        <Text class="text-xs font-medium text-popover-foreground flex-1">
                          {tr("导出文档…", "Export Docs…")}
                        </Text>
                      </Button>
                    </If>
                    <View class="h-px bg-border/70 my-0.5 mx-1" />
                    <Button
                      testID="new-scratchpad-btn"
                      onPress={() => {
                        createMenuOpen.set(false);
                        scratchpadModalOpen.set(true);
                      }}
                      class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2"
                    >
                      <TitleIcon name="quick" size={14} />
                      <Text class="text-xs font-medium text-popover-foreground flex-1">
                        {tr("新建速调", "New Scratchpad")}
                      </Text>
                      <Text class="text-[10px] font-mono text-muted-foreground shrink-0">
                        {formatKeystroke(
                          resolveShortcut(globalSettings().shortcuts, "newScratchpad"),
                        )}
                      </Text>
                    </Button>
                  </Popover>
                </View>
              </View>

              {/* Row 2: Dedicated Full-Width Search Input */}
              <View class="h-[30px] px-2 rounded-md bg-card border border-border/80 focus-within:border-primary/60 flex-row items-center gap-1.5 min-w-0">
                <TitleIcon name="search" size={14} />
                <Input
                  testID="sidebar-filter-input"
                  value={sidebarFilter()}
                  placeholder={tr("筛选接口 / 协议 / 路径...", "Filter endpoints / protocols / paths...")}
                  onChange={(e) => sidebarFilter.set(e.value)}
                  class="flex-1 min-w-0 h-full text-xs bg-transparent text-foreground"
                />
                <If when={Boolean(sidebarFilter())}>
                  <Button
                    testID="sidebar-filter-clear-btn"
                    accessibilityLabel={tr("清空筛选", "Clear filter")}
                    onPress={() => sidebarFilter.set("")}
                    class="size-4 rounded hover:bg-accent items-center justify-center shrink-0"
                  >
                    <TitleIcon name="close" size={10} />
                  </Button>
                </If>
              </View>
            </View>

            <If
              when={Boolean(project())}
              else={
                <View class="flex-1 p-3 items-center justify-center gap-2.5">
                  <Text class="text-xs font-semibold text-foreground">
                    {tr("当前未打开项目", "No open project")}
                  </Text>
                  <Text class="text-[11px] text-muted-foreground">
                    {tr(
                      "打开本地 YAML 项目目录，或直接使用多协议速调",
                      "Open a local YAML project folder, or start a multi-protocol Scratchpad",
                    )}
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
                        {tr("打开 / 新建项目", "Open / Create Project")}
                      </Text>
                    </Button>
                    <Button
                      onPress={() => scratchpadModalOpen.set(true)}
                      class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                    >
                      <Text class="text-xs text-secondary-foreground">
                        {tr("⚡ 新建多协议速调", "⚡ New Scratchpad")}
                      </Text>
                    </Button>
                  </View>
                </View>
              }
            >
              <CollectionTrees />
            </If>
          </View>
        </If>

        {/* Shared Schemas Section — Compact Searchable Virtualized List */}
        <If when={sidebarSection() === "schemas"}>
          <View class="flex-1 flex-col min-h-0 overflow-hidden">
            <View class="p-2 border-b border-border gap-1.5">
              <View class="flex-row items-center justify-between gap-1.5 min-w-0">
                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <Text class="text-xs font-semibold text-foreground line-clamp-1">
                    {tr("数据模型", "Data Models")}
                  </Text>
                  <View class="px-1.5 py-0.5 rounded bg-muted">
                    <Text class="text-[10px] font-mono text-muted-foreground">
                      {schemaFilter().trim()
                        ? `${filteredSchemas().length}/${(project()?.schemas ?? []).length}`
                        : `${(project()?.schemas ?? []).length}`}
                    </Text>
                  </View>
                </View>
                <Button
                  testID="new-schema-btn"
                  accessibilityLabel={tr("新建数据模型", "New Data Model")}
                  tooltip={
                    <Tooltip placement="bottom" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
                      <Text class="text-xs text-popover-foreground">
                        {tr("新建数据模型", "New Data Model")}
                      </Text>
                    </Tooltip>
                  }
                  onPress={() => openSchemaTab()}
                  class="size-[26px] rounded-md bg-primary hover:bg-primary/90 items-center justify-center shrink-0"
                >
                  <TitleIcon name="plus" size={14} color={token("primary-foreground")} />
                </Button>
              </View>

              <View class="h-7 px-2 rounded-md bg-background border border-input flex-row items-center gap-1.5">
                <TitleIcon name="search" size={12} />
                <Input
                  testID="schema-filter-input"
                  value={schemaFilter()}
                  placeholder={tr("搜索模型名称 / 描述...", "Search model name / description...")}
                  onChange={(e) => schemaFilter.set(e.value)}
                  class="flex-1 h-7 text-xs bg-transparent text-foreground"
                />
                <If when={Boolean(schemaFilter())}>
                  <Button
                    testID="schema-filter-clear-btn"
                    onPress={() => schemaFilter.set("")}
                    class="size-4 rounded hover:bg-accent items-center justify-center shrink-0"
                  >
                    <Text class="text-[10px] text-muted-foreground">×</Text>
                  </Button>
                </If>
              </View>
            </View>

            <List
              each={filteredSchemas()}
              keyExtractor={(item) => item.doc.relPath || item.doc.name || ""}
              contentClass="p-1.5 gap-0.5"
              class="flex-1 min-h-0"
              empty={
                <View class="p-6 items-center justify-center gap-1">
                  <Text class="text-xs text-muted-foreground">
                    {schemaFilter().trim()
                      ? tr("未找到匹配的数据模型", "No matching data models")
                      : tr("暂无公共数据模型", "No shared data models")}
                  </Text>
                </View>
              }
            >
              {(entry) => (
                <Button
                  testID={`schema-item-${entry().doc.relPath}`}
                  selected={activeSchemaPath() === entry().doc.relPath}
                  onPress={() => openSchemaTab(entry().doc)}
                  onContextMenu={(ev) => {
                    const doc = entry().doc;
                    Menu.popup(
                      [
                        {
                          label: tr("打开数据模型", "Open Data Model"),
                          onSelect: () => openSchemaTab(doc),
                        },
                        {
                          label: tr("复制 $ref 引用路径", "Copy $ref Path"),
                          onSelect: async () => {
                            await Clipboard.writeText(`#/components/schemas/${doc.name || doc.relPath}`);
                            notify(
                              tr(
                                `已复制 #/components/schemas/${doc.name || doc.relPath}`,
                                `Copied #/components/schemas/${doc.name || doc.relPath}`,
                              ),
                              "success",
                            );
                          },
                        },
                      ],
                      ev.pagePosition,
                    );
                  }}
                  class="px-2 py-1.5 rounded-md hover:bg-accent/70 selected:bg-primary/15 flex-row items-center gap-2"
                >
                  <View
                    style={{
                      backgroundColor: `${entry().meta.kindColor}1a`,
                      borderColor: `${entry().meta.kindColor}44`,
                      borderWidth: 1,
                    }}
                    class="w-9 py-0.5 rounded items-center justify-center shrink-0"
                  >
                    <Text
                      style={{ color: entry().meta.kindColor }}
                      class="text-[9px] font-bold font-mono"
                    >
                      {entry().meta.kindLabel}
                    </Text>
                  </View>
                  <View class="flex-1 min-w-0">
                    <Text
                      class={
                        activeSchemaPath() === entry().doc.relPath
                          ? "text-xs font-semibold text-primary line-clamp-1"
                          : "text-xs font-medium text-foreground line-clamp-1"
                      }
                      style={{ textOverflow: "ellipsis-middle" }}
                    >
                      {entry().doc.name}
                    </Text>
                    <If when={Boolean(entry().doc.description)}>
                      <Text class="text-[10px] text-muted-foreground line-clamp-1">
                        {entry().doc.description}
                      </Text>
                    </If>
                  </View>
                  <If when={entry().meta.fieldCount > 0}>
                    <Text class="text-[10px] font-mono text-muted-foreground shrink-0">
                      {entry().meta.fieldCount}
                    </Text>
                  </If>
                </Button>
              )}
            </List>
          </View>
        </If>

        {/* Collection Runner Section (M7) */}
        <If when={sidebarSection() === "runner"}>
          <View class="flex-1 flex-col p-2.5 gap-2 overflow-hidden">
            <Text class="text-xs font-semibold text-foreground">
              {tr("批量集合测试", "Collection Runner")}
            </Text>
            <Input
              value={runnerFolder()}
              placeholder={tr(
                "目录过滤（留空=运行全部，如 collections/order）",
                "Folder filter (empty = all, e.g. collections/order)",
              )}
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
                    {c === 1
                      ? tr("1x 链路", "1x Serial")
                      : tr(`${c}x 并发`, `${c}x Parallel`)}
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
                <Text class="text-[11px] text-foreground">
                  {tr("展开 Saved Cases", "Include Saved Cases")}
                </Text>
              </Checkbox>
              <Button
                onPress={() => showDatasetInput.update((v) => !v)}
                class="px-1.5 py-0.5 rounded bg-secondary border border-border"
              >
                <Text class="text-[10px] text-secondary-foreground">
                  {showDatasetInput()
                    ? tr("收起数据集", "Hide Dataset")
                    : tr("CSV/JSON 数据", "CSV/JSON Data")}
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
                {runnerBusy() ? tr("执行中...", "Running...") : tr("▶ 运行集合测试", "▶ Run Collection")}
              </Text>
            </Button>

            <If when={runnerReport()}>
              {(rep) => (
                <Scroll class="flex-1">
                  <View class="gap-1.5">
                    <View class="p-2 rounded bg-card border border-border gap-1">
                      <View class="flex-row items-center justify-between">
                        <Text class="text-xs font-semibold text-foreground">
                          {tr(
                            `通过 ${rep().passed ?? 0} / ${rep().total ?? 0} (${rep().iterations ?? 1} 轮)`,
                            `Passed ${rep().passed ?? 0} / ${rep().total ?? 0} (${rep().iterations ?? 1} iter)`,
                          )}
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
              <Text class="text-xs font-semibold text-foreground">
                {tr("本地执行历史", "Local History")}
              </Text>
              <Button
                onPress={clearProjectHistory}
                class="px-2 py-0.5 rounded bg-secondary border border-border"
              >
                <Text class="text-[10px] text-muted-foreground">{tr("清空", "Clear")}</Text>
              </Button>
            </View>
            <Input
              value={historyFilter()}
              placeholder={tr("按 URL / 方法 / 状态码检索历史...", "Filter by URL / method / status...")}
              onChange={(e) => historyFilter.set(e.value)}
              class="h-7 px-2 text-xs bg-background text-foreground border border-border rounded"
            />
            <Scroll class="flex-1">
              <If
                when={filteredHistory().length > 0}
                else={
                  <View class="py-8 items-center">
                    <Text class="text-xs text-muted-foreground">
                      {tr("尚无匹配执行记录", "No matching history entries")}
                    </Text>
                  </View>
                }
              >
                <View class="gap-1.5">
                  <Each of={filteredHistory()} key={(h) => h.id ?? ""}>
                    {(h, idx) => (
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
                            testID={`history-diff-btn-${idx()}`}
                            onPress={() => openResponseDiffWithHistory(h())}
                            class="px-1.5 py-0.5 rounded bg-secondary border border-border"
                          >
                            <Text class="text-[10px] text-secondary-foreground">
                              {tr("🔀 Diff 对比", "🔀 Diff")}
                            </Text>
                          </Button>
                          <Button
                            testID={`history-replay-btn-${idx()}`}
                            onPress={() => replayHistoryEntry(h())}
                            class="px-1.5 py-0.5 rounded bg-primary/15 border border-primary/40"
                          >
                            <Text class="text-[10px] font-medium text-primary">
                              {tr("还原回放", "Replay")}
                            </Text>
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

type TreeSource = ReturnType<typeof collectionTreeSource>;

// Bound the native row cache independently of how many projects are open.
const TREE_CACHE_SIZE = 3;

function CollectionTrees() {
  const recent = computed<TreeSource[]>((previous = []) => {
    const current = collectionTreeSource();
    const open = openProjects();
    const others = previous.filter((tree) =>
      tree.key !== current.key && open.some((p) => p.rootPath === tree.key)
    );
    return [current, ...others.slice(0, TREE_CACHE_SIZE - 1)];
  });
  // Updating recency should not reorder native views.
  const mounted = computed(() => recent().slice().sort((a, b) => a.key.localeCompare(b.key)));
  return (
    <View class="flex-1 min-h-0 overflow-hidden">
      <Each of={mounted()} key={(tree) => tree.key}>
        {(tree) => <CollectionTree source={tree()} />}
      </Each>
    </View>
  );
}

function CollectionTree(props: { source: TreeSource }) {
  const source = props.source;
  const active = () => workspaceKey() === source.key;
  const { runnerFolder, runnerConcurrency, runnerDatasetText, runnerIncludeCases } = sidebarState;

  // Build hierarchical `<Tree>` items: Nested Folders -> Endpoints -> Saved Cases
  const treeModel = computed(() => {
    const p = source.project();
    const filter = source.filter().trim().toLowerCase();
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

    const matching = filter ? endpoints.filter((ep) =>
      [ep.name, ep.path, ep.kind, ep.method, ep.folderPath].join(" ").toLowerCase().includes(filter),
    ) : endpoints;
    const { root } = buildFolderTree(folders, matching);

    const buildEndpointNode = (ep: EndpointDoc): TreeItem => {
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
    };

    const expanded: string[] = [];
    const children = (node: FolderNode): TreeItem[] => {
      const items: TreeItem[] = [];
      for (const folder of node.children) {
        if (filter && !folder.endpointPaths.length) continue;
        const id = `folder:${folder.path}`;
        expanded.push(id);
        metaMap.set(id, { type: "folder", folderPath: folder.path });
        items.push({ id, label: folder.name, expandable: true, children: children(folder) });
      }
      return items.concat(node.endpoints.map(buildEndpointNode));
    };
    const items = children(root);
    return { items, metaMap, expanded };
  });

  const menuOpenId = signal<string | null>(null);
  const expandedIds = computed(() => source.expanded() ?? treeModel().expanded);
  const expandedSet = computed(() => new Set(expandedIds()));
  const toggleFolderExpanded = (id: string) => {
    if (!active()) return;
    const current = expandedIds();
    const next = current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id];
    source.expanded.set(next);
  };
  const selectedTreeId = computed<string | null>(() => {
    const tab = source.selectedTab();
    if (!tab) return null;
    if (isFolderSettingsTab(tab)) return `folder:${tab.folderPath}`;
    if ("endpoint" in tab && tab.relPath) return `ep:${tab.relPath}`;
    return null;
  });

  const handleTreeSelect = (id: string, openFolders = false) => {
    if (!active()) return;
    const meta = treeModel().metaMap.get(id);
    if (!meta) return;
    if (meta.type === "endpoint" && meta.endpoint) {
      openEndpointTab(meta.endpoint);
    } else if (meta.type === "case" && meta.endpoint) {
      openEndpointTab(meta.endpoint, meta.caseId ?? "");
    } else if (openFolders && meta.type === "folder" && meta.folderPath) {
      openFolderSettingsTab(meta.folderPath);
    }
  };

  return (
    <View
      class="absolute inset-0"
      accessibilityElementsHidden={!active()}
      style={{ visibility: active() ? "visible" : "hidden", pointerEvents: active() ? "auto" : "none" }}
    >
      <Tree
        class="flex-1"
        listClass="p-1.5 gap-0.5"
        items={treeModel().items}
        expanded={expandedIds()}
        onExpandedChange={(e) => { if (active()) source.expanded.set(e.expanded); }}
        selected={selectedTreeId()}
        onSelectedChange={(e) => handleTreeSelect(e.selected, false)}
        onAction={(e) => handleTreeSelect(e.id, true)}
        itemClass="rounded-md hover:bg-accent selected:bg-primary/10"
        renderItem={(entry: TreeEntry) => {
          const meta = treeModel().metaMap.get(entry.id);
          const openContextMenu = (at?: Parameters<typeof Menu.popup>[1]) => {
            const currentMeta = treeModel().metaMap.get(entry.id) ?? meta;
            if (!active() || !currentMeta) return;
            let items: Parameters<typeof Menu.popup>[0] | null = null;
            if (currentMeta.type === "folder" && currentMeta.folderPath) {
              const fp = currentMeta.folderPath;
              const canSub = fp === "collections" || fp.startsWith("collections/");
              const canDel = fp.startsWith("collections/");
              items = [
                {
                  label: tr("目录设置", "Folder Settings"),
                  onSelect: () => openFolderSettingsTab(fp),
                },
                { type: "separator" },
                {
                  label: tr("在此目录新建接口...", "New Endpoint Here..."),
                  onSelect: () => {
                    newEndpointDefaultFolder.set(fp);
                    newEndpointModalOpen.set(true);
                  },
                },
                ...(canSub
                  ? [
                      {
                        label: tr("新建子目录...", "New Subfolder..."),
                        onSelect: () => openNewFolderModal(fp),
                      },
                    ]
                  : []),
                {
                  label: tr("导入到此目录...", "Import into Folder..."),
                  onSelect: () => openImportModal(fp),
                },
                {
                  label: tr("导出此目录...", "Export Folder..."),
                  onSelect: () => openExportModal(fp),
                },
                {
                  label: tr("▶ 运行此目录集合测试", "▶ Run Folder Collection"),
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
                ...(canDel
                  ? [
                      { type: "separator" as const },
                      {
                        label: tr("删除此目录", "Delete Folder"),
                        onSelect: () => requestFolderDeletion([fp]),
                      },
                    ]
                  : []),
              ];
            } else if (currentMeta.type === "endpoint" && currentMeta.endpoint) {
              const ep = currentMeta.endpoint;
              items = [
                {
                  label: tr("打开接口工作台", "Open Endpoint"),
                  onSelect: () => openEndpointTab(ep),
                },
                {
                  label: tr("复制 cURL / grpcurl 命令", "Copy cURL / grpcurl"),
                  onSelect: async () => {
                    const code = InteropApi.generateCode(
                      project()?.rootPath ?? "",
                      activeEnvId(),
                      ep,
                      ep.kind === "grpc" ? "grpcurl" : "curl",
                    );
                    await Clipboard.writeText(code);
                    notify(
                      tr(`已复制 ${ep.name} 的调用命令`, `Copied command for ${ep.name}`),
                      "success",
                    );
                  },
                },
                { type: "separator" },
                {
                  label: tr("删除此接口", "Delete Endpoint"),
                  onSelect: () => {
                    if (ep.relPath) void deleteEndpointFromProject(ep.relPath);
                  },
                },
              ];
            } else if (currentMeta.type === "case" && currentMeta.endpoint) {
              const ep = currentMeta.endpoint;
              const cid = currentMeta.caseId ?? "";
              items = [
                {
                  label: tr("打开此调试用例", "Open Saved Case"),
                  onSelect: () => openEndpointTab(ep, cid),
                },
              ];
            }
            if (!items) return;
            menuOpenId.set(entry.id);
            void Menu.popup(items, at).finally(() => {
              if (menuOpenId() === entry.id) menuOpenId.set(null);
            });
          };

          if (meta?.type === "folder" && meta.folderPath) {
            const fp = meta.folderPath;
            const isExpanded = () => expandedSet().has(entry.id);
            return (
              <View
                testID={`tree-item-${entry.id}`}
                style={{ paddingLeft: entry.depth * 12 }}
                class="group flex-row items-center w-full min-w-0 pr-1.5"
                focusable={false}
                onPress={() => {
                  if (active()) openFolderSettingsTab(fp);
                }}
                onContextMenu={(ev) => openContextMenu(ev.pagePosition)}
              >
                <Button
                  testID={`folder-toggle-btn-${fp}`}
                  focusable={false}
                  expanded={isExpanded()}
                  accessibilityLabel={
                    isExpanded()
                      ? tr(`折叠 ${entry.label}`, `Collapse ${entry.label}`)
                      : tr(`展开 ${entry.label}`, `Expand ${entry.label}`)
                  }
                  onPress={() => toggleFolderExpanded(entry.id)}
                  class="w-6 py-1.5 items-center justify-center shrink-0"
                >
                  <View class="size-5 rounded hover:bg-primary/15 items-center justify-center">
                    <TitleIcon
                      name={isExpanded() ? "chevron" : "chevronRight"}
                      size={12}
                    />
                  </View>
                </Button>
                <Button
                  testID={`folder-open-btn-${fp}`}
                  focusable={false}
                  accessibilityLabel={entry.label}
                  onPress={() => {
                    if (active()) openFolderSettingsTab(fp);
                  }}
                  class="flex-1 min-w-0 py-1.5 pr-1 flex-row items-center"
                >
                  <View class="min-h-5 flex-1 min-w-0 flex-row items-center">
                    <Text class="text-xs font-semibold text-foreground flex-1 min-w-0 line-clamp-1">
                      {entry.label}
                    </Text>
                  </View>
                </Button>
                <Button
                  testID={`folder-more-btn-${fp}`}
                  focusable={false}
                  accessibilityLabel={tr(`更多操作 ${entry.label}`, `More actions for ${entry.label}`)}
                  onPress={() => openContextMenu()}
                  class={
                    menuOpenId() === entry.id
                      ? "size-5 rounded bg-primary/15 opacity-100 items-center justify-center shrink-0"
                      : "size-5 rounded opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-primary/15 items-center justify-center shrink-0"
                  }
                >
                  <TitleIcon name="more" size={14} />
                </Button>
              </View>
            );
          }

          return (
            <View
              testID={`tree-item-${entry.id}`}
              style={{ paddingLeft: 6 + entry.depth * 12 }}
              class="group pr-1.5 py-1.5 flex-row items-center gap-1.5 w-full min-w-0"
              onContextMenu={(ev) => openContextMenu(ev.pagePosition)}
            >
              <If when={meta?.type === "endpoint"}>
                <View class="w-3 shrink-0" />
              </If>
              <If when={meta?.type === "endpoint" && Boolean(meta.badge)}>
                <ProtocolBadge label={meta?.badge?.label ?? ""} color={meta?.badge?.color ?? "#3b82f6"} />
              </If>
              <If when={meta?.type === "case"}>
                <Text class="text-[10px] text-muted-foreground shrink-0">↳</Text>
              </If>
              <Text
                class={
                  meta?.type === "case"
                    ? "text-[11px] text-muted-foreground flex-1 min-w-0 line-clamp-1"
                    : "text-xs text-foreground flex-1 min-w-0 line-clamp-1"
                }
              >
                {entry.label}
              </Text>
              <If when={meta?.type === "endpoint" && Boolean(meta.endpoint?.relPath)}>
                <Button
                  testID={`endpoint-more-btn-${meta?.endpoint?.relPath}`}
                  focusable={false}
                  accessibilityLabel={tr(`更多操作 ${entry.label}`, `More actions for ${entry.label}`)}
                  onPress={() => openContextMenu()}
                  class={
                    menuOpenId() === entry.id
                      ? "-my-0.5 size-5 rounded bg-primary/15 opacity-100 items-center justify-center shrink-0"
                      : "-my-0.5 size-5 rounded opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-primary/15 items-center justify-center shrink-0"
                  }
                >
                  <TitleIcon name="more" size={14} />
                </Button>
              </If>
            </View>
          );
        }}
      />
    </View>
  );
}
