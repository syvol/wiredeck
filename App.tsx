//! Wiredeck Desktop Application Entry Point
//! Ultra-fast, lightweight, local-first multi-protocol API Workbench built on `longbridge/nsh`.

import { effect, keymap, mount, Overlay, setColorScheme, Text, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Menu, Window } from "nsh/desktop";
import { CloseConfirmModal } from "./src/modals/CloseConfirmModal";
import { CommandPalette } from "./src/modals/CommandPalette";
import { DiffModal } from "./src/modals/DiffModal";
import { EnvManagerModal } from "./src/modals/EnvManagerModal";
import {
  ImportExportModal,
  NewEndpointModal,
  NewScratchpadModal,
} from "./src/modals/ImportCodegenModal";
import { ProjectHubModal } from "./src/modals/ProjectHubModal";
import { BottomDrawer } from "./src/shell/BottomDrawer";
import { AppSidebar } from "./src/shell/Sidebar";
import { AppTitleBar } from "./src/shell/TitleBar";
import {
  activeTab,
  appAppearance,
  archiveModalTabId,
  bootstrapWorkspace,
  bottomDrawerOpen,
  checkExternalProjectChanges,
  closeConfirmKind,
  commandOpen,
  envModalOpen,
  executeActiveAction,
  handleProgressiveClose,
  importModalOpen,
  importModalTab,
  isHome,
  newEndpointModalOpen,
  openResponseDiffWithHistory,
  openSpecSyncPreview,
  project,
  projectHubOpen,
  saveCurrentCase,
  scratchpadModalOpen,
  setTabMode,
  showHome,
  toggleSplitRightTab,
  toggleTheme,
  toasts,
  workspaceKey,
} from "./src/state/store";
import { MainWorkbench } from "./src/workbench/Workbench";

function WorkspaceContent() {
  return (
    <View class="flex-1 min-h-0">
      <If when={!isHome()} else={<View testID="home-page" class="flex-1 bg-background" />}>
        {/* Main Split Workspace: Left Explorer + Right Multi-Tab Workbench */}
        <ResizablePanelGroup
          axis="horizontal"
          class="flex-1 min-h-0 overflow-hidden"
          handleClass="bg-transparent hover:bg-primary/40"
        >
          <ResizablePanel
            size={272}
            minSize={210}
            maxSize={420}
            fixed={true}
            class="flex-col min-w-0 min-h-0 overflow-hidden"
          >
            <AppSidebar />
          </ResizablePanel>
          <ResizablePanel minSize={480} class="flex-col min-w-0 min-h-0 overflow-hidden">
            <MainWorkbench />
          </ResizablePanel>
        </ResizablePanelGroup>

        {/* Collapsible Bottom Drawer (Console / MCP Terminal / Wire Monitor) */}
        <BottomDrawer />
      </If>
      <CommandPalette />
      <ProjectHubModal />
      <EnvManagerModal />
      <ImportExportModal />
      <NewEndpointModal />
    </View>
  );
}

function WiredeckApp() {
  // Initialize theme and load default/recent YAML project once on startup
  setColorScheme(appAppearance());
  void bootstrapWorkspace();

  // Register Native Desktop Application Menu Bar
  effect(() => {
    Menu.setApplicationMenu([
      {
        label: "Wiredeck",
        submenu: [
          { role: "about" },
          { type: "separator" },
          { label: "切换深浅主题", onSelect: toggleTheme },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "File",
        submenu: [
          {
            label: "新建速调请求 (Scratchpad)...",
            shortcut: "mod+n",
            onSelect: () => scratchpadModalOpen.set(true),
          },
          {
            label: "新建项目接口 (YAML)",
            shortcut: "mod+shift+n",
            onSelect: () => project() ? newEndpointModalOpen.set(true) : projectHubOpen.set(true),
          },
          {
            label: activeTab()
              ? "关闭当前标签页"
              : project()
                ? "关闭当前项目..."
                : "退出 Wiredeck...",
            shortcut: "mod+w",
            onSelect: () => handleProgressiveClose(),
          },
          { type: "separator" },
          {
            label: "保存当前调试用例",
            shortcut: "mod+s",
            onSelect: () => {
              const cur = activeTab();
              if (cur) void saveCurrentCase(cur.id);
            },
          },
          {
            label: "同步至接口文档 Spec",
            shortcut: "mod+shift+s",
            onSelect: () => {
              const cur = activeTab();
              if (cur) openSpecSyncPreview(cur.id);
            },
          },
          { type: "separator" },
          {
            label: "打开 / 新建本地项目...",
            onSelect: () => {
              archiveModalTabId.set(null);
              projectHubOpen.set(true);
            },
          },
          {
            label: "重新扫描磁盘 YAML (Git 同步)",
            disabled: !project(),
            shortcut: "mod+shift+r",
            onSelect: () => void checkExternalProjectChanges(true),
          },
          { type: "separator" },
          {
            label: project() ? "导入 cURL / OpenAPI / Postman / Apifox / MCP" : "导入 cURL",
            onSelect: () => {
              importModalTab.set("curl");
              importModalOpen.set(true);
            },
          },
          {
            label: "导出文档 (Markdown / OpenAPI 3.1 / HTML)",
            disabled: !project(),
            onSelect: () => {
              importModalTab.set("export");
              importModalOpen.set(true);
            },
          },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      {
        label: "View",
        submenu: [
          { label: "返回首页", disabled: isHome(), onSelect: showHome },
          { type: "separator" },
          {
            label: "🔀 融合模式",
            shortcut: "mod+1",
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "blended");
            },
          },
          {
            label: "◫ 分屏对照模式",
            shortcut: "mod+2",
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "split");
            },
          },
          {
            label: "⚡ 纯调试模式",
            shortcut: "mod+3",
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "debug");
            },
          },
          {
            label: "📖 纯文档模式",
            shortcut: "mod+4",
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "doc");
            },
          },
          { type: "separator" },
          {
            label: "命令面板",
            shortcut: "mod+k",
            onSelect: () => commandOpen.update((v) => !v),
          },
          {
            label: "展开 / 收起底部控制台",
            disabled: isHome(),
            shortcut: "mod+j",
            onSelect: () => bottomDrawerOpen.update((v) => !v),
          },
        ],
      },
    ]);
  });

  // Bind Global Desktop Keyboard Shortcuts
  keymap.bind({
    "mod+k": () => commandOpen.update((v) => !v),
    "mod+enter": () => {
      const cur = activeTab();
      if (cur) void executeActiveAction(cur.id);
    },
    "mod+1": () => {
      const cur = activeTab();
      if (cur) setTabMode(cur.id, "blended");
    },
    "mod+2": () => {
      const cur = activeTab();
      if (cur) setTabMode(cur.id, "split");
    },
    "mod+3": () => {
      const cur = activeTab();
      if (cur) setTabMode(cur.id, "debug");
    },
    "mod+4": () => {
      const cur = activeTab();
      if (cur) setTabMode(cur.id, "doc");
    },
    "mod+s": () => {
      const cur = activeTab();
      if (cur) void saveCurrentCase(cur.id);
    },
    "mod+shift+s": () => {
      const cur = activeTab();
      if (cur) openSpecSyncPreview(cur.id);
    },
    "mod+n": () => scratchpadModalOpen.set(true),
    "mod+w": () => handleProgressiveClose(),
    "mod+shift+n": () => project() ? newEndpointModalOpen.set(true) : projectHubOpen.set(true),
    "mod+e": () => project() ? envModalOpen.update((v) => !v) : projectHubOpen.set(true),
    "mod+d": () => openResponseDiffWithHistory(),
    "mod+shift+r": () => void checkExternalProjectChanges(true),
    "mod+j": () => { if (!isHome()) bottomDrawerOpen.update((v) => !v); },
    "mod+\\": () => toggleSplitRightTab(),
  });

  return (
    <View class="flex-1 flex-col bg-background">
      {/* Integrated Frameless Desktop Title Bar */}
      <AppTitleBar />

      {/* Remount local editor/secret fields even for projects with identical paths. */}
      <Each of={[workspaceKey()]} key={(key) => key}>
        {() => <WorkspaceContent />}
      </Each>

      <DiffModal />
      <NewScratchpadModal />
      <CloseConfirmModal />

      {/* Floating Toast Stack (anchored bottom-right above status bar, never at origin) */}
      <If when={toasts().length > 0}>
        <Overlay class="inset-0 pointer-events-none justify-end items-end px-4 pb-10">
          <View testID="toast-stack-box" class="gap-2 w-80">
            <Each of={toasts()} key={(t) => t.id}>
              {(toast) => (
                <View
                  class={
                    toast().kind === "error"
                      ? "px-3 py-2.5 rounded-lg bg-destructive border border-destructive shadow-xl flex-row items-center gap-2"
                      : toast().kind === "warn"
                        ? "px-3 py-2.5 rounded-lg bg-amber-600 border border-amber-500 shadow-xl flex-row items-center gap-2"
                        : toast().kind === "success"
                          ? "px-3 py-2.5 rounded-lg bg-popover border border-emerald-500/60 shadow-xl flex-row items-center gap-2"
                          : "px-3 py-2.5 rounded-lg bg-popover border border-primary/50 shadow-xl flex-row items-center gap-2"
                  }
                >
                  <Text
                    class={
                      toast().kind === "error" || toast().kind === "warn"
                        ? "text-xs font-medium text-white flex-1"
                        : toast().kind === "success"
                          ? "text-xs font-medium text-emerald-600 dark:text-emerald-400 flex-1"
                          : "text-xs font-medium text-popover-foreground flex-1"
                    }
                  >
                    {toast().title}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </Overlay>
      </If>
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="Wiredeck"
    defaultSize={{ width: 1360, height: 860 }}
    minSize={{ width: 960, height: 620 }}
    restoreBounds={true}
    closeOnPress={false}
    onClosePress={() => closeConfirmKind.set("app")}
    titleBar={{ style: "hidden", height: 44 }}
  >
    <WiredeckApp />
  </Window>
));
