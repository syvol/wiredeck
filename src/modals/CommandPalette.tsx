//! Global `⌘K` Command Palette (`<Command>` inside `<Dialog>`):
//! Jump to endpoints, switch environments, switch 4 workbench modes, or paste `curl ...` directly.

import { computed, signal, Text, View } from "nsh";
import { Button, Command, Dialog, type CommandEntry, type CommandItem } from "nsh/base";
import { tr } from "../i18n";
import { resolveShortcut } from "../state/shortcuts";
import {
  activeTab,
  activeWorkbenchTab,
  checkExternalProjectChanges,
  commandOpen,
  createScratchpadTab,
  duplicateTab,
  envModalOpen,
  globalSettings,
  handleProgressiveClose,
  hasScratchpads,
  isHome,
  importCurlCommand,
  moveTabToNewWindow,
  openEndpointTab,
  openExportModal,
  openFolderSettingsTab,
  openGlobalSettings,
  openImportModal,
  openNewFolderModal,
  openNewWindow,
  openProjectHub,
  openProjectSettingsTab,
  openProjects,
  openResponseDiffWithHistory,
  project,
  requestAppQuit,
  scratchpadModalOpen,
  setTabMode,
  showHome,
  showScratchpads,
  splitTab,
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
        label: tr("⚡ 解析并打开当前粘贴的 cURL 请求", "⚡ Parse & open pasted cURL request"),
        group: tr("即时解析", "Instant Parse"),
        shortcut: "enter",
      });
    }

    for (const ep of p?.endpoints ?? []) {
      items.push({
        id: `ep:${ep.relPath}`,
        label: `[${(ep.kind ?? "http").toUpperCase()}] ${ep.name}  ${ep.path ?? ""}`,
        keywords: [ep.kind ?? "", ep.method ?? "", ep.path ?? "", ...(ep.tags ?? [])],
        group: tr("接口与协议资产", "Endpoints & Protocol Assets"),
      });
    }

    for (const env of p?.environments ?? []) {
      items.push({
        id: `env:${env.id}`,
        label: tr(`切换环境 -> ${env.name} (${env.id})`, `Switch Environment -> ${env.name} (${env.id})`),
        keywords: ["env", "environment", "环境", env.id ?? ""],
        group: tr("环境切换", "Switch Environment"),
      });
    }

    if (!isHome()) items.push({ id: "home", label: tr("返回首页", "Back to Home"), keywords: ["home", "首页"], group: tr("项目", "Projects") });
    if (hasScratchpads() && (p || isHome())) {
      items.push({ id: "scratchpads", label: tr("返回速调请求", "Back to Scratchpads"), keywords: ["scratchpad", "速调"], group: tr("项目", "Projects") });
    }
    for (const item of [...openProjects(), ...unopenedRecentProjects()]) {
      if (!item.rootPath || item.rootPath === p?.rootPath) continue;
      items.push({
        id: `project:${item.rootPath}`,
        label: `${item.name}  ·  ${item.rootPath}`,
        keywords: ["项目", "project", "切换", "switch"],
        group: tr("项目", "Projects"),
      });
    }

    if (activeTab()) items.push(
      { id: "mode:blended", label: tr("视图模式: 🔀 融合模式 (Blended)", "View Mode: 🔀 Blended"), keywords: ["mode", "blended", "融合"], group: tr("工作台视图", "Workbench Views"), shortcut: "mod+1" },
      { id: "mode:split", label: tr("视图模式: ◫ 分屏对照 (Split)", "View Mode: ◫ Split"), keywords: ["mode", "split", "分屏"], group: tr("工作台视图", "Workbench Views"), shortcut: "mod+2" },
      { id: "mode:debug", label: tr("视图模式: ⚡ 纯调试模式 (Zen Debug)", "View Mode: ⚡ Zen Debug"), keywords: ["mode", "debug", "调试"], group: tr("工作台视图", "Workbench Views"), shortcut: "mod+3" },
      { id: "mode:doc", label: tr("视图模式: 📖 纯文档模式 (Doc Studio)", "View Mode: 📖 Doc Studio"), keywords: ["mode", "doc", "文档"], group: tr("工作台视图", "Workbench Views"), shortcut: "mod+4" },
    );
    if (activeWorkbenchTab()) items.push(
      { id: "action:duplicate-tab", label: tr("复制当前标签页", "Duplicate tab"), keywords: ["duplicate", "tab", "copy", "复制", "标签页"], group: tr("工作台视图", "Workbench Views") },
      { id: "action:split-right", label: tr("向右拆分 — 并排显示", "Split right — side by side"), keywords: ["split", "right", "side", "向右", "分屏"], group: tr("工作台视图", "Workbench Views") },
      { id: "action:split-down", label: tr("向下拆分 — 上下显示", "Split down — stacked"), keywords: ["split", "down", "stacked", "向下", "分屏"], group: tr("工作台视图", "Workbench Views") },
      { id: "action:move-tab-window", label: tr("将当前标签页移至新窗口", "Move tab to new window"), keywords: ["window", "detach", "move", "新窗口", "移至"], group: tr("工作台视图", "Workbench Views") },
    );
    items.push(
      { id: "action:new-window", label: tr("新建独立窗口", "New Window"), keywords: ["window", "new", "新窗口"], group: tr("快捷操作", "Quick Actions") },
      { id: "action:new-scratchpad", label: tr("新建多协议速调请求 (选择协议)...", "New Multi-Protocol Scratchpad (Pick Protocol)..."), keywords: ["new", "scratchpad", "速调"], group: tr("快捷操作", "Quick Actions"), shortcut: "mod+n" },
      { id: "action:new-http", label: tr("新建 Scratchpad HTTP 速调", "New HTTP Scratchpad"), keywords: ["http", "scratchpad", "速调"], group: tr("快捷操作", "Quick Actions") },
      { id: "action:new-ws", label: tr("新建 Scratchpad WebSocket 速调", "New WebSocket Scratchpad"), keywords: ["ws", "websocket", "scratchpad"], group: tr("快捷操作", "Quick Actions") },
      { id: "action:new-aisse", label: tr("新建 Scratchpad AI SSE 速调", "New AI SSE Scratchpad"), keywords: ["ai", "sse", "scratchpad"], group: tr("快捷操作", "Quick Actions") },
      { id: "action:new-mcp", label: tr("新建 Scratchpad MCP 速调", "New MCP Scratchpad"), keywords: ["mcp", "scratchpad"], group: tr("快捷操作", "Quick Actions") },
      { id: "action:new-grpc", label: tr("新建 Scratchpad gRPC 速调", "New gRPC Scratchpad"), keywords: ["grpc", "scratchpad"], group: tr("快捷操作", "Quick Actions") },
      { id: "action:progressive-close", label: isHome() ? tr("退出 Wiredeck…", "Quit Wiredeck…") : tr("关闭当前标签页 / 项目", "Close Current Tab / Project"), keywords: ["close", "quit", "关闭", "退出"], group: tr("快捷操作", "Quick Actions"), shortcut: "mod+w" },
      ...(!isHome()
        ? [{ id: "action:quit-app", label: tr("退出 Wiredeck…", "Quit Wiredeck…"), keywords: ["quit", "exit", "退出"], group: tr("快捷操作", "Quick Actions"), shortcut: "mod+q" }]
        : []),
      { id: "action:project-hub", label: tr("打开 / 新建本地 YAML 项目", "Open / Create Local YAML Project"), keywords: ["project", "yaml", "open", "create", "项目"], group: tr("快捷操作", "Quick Actions") },
      {
        id: "action:open-settings",
        label: tr("打开全局设置 (代理 / 语言 / 主题 / 请求 / 快捷键 / 证书)", "Open Global Settings (Proxy / Language / Theme / Requests / Shortcuts / Certificates)"),
        keywords: ["settings", "preferences", "proxy", "language", "theme", "设置", "语言"],
        group: tr("快捷操作", "Quick Actions"),
        shortcut: resolveShortcut(globalSettings().shortcuts, "openSettings"),
      },
      { id: "action:open-import", label: p ? tr("导入 cURL / OpenAPI / Postman / Apifox / MCP", "Import cURL / OpenAPI / Postman / Apifox / MCP") : tr("导入 cURL", "Import cURL"), keywords: ["import", "curl", "openapi", "postman", "apifox", "导入"], group: tr("快捷操作", "Quick Actions") },
      { id: "action:theme", label: tr("切换浅色 / 深色主题", "Toggle Light / Dark Theme"), keywords: ["theme", "dark", "light", "主题"], group: tr("快捷操作", "Quick Actions") },
    );

    if (p) {
      items.push(
        { id: "action:project-settings", label: tr("打开项目设置（鉴权 / 全局变量 / 脚本 / Proto）", "Open Project Settings (Auth / Globals / Scripts / Proto)"), keywords: ["project", "settings", "项目设置"], group: tr("项目与目录", "Project & Folders") },
        { id: "action:new-folder", label: tr("新建接口目录...", "New Folder..."), keywords: ["folder", "目录", "new"], group: tr("项目与目录", "Project & Folders") },
        ...(p.folders ?? []).map((f) => ({
          id: `folder:${f.relPath}`,
          label: `[${tr("目录", "Folder")}] ${f.name || f.relPath}`,
          keywords: ["folder", "目录", f.relPath ?? "", f.name ?? ""],
          group: tr("项目与目录", "Project & Folders"),
        })),
        { id: "action:reload-git", label: tr("重新加载项目文件", "Reload Project Files"), keywords: ["reload", "git", "yaml", "重载"], group: tr("快捷操作", "Quick Actions") },
        { id: "action:open-env", label: tr("管理环境、多前置服务与 .env.local 密钥", "Manage Environments, Services & .env.local Secrets"), keywords: ["env", "environment", "secrets", "环境"], group: tr("快捷操作", "Quick Actions"), shortcut: "mod+e" },
        { id: "action:open-export", label: tr("导出项目文档 (Markdown / OpenAPI 3.1 / 离线 HTML / Apifox)", "Export Project Docs (Markdown / OpenAPI 3.1 / Offline HTML / Apifox)"), keywords: ["export", "markdown", "openapi", "html", "apifox", "导出"], group: tr("快捷操作", "Quick Actions") },
        { id: "action:open-diff", label: tr("对比当前响应与历史记录 / 文档规范", "Compare Current Response with History / Spec"), keywords: ["diff", "history", "compare", "对比"], group: tr("快捷操作", "Quick Actions"), shortcut: "mod+d" },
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
    if (id === "action:duplicate-tab") {
      const cur = activeWorkbenchTab();
      if (cur) duplicateTab(cur.id);
      return;
    }
    if (id === "action:split-right") {
      const cur = activeWorkbenchTab();
      if (cur) splitTab(cur.id, "right");
      return;
    }
    if (id === "action:split-down") {
      const cur = activeWorkbenchTab();
      if (cur) splitTab(cur.id, "down");
      return;
    }
    if (id === "action:move-tab-window") {
      const cur = activeWorkbenchTab();
      if (cur) moveTabToNewWindow(cur.id);
      return;
    }
    if (id === "action:new-window") {
      openNewWindow("home");
      return;
    }
    if (id === "action:new-scratchpad") scratchpadModalOpen.set(true);
    if (id === "action:new-http") createScratchpadTab("http");
    if (id === "action:new-ws") createScratchpadTab("ws");
    if (id === "action:new-aisse") createScratchpadTab("aisse");
    if (id === "action:new-mcp") createScratchpadTab("mcp");
    if (id === "action:new-grpc") createScratchpadTab("grpc");
    if (id === "action:progressive-close") handleProgressiveClose();
    if (id === "action:quit-app") requestAppQuit();
    if (id === "action:project-hub") {
      openProjectHub("open");
    }
    if (id === "action:open-settings") {
      openGlobalSettings("proxy");
    }
    if (id === "action:reload-git") void checkExternalProjectChanges(true);
    if (id === "action:open-env") envModalOpen.set(true);
    if (id === "action:open-import") {
      openImportModal("collections", "curl");
    }
    if (id === "action:open-export") openExportModal();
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
        placeholder={
          project()
            ? tr("搜索接口、项目、环境，或直接粘贴 cURL…", "Search endpoints, projects, environments, or paste cURL…")
            : tr("搜索项目、粘贴 cURL 或运行命令…", "Search projects, paste cURL, or run commands…")
        }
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
            <Text class="text-xs text-muted-foreground">{tr("未找到匹配项", "No matching items found")}</Text>
            <Button
              onPress={() => {
                commandOpen.set(false);
                openImportModal("collections", "curl");
              }}
              class="px-3 py-1 rounded bg-secondary border border-border"
            >
              <Text class="text-xs text-secondary-foreground">{tr("打开导入面板", "Open Import Panel")}</Text>
            </Button>
          </View>
        }
      />
      </View>
    </Dialog>
  );
}
