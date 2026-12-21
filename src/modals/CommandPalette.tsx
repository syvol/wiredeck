//! Global `⌘K` Command Palette (`<Command>` inside `<Dialog>`):
//! Jump to endpoints, switch environments, switch 4 workbench modes, or paste `curl ...` directly.

import { computed, signal, Text, View } from "nsh";
import { Button, Command, Dialog, type CommandEntry, type CommandItem } from "nsh/base";
import { resolveShortcut } from "../state/shortcuts";
import {
  activeTab,
  checkExternalProjectChanges,
  commandOpen,
  createScratchpadTab,
  envModalOpen,
  globalSettings,
  handleProgressiveClose,
  hasScratchpads,
  isHome,
  importCurlCommand,
  importModalOpen,
  importModalTab,
  openEndpointTab,
  openFolderSettingsTab,
  openGlobalSettings,
  openNewFolderModal,
  openProjectHub,
  openProjectSettingsTab,
  openProjects,
  openResponseDiffWithHistory,
  project,
  scratchpadModalOpen,
  setTabMode,
  showHome,
  showScratchpads,
  switchEnvironment,
  switchProject,
  unopenedRecentProjects,
  toggleTheme,
} from "../state/store";

export function CommandPalette() {
  const query = signal("");

  const isCurlInput = computed(() => query().trim().toLowerCase().startsWith("curl "));

  const commandItems = computed<CommandItem[]>(() => {
    const items: CommandItem[] = [];
    const p = project();

    if (isCurlInput()) {
      items.push({
        id: "action:parse-curl-query",
        label: "⚡ 解析并打开当前粘贴的 cURL 请求",
        group: "即时解析",
        shortcut: "enter",
      });
    }

    for (const ep of p?.endpoints ?? []) {
      items.push({
        id: `ep:${ep.relPath}`,
        label: `[${(ep.kind ?? "http").toUpperCase()}] ${ep.name}  ${ep.path ?? ""}`,
        keywords: [ep.kind ?? "", ep.method ?? "", ep.path ?? "", ...(ep.tags ?? [])],
        group: "接口与协议资产",
      });
    }

    for (const env of p?.environments ?? []) {
      items.push({
        id: `env:${env.id}`,
        label: `切换环境 -> ${env.name} (${env.id})`,
        keywords: ["env", "environment", env.id ?? ""],
        group: "环境切换",
      });
    }

    if (!isHome()) items.push({ id: "home", label: "返回首页", group: "项目" });
    if (hasScratchpads() && (p || isHome())) {
      items.push({ id: "scratchpads", label: "返回速调请求", group: "项目" });
    }
    for (const item of [...openProjects(), ...unopenedRecentProjects()]) {
      if (!item.rootPath || item.rootPath === p?.rootPath) continue;
      items.push({
        id: `project:${item.rootPath}`,
        label: `${item.name}  ·  ${item.rootPath}`,
        keywords: ["项目", "project", "切换"],
        group: "项目",
      });
    }

    if (activeTab()) items.push(
      { id: "mode:blended", label: "视图模式: 🔀 融合模式 (Blended)", group: "工作台视图", shortcut: "mod+1" },
      { id: "mode:split", label: "视图模式: ◫ 分屏对照 (Split)", group: "工作台视图", shortcut: "mod+2" },
      { id: "mode:debug", label: "视图模式: ⚡ 纯调试模式 (Zen Debug)", group: "工作台视图", shortcut: "mod+3" },
      { id: "mode:doc", label: "视图模式: 📖 纯文档模式 (Doc Studio)", group: "工作台视图", shortcut: "mod+4" },
    );
    items.push(
      { id: "action:new-scratchpad", label: "新建多协议速调请求 (选择协议)...", group: "快捷操作", shortcut: "mod+n" },
      { id: "action:new-http", label: "新建 Scratchpad HTTP 速调", group: "快捷操作" },
      { id: "action:new-ws", label: "新建 Scratchpad WebSocket 速调", group: "快捷操作" },
      { id: "action:new-aisse", label: "新建 Scratchpad AI SSE 速调", group: "快捷操作" },
      { id: "action:new-mcp", label: "新建 Scratchpad MCP 速调", group: "快捷操作" },
      { id: "action:new-grpc", label: "新建 Scratchpad gRPC 速调", group: "快捷操作" },
      { id: "action:progressive-close", label: isHome() ? "退出 Wiredeck…" : "关闭当前标签页 / 项目", group: "快捷操作", shortcut: "mod+w" },
      { id: "action:project-hub", label: "打开 / 新建本地 YAML 项目", group: "快捷操作" },
      {
        id: "action:open-settings",
        label: "打开全局设置 (代理 / 语言 / 主题 / 请求 / 快捷键 / 证书)",
        group: "快捷操作",
        shortcut: resolveShortcut(globalSettings().shortcuts, "openSettings"),
      },
      { id: "action:open-import", label: p ? "导入 cURL / OpenAPI / Postman / Apifox / MCP" : "导入 cURL", group: "快捷操作" },
      { id: "action:theme", label: "切换浅色 / 深色主题", group: "快捷操作" },
    );

    if (p) {
      items.push(
        { id: "action:project-settings", label: "打开项目设置 (project.yaml — 鉴权 / 全局变量 / 脚本 / Proto)", keywords: ["project", "settings", "项目设置"], group: "项目与目录" },
        { id: "action:new-folder", label: "新建接口目录 (_folder.yaml)...", keywords: ["folder", "目录", "new"], group: "项目与目录" },
        ...(p.folders ?? []).map((f) => ({
          id: `folder:${f.relPath}`,
          label: `[目录] ${f.name || f.relPath}  (${f.relPath}/_folder.yaml)`,
          keywords: ["folder", "目录", f.relPath ?? "", f.name ?? ""],
          group: "项目与目录",
        })),
        { id: "action:reload-git", label: "重新扫描磁盘 YAML (Git 热重载)", group: "快捷操作" },
        { id: "action:open-env", label: "管理环境、多前置服务与 .env.local 密钥", group: "快捷操作", shortcut: "mod+e" },
        { id: "action:open-export", label: "导出项目文档 (Markdown / OpenAPI 3.1 / 离线 HTML)", group: "快捷操作" },
        { id: "action:open-diff", label: "对比当前响应与历史记录 / 文档规范 (DiffView)", group: "快捷操作", shortcut: "mod+d" },
      );
    }
    return items;
  });

  const handleSelect = (id: string) => {
    commandOpen.set(false);
    const q = query();
    query.set("");

    if (id === "action:parse-curl-query") {
      importCurlCommand(q);
      return;
    }
    if (id === "home") return showHome();
    if (id === "scratchpads") return showScratchpads();
    if (id.startsWith("project:")) {
      void switchProject(id.slice("project:".length));
      return;
    }
    if (id.startsWith("ep:")) {
      const rel = id.slice(3);
      const ep = (project()?.endpoints ?? []).find((e) => e.relPath === rel);
      if (ep) openEndpointTab(ep);
      return;
    }
    if (id.startsWith("env:")) {
      void switchEnvironment(id.slice(4));
      return;
    }
    if (id.startsWith("mode:")) {
      const cur = activeTab();
      if (cur) setTabMode(cur.id, id.slice(5) as "blended" | "split" | "debug" | "doc");
      return;
    }
    if (id.startsWith("folder:")) {
      openFolderSettingsTab(id.slice("folder:".length));
      return;
    }
    if (id === "action:project-settings") {
      openProjectSettingsTab();
      return;
    }
    if (id === "action:new-folder") {
      openNewFolderModal("collections");
      return;
    }
    if (id === "action:new-scratchpad") scratchpadModalOpen.set(true);
    if (id === "action:new-http") createScratchpadTab("http");
    if (id === "action:new-ws") createScratchpadTab("ws");
    if (id === "action:new-aisse") createScratchpadTab("aisse");
    if (id === "action:new-mcp") createScratchpadTab("mcp");
    if (id === "action:new-grpc") createScratchpadTab("grpc");
    if (id === "action:progressive-close") handleProgressiveClose();
    if (id === "action:project-hub") {
      openProjectHub("open");
    }
    if (id === "action:open-settings") {
      openGlobalSettings("proxy");
    }
    if (id === "action:reload-git") void checkExternalProjectChanges(true);
    if (id === "action:open-env") envModalOpen.set(true);
    if (id === "action:open-import") {
      importModalTab.set("curl");
      importModalOpen.set(true);
    }
    if (id === "action:open-export") {
      importModalTab.set("export");
      importModalOpen.set(true);
    }
    if (id === "action:open-diff") openResponseDiffWithHistory();
    if (id === "action:theme") toggleTheme();
  };

  return (
    <Dialog
      open={commandOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) commandOpen.set(false);
      }}
      backdropClass="bg-black/55"
      class="w-full h-full items-center justify-start pt-16 px-6"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="command-palette-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[620px] max-w-[92%] bg-popover border border-border rounded-xl shadow-2xl overflow-hidden"
      >
      <Command
        items={commandItems()}
        query={query()}
        filterable={!isCurlInput()}
        autoFocus={true}
        placeholder={project() ? "搜索接口、项目、环境，或直接粘贴 cURL…" : "搜索项目、粘贴 cURL 或运行命令…"}
        onQueryChange={(e) => query.set(e.query)}
        onSelect={(e) => handleSelect(e.id)}
        onCancel={() => commandOpen.set(false)}
        searchBarClass="px-3 py-2 border-b border-border bg-card flex-row items-center gap-2"
        searchClass="flex-1 text-sm text-foreground"
        listClass="max-h-80 p-1.5"
        groupClass="px-2 pt-2 pb-1 text-[10px] font-semibold text-muted-foreground uppercase"
        itemClass="px-2.5 py-1.5 rounded text-xs text-popover-foreground focus:bg-accent"
        separatorClass="h-[1px] bg-border my-1"
        renderItem={(entry: CommandEntry) => (
          <View class="flex-row items-center justify-between w-full gap-2">
            <Text class="text-xs text-popover-foreground flex-1 line-clamp-1">
              {entry.label}
            </Text>
            <If when={Boolean(entry.shortcutLabel)}>
              <Text class="text-[10px] font-mono text-muted-foreground">
                {entry.shortcutLabel}
              </Text>
            </If>
          </View>
        )}
        empty={
          <View class="p-6 items-center gap-2">
            <Text class="text-xs text-muted-foreground">未找到匹配项</Text>
            <Button
              onPress={() => {
                commandOpen.set(false);
                importModalTab.set("curl");
                importModalOpen.set(true);
              }}
              class="px-3 py-1 rounded bg-secondary border border-border"
            >
              <Text class="text-xs text-secondary-foreground">打开导入面板</Text>
            </Button>
          </View>
        }
      />
      </View>
    </Dialog>
  );
}
