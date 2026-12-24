//! Wiredeck Desktop Application Entry Point
//! Ultra-fast, lightweight, local-first multi-protocol API Workbench built on `longbridge/nsh`.

import { computed, effect, keymap, mount, Overlay, setColorScheme, Text, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Menu, Window } from "nsh/desktop";
import { CloseConfirmModal } from "./src/modals/CloseConfirmModal";
import { FolderDeleteModal } from "./src/modals/FolderDeleteModal";
import { CommandPalette } from "./src/modals/CommandPalette";
import { DiffModal } from "./src/modals/DiffModal";
import { EnvManagerModal } from "./src/modals/EnvManagerModal";
import { ExportModal } from "./src/modals/ExportModal";
import {
  ImportModal,
  NewEndpointModal,
  NewFolderModal,
  NewScratchpadModal,
} from "./src/modals/ImportCodegenModal";
import { ProjectHubModal } from "./src/modals/ProjectHubModal";
import { SettingsModal } from "./src/modals/SettingsModal";
import { appLanguage, tr } from "./src/i18n";
import { updates } from "./src/state/updates";
import { BottomDrawer } from "./src/shell/BottomDrawer";
import { HomePage } from "./src/shell/HomePage";
import { AppSidebar } from "./src/shell/Sidebar";
import { AppTitleBar } from "./src/shell/TitleBar";
import { resolveShortcut, type ShortcutActionId } from "./src/state/shortcuts";
import {
  activeTab,
  activeWorkbenchTab,
  bootstrapWorkspace,
  bottomDrawerOpen,
  checkExternalProjectChanges,
  closeConfirmKind,
  commandOpen,
  envModalOpen,
  executeActiveAction,
  exportModalOpen,
  folderDeletion,
  globalSettings,
  handleProgressiveClose,
  importModalOpen,
  isFolderSettingsTab,
  isHome,
  isProjectSettingsTab,
  isSchemaTab,
  newEndpointModalOpen,
  newFolderModalOpen,
  openExportModal,
  openGlobalSettings,
  openImportModal,
  openNewFolderModal,
  openProjectHub,
  openProjectSettingsTab,
  openResponseDiffWithHistory,
  openSpecSyncPreview,
  project,
  projectHubOpen,
  saveActiveTab,
  scratchpadModalOpen,
  setTabMode,
  settingsModalOpen,
  showHome,
  toggleSplitRightTab,
  toggleTheme,
  toasts,
  workspaceKey,
} from "./src/state/store";
import { MainWorkbench } from "./src/workbench/Workbench";

// Preserve form fields and close animations after first use, but never carry
// a dialog's local state (including revealed secrets) to another workspace.
function WorkspaceDialogs() {
  const onceOpened = (open: () => boolean) => computed<boolean>((seen) => seen || open());
  const command = onceOpened(commandOpen);
  const hub = onceOpened(projectHubOpen);
  const environments = onceOpened(envModalOpen);
  const imports = onceOpened(importModalOpen);
  const exportDocs = onceOpened(exportModalOpen);
  const endpoint = onceOpened(newEndpointModalOpen);
  const folder = onceOpened(newFolderModalOpen);
  return (
    <>
      <If when={command()}><CommandPalette /></If>
      <If when={hub()}><ProjectHubModal /></If>
      <If when={environments()}><EnvManagerModal /></If>
      <If when={imports()}><ImportModal /></If>
      <If when={exportDocs()}><ExportModal /></If>
      <If when={endpoint()}><NewEndpointModal /></If>
      <If when={folder()}><NewFolderModal /></If>
      <If when={folderDeletion()}><FolderDeleteModal /></If>
    </>
  );
}

function WorkspaceContent() {
  return (
    <View class="flex-1 min-h-0">
      <If when={!isHome()} else={<HomePage />}>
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
        <Each of={[workspaceKey()]} key={(key) => key}>
          {() => <BottomDrawer />}
        </Each>
      </If>
      <Each of={[workspaceKey()]} key={(key) => key}>
        {() => <WorkspaceDialogs />}
      </Each>
    </View>
  );
}

function WiredeckApp() {
  // Initialize theme to follow system and load persisted settings / default YAML project
  setColorScheme("system");
  void bootstrapWorkspace();
  if (globalSettings().checkUpdatesOnStartup) void updates.check(appLanguage());

  // Register Native Desktop Application Menu Bar (tracks live shortcuts & language)
  effect(() => {
    const sc = (id: ShortcutActionId) => resolveShortcut(globalSettings().shortcuts, id);
    Menu.setApplicationMenu([
      {
        label: "Wiredeck",
        submenu: [
          { role: "about" },
          {
            label: tr("检查更新…", "Check for Updates…"),
            onSelect: () => {
              openGlobalSettings("updates");
              void updates.check(appLanguage());
            },
          },
          { type: "separator" },
          {
            label: tr("全局设置…", "Settings…"),
            shortcut: sc("openSettings"),
            onSelect: () => openGlobalSettings("proxy"),
          },
          { label: tr("切换深浅主题", "Toggle Theme"), onSelect: toggleTheme },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: tr("文件", "File"),
        submenu: [
          {
            label: tr("新建速调请求 (Scratchpad)...", "New Scratchpad Request..."),
            shortcut: sc("newScratchpad"),
            onSelect: () => scratchpadModalOpen.set(true),
          },
          {
            label: tr("新建项目接口 (YAML)", "New Endpoint (YAML)"),
            shortcut: sc("newEndpoint"),
            onSelect: () => project() ? newEndpointModalOpen.set(true) : openProjectHub("open"),
          },
          {
            label: tr("新建接口目录 (_folder.yaml)...", "New Folder (_folder.yaml)..."),
            disabled: !project(),
            onSelect: () => openNewFolderModal("collections"),
          },
          {
            label: tr("项目设置 (project.yaml)...", "Project Settings (project.yaml)..."),
            disabled: !project(),
            onSelect: () => openProjectSettingsTab(),
          },
          {
            label: activeWorkbenchTab()
              ? tr("关闭当前标签页", "Close Current Tab")
              : project()
                ? tr("关闭当前项目...", "Close Project...")
                : tr("退出 Wiredeck...", "Quit Wiredeck..."),
            shortcut: sc("progressiveClose"),
            onSelect: () => handleProgressiveClose(),
          },
          { type: "separator" },
          {
            label: (() => {
              const cur = activeWorkbenchTab();
              if (!cur) return tr("保存当前调试用例", "Save Current Case");
              if (isProjectSettingsTab(cur)) return tr("保存项目设置 (project.yaml)", "Save Project Settings");
              if (isFolderSettingsTab(cur)) return tr("保存目录设置 (_folder.yaml)", "Save Folder Settings");
              if (isSchemaTab(cur)) return tr("保存数据模型", "Save Schema");
              return tr("保存当前调试用例", "Save Current Case");
            })(),
            shortcut: sc("saveActive"),
            onSelect: saveActiveTab,
          },
          {
            label: tr("同步至接口文档 Spec", "Sync to Spec YAML"),
            shortcut: sc("syncSpec"),
            onSelect: () => {
              const cur = activeTab();
              if (cur) openSpecSyncPreview(cur.id);
            },
          },
          { type: "separator" },
          {
            label: tr("打开 / 新建本地项目...", "Open / Create Project..."),
            onSelect: () => openProjectHub("open"),
          },
          {
            label: tr("重新扫描磁盘 YAML (Git 同步)", "Reload Disk YAML"),
            disabled: !project(),
            shortcut: sc("reloadProject"),
            onSelect: () => void checkExternalProjectChanges(true),
          },
          { type: "separator" },
          {
            label: project()
              ? tr("导入 cURL / OpenAPI / Postman / Apifox / MCP", "Import cURL / OpenAPI / Postman / Apifox / MCP")
              : tr("导入 cURL", "Import cURL"),
            onSelect: () => openImportModal("collections", "curl"),
          },
          {
            label: tr("导出文档 (Markdown / OpenAPI 3.1 / HTML / Apifox)", "Export Docs (Markdown / OpenAPI 3.1 / HTML / Apifox)"),
            disabled: !project(),
            onSelect: openExportModal,
          },
        ],
      },
      {
        label: tr("编辑", "Edit"),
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
        label: tr("视图", "View"),
        submenu: [
          { label: tr("返回首页", "Home"), disabled: isHome(), onSelect: showHome },
          { type: "separator" },
          {
            label: tr("🔀 融合模式", "Blended Mode"),
            shortcut: sc("modeBlended"),
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "blended");
            },
          },
          {
            label: tr("◫ 分屏对照模式", "Split Mode"),
            shortcut: sc("modeSplit"),
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "split");
            },
          },
          {
            label: tr("⚡ 纯调试模式", "Pure Debug Mode"),
            shortcut: sc("modeDebug"),
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "debug");
            },
          },
          {
            label: tr("📖 纯文档模式", "Pure Doc Mode"),
            shortcut: sc("modeDoc"),
            onSelect: () => {
              const cur = activeTab();
              if (cur) setTabMode(cur.id, "doc");
            },
          },
          { type: "separator" },
          {
            label: tr("命令面板", "Command Palette"),
            shortcut: sc("commandPalette"),
            onSelect: () => commandOpen.update((v) => !v),
          },
          {
            label: tr("展开 / 收起底部控制台", "Toggle Bottom Console"),
            disabled: isHome(),
            shortcut: sc("toggleDrawer"),
            onSelect: () => bottomDrawerOpen.update((v) => !v),
          },
        ],
      },
    ]);
  });

  // Bind Global Desktop Keyboard Shortcuts dynamically from GlobalSettings
  effect(() => {
    const shortcuts = globalSettings().shortcuts;
    const handlers: [ShortcutActionId, () => void][] = [
      ["commandPalette", () => commandOpen.update((v) => !v)],
      ["openSettings", () => settingsModalOpen.update((v) => !v)],
      [
        "sendRequest",
        () => {
          const cur = activeTab();
          if (cur) void executeActiveAction(cur.id);
        },
      ],
      [
        "modeBlended",
        () => {
          const cur = activeTab();
          if (cur) setTabMode(cur.id, "blended");
        },
      ],
      [
        "modeSplit",
        () => {
          const cur = activeTab();
          if (cur) setTabMode(cur.id, "split");
        },
      ],
      [
        "modeDebug",
        () => {
          const cur = activeTab();
          if (cur) setTabMode(cur.id, "debug");
        },
      ],
      [
        "modeDoc",
        () => {
          const cur = activeTab();
          if (cur) setTabMode(cur.id, "doc");
        },
      ],
      ["saveActive", saveActiveTab],
      [
        "syncSpec",
        () => {
          const cur = activeTab();
          if (cur) openSpecSyncPreview(cur.id);
        },
      ],
      ["newScratchpad", () => scratchpadModalOpen.set(true)],
      ["progressiveClose", () => handleProgressiveClose()],
      [
        "newEndpoint",
        () => (project() ? newEndpointModalOpen.set(true) : openProjectHub("open")),
      ],
      [
        "openEnvManager",
        () => (project() ? envModalOpen.update((v) => !v) : openProjectHub("open")),
      ],
      ["openDiff", () => openResponseDiffWithHistory()],
      ["reloadProject", () => void checkExternalProjectChanges(true)],
      [
        "toggleDrawer",
        () => {
          if (!isHome()) bottomDrawerOpen.update((v) => !v);
        },
      ],
      ["toggleSplitTab", () => toggleSplitRightTab()],
    ];

    const unbinders: (() => void)[] = [];
    for (const [id, fn] of handlers) {
      const stroke = resolveShortcut(shortcuts, id);
      try {
        unbinders.push(keymap.bind(stroke, fn));
      } catch {
        // Ignore invalid or OS-reserved bindings safely.
      }
    }
    return () => {
      for (const unbind of unbinders) unbind();
    };
  });

  return (
    <View class="flex-1 flex-col bg-background">
      {/* Integrated Frameless Desktop Title Bar */}
      <AppTitleBar />

      <WorkspaceContent />

      <DiffModal />
      <NewScratchpadModal />
      <SettingsModal />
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
