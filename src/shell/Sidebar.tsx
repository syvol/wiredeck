//! Left Activity Bar + Multi-Protocol Asset Explorer (`<Tree>`),
//! Shared Schemas (`schemas/*.schema.yaml`), Collection Runner (M7), and SQLite History (M8).

import { Clipboard, computed, List, Scroll, signal, Text, token, View } from "nsh";
import { Button, Checkbox, Input, Popover, Tooltip, Tree, type TreeEntry, type TreeItem } from "nsh/base";
import { Menu } from "nsh/desktop";
import { InteropApi, type EndpointDoc, type ProtocolKind } from "wiredeck-native";
import { summarizeSchemaDoc } from "../editors/VisualSchemaTree";
import { tr } from "../i18n";
import { formatKeystroke, resolveShortcut } from "../state/shortcuts";
import { TitleIcon, type TitleIconName } from "./TitleIcon";
import {
  activeEnvId,
  activeTab,
  activeWorkbenchTab,
  archiveModalTabId,
  clearProjectHistory,
  createScratchpadTab,
  deleteEndpointFromProject,
  deleteFolderFromProject,
  globalSettings,
  historyEntries,
  isFolderSettingsTab,
  newEndpointDefaultFolder,
  newEndpointModalOpen,
  notify,
  openEndpointTab,
  openFolderSettingsTab,
  openImportModal,
  openNewFolderModal,
  openProjectSettingsTab,
  openResponseDiffWithHistory,
  parentFolderPathOf,
  project,
  projectHubOpen,
  runCollectionAdvancedSuite,
  runnerBusy,
  runnerReport,
  openSchemaTab,
  scratchpadModalOpen,
  sidebarFilter,
  sidebarSection,
  sidebarState,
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
  const activeSchemaPath = computed(() => {
    const tab = activeWorkbenchTab();
    return tab && "schema" in tab ? tab.schema.relPath : undefined;
  });
  const {
    userExpandedIds,
    schemaFilter,
    runnerFolder,
    runnerConcurrency,
    runnerIncludeCases,
    runnerDatasetText,
    showDatasetInput,
    historyFilter,
  } = sidebarState();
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

  // Build hierarchical `<Tree>` items: Nested Folders -> Endpoints -> Saved Cases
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

    const rootEndpoints: EndpointDoc[] = [];
    const folderBuckets = new Map<string, EndpointDoc[]>();
    for (const ep of endpoints) {
      const hay = `${ep.name ?? ""} ${ep.path ?? ""} ${ep.kind ?? ""} ${ep.method ?? ""}`.toLowerCase();
      if (filter && !hay.includes(filter)) continue;
      const fp = (ep.folderPath || (ep.kind === "mcp" ? "mcp" : "collections")).replace(/^\/+|\/+$/g, "");
      if (fp === "collections" || fp === "") {
        rootEndpoints.push(ep);
      } else {
        const list = folderBuckets.get(fp) ?? [];
        list.push(ep);
        folderBuckets.set(fp, list);
      }
    }

    const folderMap = new Map<string, { fp: string; title: string; order: number }>();
    for (const f of folders) {
      const fp = (f.relPath ?? "").replace(/^\/+|\/+$/g, "");
      if (!fp || fp === "collections") continue;
      folderMap.set(fp, { fp, title: f.name || fp, order: f.order ?? 0 });
    }
    for (const fp of folderBuckets.keys()) {
      const clean = fp.replace(/^\/+|\/+$/g, "");
      if (!clean || clean === "collections") continue;
      if (!folderMap.has(clean)) {
        folderMap.set(clean, {
          fp: clean,
          title: clean === "mcp" ? "MCP Servers" : clean.split("/").pop() || clean,
          order: clean === "mcp" ? 999 : 500,
        });
      }
    }

    // Group folders by immediate parent folder (if that parent also exists in folderMap)
    const childFoldersMap = new Map<string, string[]>();
    const rootFolderPaths: string[] = [];
    const sortedFolders = Array.from(folderMap.values()).sort(
      (a, b) => a.order - b.order || a.fp.localeCompare(b.fp),
    );
    for (const entry of sortedFolders) {
      const parent = parentFolderPathOf(entry.fp);
      if (parent && folderMap.has(parent)) {
        const list = childFoldersMap.get(parent) ?? [];
        list.push(entry.fp);
        childFoldersMap.set(parent, list);
      } else {
        rootFolderPaths.push(entry.fp);
      }
    }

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

    const buildFolderNode = (fp: string): TreeItem | null => {
      const info = folderMap.get(fp);
      if (!info) return null;
      const subNodes: TreeItem[] = [];
      for (const childFp of childFoldersMap.get(fp) ?? []) {
        const node = buildFolderNode(childFp);
        if (node) subNodes.push(node);
      }
      const eps = folderBuckets.get(fp) ?? [];
      if (filter && eps.length === 0 && subNodes.length === 0) return null;

      const fid = `folder:${fp}`;
      metaMap.set(fid, { type: "folder", folderPath: fp });
      const epNodes: TreeItem[] = eps.map(buildEndpointNode);

      return {
        id: fid,
        label: info.title,
        expandable: true,
        children: [...subNodes, ...epNodes],
      };
    };

    const items: TreeItem[] = [];
    for (const fp of rootFolderPaths) {
      const node = buildFolderNode(fp);
      if (node) items.push(node);
    }
    for (const ep of rootEndpoints) {
      items.push(buildEndpointNode(ep));
    }

    return { items, metaMap };
  });

  const defaultExpandedIds = computed<string[]>(() => {
    const ids: string[] = [];
    const walk = (nodes: TreeItem[]) => {
      for (const node of nodes) {
        if (node.id.startsWith("folder:")) {
          ids.push(node.id);
        }
        if (node.children) walk(node.children);
      }
    };
    walk(treeModel().items);
    return ids;
  });

  const selectedTreeId = computed<string | null>(() => {
    const tab = activeWorkbenchTab();
    if (!tab) return null;
    if (isFolderSettingsTab(tab)) return `folder:${tab.folderPath}`;
    if ("endpoint" in tab && tab.relPath) return `ep:${tab.relPath}`;
    return null;
  });

  const handleTreeSelect = (id: string, openFolders = false) => {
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

  const createMenuOpen = signal(false);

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
                  ? "w-10 py-1.5 rounded-md bg-primary/15 border border-primary/40 items-center justify-center gap-1"
                  : "w-10 py-1.5 rounded-md hover:bg-accent items-center justify-center gap-1"
              }
            >
              <TitleIcon
                name={item().icon}
                size={15}
                color={sidebarSection() === item().id ? token("primary") : undefined}
              />
              <Text
                class={
                  sidebarSection() === item().id
                    ? "text-[9px] font-semibold text-primary"
                    : "text-[9px] text-muted-foreground"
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
            <View testID="sidebar-collections-header" class="p-2 border-b border-border gap-1.5">
              {/* Row 1: Section Title + Compact Project Settings Icon & Unified `+ ▾` Create Menu */}
              <View class="flex-row items-center justify-between gap-1.5 min-w-0">
                <Text class="text-xs font-semibold text-foreground flex-1 min-w-0 line-clamp-1">
                  {tr("接口集合", "Collections")}
                </Text>
                <View class="flex-row items-center gap-1 shrink-0">
                  <If when={Boolean(project())}>
                    <Button
                      testID="sidebar-project-settings-btn"
                      accessibilityLabel={tr("项目设置 (project.yaml)", "Project Settings (project.yaml)")}
                      tooltip={
                        <Tooltip placement="bottom" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
                          <Text class="text-xs text-popover-foreground">
                            {tr("项目设置 (project.yaml)", "Project Settings (project.yaml)")}
                          </Text>
                        </Tooltip>
                      }
                      onPress={() => openProjectSettingsTab()}
                      class="size-[26px] rounded-md bg-card hover:bg-accent border border-border items-center justify-center shrink-0"
                    >
                      <TitleIcon name="sliders" size={14} />
                    </Button>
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
                        accessibilityLabel={tr("新建接口、目录或速调", "Create Endpoint, Folder, or Scratchpad")}
                        class="h-[26px] px-1.5 rounded-md bg-primary hover:bg-primary/90 flex-row items-center justify-center gap-0.5 shrink-0"
                      >
                        <TitleIcon name="plus" size={14} color={token("primary-foreground")} />
                        <TitleIcon name="chevron" size={11} color={token("primary-foreground")} />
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
              <View class="h-7 px-2 rounded-md bg-background border border-border focus-within:border-primary/60 flex-row items-center gap-1.5 min-w-0">
                <TitleIcon name="search" size={13} />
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
              <Tree
              class="flex-1"
              listClass="p-1.5 gap-0.5"
              items={treeModel().items}
              expanded={userExpandedIds() ?? defaultExpandedIds()}
              onExpandedChange={(e) => userExpandedIds.set(e.expanded)}
              selected={selectedTreeId()}
              onSelectedChange={(e) => handleTreeSelect(e.selected, false)}
              onAction={(e) => handleTreeSelect(e.id, true)}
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
                        const canSub = fp === "collections" || fp.startsWith("collections/");
                        const canDel = fp.startsWith("collections/");
                        Menu.popup(
                          [
                            {
                              label: tr("目录设置 (_folder.yaml)", "Folder Settings (_folder.yaml)"),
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
                              onSelect: () =>
                                openImportModal(
                                  fp,
                                  fp === "mcp" || fp.startsWith("mcp/") ? "mcp" : "curl",
                                ),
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
                                    onSelect: () => void deleteFolderFromProject(fp),
                                  },
                                ]
                              : []),
                          ],
                          ev.pagePosition,
                        );
                      } else if (meta.type === "endpoint" && meta.endpoint) {
                        const ep = meta.endpoint;
                        Menu.popup(
                          [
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
                              label: tr("删除此 YAML 接口文件", "Delete YAML Endpoint"),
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
                              label: tr("打开此调试用例", "Open Saved Case"),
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
                    <If when={meta?.type === "folder" && Boolean(meta.folderPath)}>
                      <Button
                        testID={`folder-settings-btn-${meta?.folderPath}`}
                        accessibilityLabel={tr(`目录设置 ${entry.label}`, `Folder settings ${entry.label}`)}
                        onPress={() => {
                          if (meta?.folderPath) openFolderSettingsTab(meta.folderPath);
                        }}
                        class="size-5 rounded hover:bg-primary/15 items-center justify-center shrink-0"
                      >
                        <TitleIcon name="sliders" size={12} />
                      </Button>
                    </If>
                  </View>
                );
              }}
            />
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
              {tr("批量集合测试 (Collection Runner)", "Collection Runner")}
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
                {tr("本地执行历史 (SQLite)", "Local History (SQLite)")}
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
                            <Text class="text-[10px] text-secondary-foreground">
                              {tr("🔀 Diff 对比", "🔀 Diff")}
                            </Text>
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
