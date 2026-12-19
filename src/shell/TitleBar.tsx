//! Integrated frameless Desktop TitleBar:
//! Brand badge, Project switcher, centered ⌘K Command Palette trigger,
//! Multi-Service Environment switcher + Secrets modal button, and Theme toggle.

import { Text, View } from "nsh";
import { Button, Select, TitleBar } from "nsh/base";
import {
  activeEnvId,
  activeEnvironment,
  appAppearance,
  archiveModalTabId,
  checkExternalProjectChanges,
  commandOpen,
  envModalOpen,
  importModalOpen,
  importModalTab,
  project,
  projectHubOpen,
  recentProjects,
  switchEnvironment,
  switchProject,
  toggleTheme,
} from "../state/store";

export function AppTitleBar() {
  return (
    <TitleBar class="h-11 bg-sidebar border-b border-border items-center">
      <View class="flex-1 flex-row items-center justify-between px-3 gap-3">
        {/* Left: Brand + Project Switcher */}
        <View class="flex-row items-center gap-2">
          <View class="px-2 py-0.5 rounded bg-primary items-center justify-center">
            <Text class="text-[11px] font-bold text-primary-foreground tracking-wide">
              WIREDECK
            </Text>
          </View>

          <Select
            testID="project-switcher"
            value={project()?.rootPath ?? null}
            items={recentProjects().map((rp) => ({
              value: rp.rootPath ?? "",
              title: rp.name ?? rp.rootPath ?? "Project",
            }))}
            onChange={(e) => {
              if (e.value && e.value !== project()?.rootPath) {
                void switchProject(e.value);
              }
            }}
            trigger={
              <View class="h-7 px-2.5 flex-row items-center gap-1.5 rounded bg-card border border-border hover:bg-accent">
                <Text class="text-xs font-semibold text-foreground">
                  {project()?.name ?? "加载项目中..."}
                </Text>
                <Text class="text-[10px] text-muted-foreground">▾</Text>
              </View>
            }
            popupClass="bg-popover border border-border rounded-md shadow-lg py-1 min-w-56"
            listClass="max-h-64"
            itemClass="px-3 py-1.5 text-xs text-popover-foreground focus:bg-accent selected:font-semibold"
          />

          <Button
            testID="project-hub-btn"
            onPress={() => {
              archiveModalTabId.set(null);
              projectHubOpen.set(true);
            }}
            class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">项目管理</Text>
          </Button>

          <Button
            testID="reload-project-btn"
            onPress={() => void checkExternalProjectChanges(true)}
            class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">↻</Text>
          </Button>
        </View>

        {/* Center: ⌘K Command Palette Trigger */}
        <Button
          testID="command-palette-trigger"
          onPress={() => commandOpen.set(true)}
          class="flex-1 max-w-md h-7 px-3 flex-row items-center justify-between rounded-md bg-background/80 border border-border hover:border-primary/60"
        >
          <Text class="text-xs text-muted-foreground">
            搜索接口、切换环境、粘贴 cURL 或调用 MCP...
          </Text>
          <View class="px-1.5 py-0.5 rounded bg-muted border border-border">
            <Text class="text-[10px] font-mono text-muted-foreground">⌘K</Text>
          </View>
        </Button>

        {/* Right: Multi-Service Environment Switcher + Import + Theme */}
        <View class="flex-row items-center gap-2">
          <Select
            testID="env-switcher"
            value={activeEnvId()}
            items={(project()?.environments ?? []).map((env) => ({
              value: env.id ?? "",
              title: env.name ?? env.id ?? "",
            }))}
            onChange={(e) => {
              if (e.value) void switchEnvironment(e.value);
            }}
            trigger={
              <View class="h-7 px-2.5 flex-row items-center gap-1.5 rounded bg-card border border-border hover:bg-accent">
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: activeEnvironment()?.color || "#3b82f6",
                  }}
                />
                <Text class="text-xs font-medium text-foreground">
                  {activeEnvironment()?.name ?? activeEnvId()}
                </Text>
                <Text class="text-[10px] text-muted-foreground">▾</Text>
              </View>
            }
            popupClass="bg-popover border border-border rounded-md shadow-lg py-1 min-w-48"
            listClass="max-h-64"
            itemClass="px-3 py-1.5 text-xs text-popover-foreground focus:bg-accent selected:text-primary"
          />

          <Button
            testID="env-manager-btn"
            onPress={() => envModalOpen.set(true)}
            class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">环境与密钥</Text>
          </Button>

          <Button
            testID="import-btn"
            onPress={() => {
              importModalTab.set("curl");
              importModalOpen.set(true);
            }}
            class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">导入 / 导出</Text>
          </Button>

          <Button
            testID="theme-toggle-btn"
            onPress={toggleTheme}
            class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">
              {appAppearance() === "dark" ? "☀" : "🌙"}
            </Text>
          </Button>
        </View>
      </View>
    </TitleBar>
  );
}
