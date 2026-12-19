//! Wiredeck Desktop Application Entry Point
//! Ultra-fast, lightweight, local-first multi-protocol API Workbench built on `longbridge/nsh`.

import { effect, keymap, mount, Overlay, setColorScheme, Text, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Menu, Window } from "nsh/desktop";
import { CommandPalette } from "./src/modals/CommandPalette";
import { DiffModal } from "./src/modals/DiffModal";
import { EnvManagerModal } from "./src/modals/EnvManagerModal";
import { ImportExportModal, NewEndpointModal } from "./src/modals/ImportCodegenModal";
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
  commandOpen,
  createScratchpadTab,
  envModalOpen,
  executeActiveAction,
  importModalOpen,
  importModalTab,
  newEndpointModalOpen,
  openResponseDiffWithHistory,
  openSpecSyncPreview,
  projectHubOpen,
  saveCurrentCase,
  setTabMode,
  toggleSplitRightTab,
  toggleTheme,
  toasts,
} from "./src/state/store";
import { MainWorkbench } from "./src/workbench/Workbench";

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
            label: "新建速调请求 (Scratchpad)",
            shortcut: "mod+n",
            onSelect: () => createScratchpadTab("http"),
          },
          {
            label: "新建项目接口 (YAML)",
            shortcut: "mod+shift+n",
            onSelect: () => newEndpointModalOpen.set(true),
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
            shortcut: "mod+r",
            onSelect: () => void checkExternalProjectChanges(true),
          },
          { type: "separator" },
          {
            label: "导入 cURL / OpenAPI / Postman / Apifox / MCP",
            onSelect: () => {
              importModalTab.set("curl");
              importModalOpen.set(true);
            },
          },
          {
            label: "导出文档 (Markdown / OpenAPI 3.1 / HTML)",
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
    "mod+n": () => createScratchpadTab("http"),
    "mod+shift+n": () => newEndpointModalOpen.set(true),
    "mod+e": () => envModalOpen.update((v) => !v),
    "mod+d": () => openResponseDiffWithHistory(),
    "mod+r": () => void checkExternalProjectChanges(true),
    "mod+j": () => bottomDrawerOpen.update((v) => !v),
    "mod+\\": () => toggleSplitRightTab(),
  });

  return (
    <View class="flex-1 flex-col bg-background">
      {/* Integrated Frameless Desktop Title Bar */}
      <AppTitleBar />

      {/* Main Split Workspace: Left Explorer + Right Multi-Tab Workbench */}
      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1 overflow-hidden"
        handleClass="bg-border group-hover:bg-primary"
      >
        <ResizablePanel size={272} minSize={200} maxSize={420} fixed={true} class="flex-col">
          <AppSidebar />
        </ResizablePanel>
        <ResizablePanel minSize={480} class="flex-1 flex-col overflow-hidden">
          <MainWorkbench />
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* Collapsible Bottom Drawer (Console / MCP Terminal / Wire Monitor) */}
      <BottomDrawer />

      {/* Global Modals */}
      <CommandPalette />
      <EnvManagerModal />
      <ProjectHubModal />
      <DiffModal />
      <ImportExportModal />
      <NewEndpointModal />

      {/* Floating Toast Stack */}
      <If when={toasts().length > 0}>
        <Overlay class="pointer-events-none justify-end items-end p-4">
          <View class="gap-1.5 w-80">
            <Each of={toasts()} key={(t) => t.id}>
              {(toast) => (
                <View
                  class={
                    toast().kind === "error"
                      ? "px-3 py-2 rounded-md bg-destructive border border-destructive shadow-lg"
                      : toast().kind === "warn"
                        ? "px-3 py-2 rounded-md bg-amber-600 border border-amber-500 shadow-lg"
                        : "px-3 py-2 rounded-md bg-popover border border-border shadow-lg"
                  }
                >
                  <Text
                    class={
                      toast().kind === "error" || toast().kind === "warn"
                        ? "text-xs font-medium text-white"
                        : "text-xs font-medium text-popover-foreground"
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
    titleBar={{ style: "hidden", height: 44 }}
  >
    <WiredeckApp />
  </Window>
));
