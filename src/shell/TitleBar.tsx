//! Integrated frameless Desktop TitleBar:
//! Brand badge, Project switcher popover, centered ⌘K Command Palette trigger,
//! Multi-Service Environment switcher popover + Secrets modal button, and Theme toggle.

import { signal, Text, View } from "nsh";
import { Button, Dialog, TitleBar } from "nsh/base";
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
  const projectMenuOpen = signal(false);
  const envMenuOpen = signal(false);

  return (
    <TitleBar class="h-11 bg-sidebar border-b border-border items-center">
      <View class="flex-1 flex-row items-center justify-between px-3 gap-2.5 min-w-0">
        {/* Left: Brand + Project Switcher + Hub + Git Reload */}
        <View class="flex-row items-center gap-2 shrink-0">
          <View class="px-2 py-0.5 rounded bg-primary items-center justify-center shrink-0">
            <Text class="text-[11px] font-bold text-primary-foreground tracking-wide">
              WIREDECK
            </Text>
          </View>

          <Button
            testID="project-switcher"
            onPress={() => {
              envMenuOpen.set(false);
              projectMenuOpen.update((v) => !v);
            }}
            class="h-7 px-2.5 flex-row items-center gap-1.5 rounded bg-card border border-border hover:bg-accent shrink-0"
          >
            <Text class="text-xs font-semibold text-foreground line-clamp-1">
              {project()?.name ?? "未打开项目"}
            </Text>
            <Text class="text-xs text-muted-foreground shrink-0">▾</Text>
          </Button>

          <Button
            testID="project-hub-btn"
            onPress={() => {
              archiveModalTabId.set(null);
              projectHubOpen.set(true);
            }}
            class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">项目管理</Text>
          </Button>

          <Button
            testID="reload-project-btn"
            onPress={() => void checkExternalProjectChanges(true)}
            class="h-7 w-7 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">↻</Text>
          </Button>
        </View>

        {/* Center: ⌘K Command Palette Trigger */}
        <Button
          testID="command-palette-trigger"
          onPress={() => commandOpen.set(true)}
          class="flex-1 min-w-36 max-w-md h-7 px-3 flex-row items-center justify-between gap-2 rounded-md bg-background/80 border border-border hover:border-primary/60 hover:bg-card"
        >
          <Text class="text-xs text-muted-foreground flex-1 min-w-0 line-clamp-1">
            搜索接口、切换环境、粘贴 cURL 或调用 MCP...
          </Text>
          <View class="px-1.5 py-0.5 rounded bg-muted border border-border shrink-0">
            <Text class="text-[10px] font-mono text-muted-foreground">⌘K</Text>
          </View>
        </Button>

        {/* Right: Multi-Service Environment Switcher + Import + Theme */}
        <View class="flex-row items-center gap-2 shrink-0">
          <Button
            testID="env-switcher"
            disabled={!project()}
            onPress={() => {
              if (!project()) return;
              projectMenuOpen.set(false);
              envMenuOpen.update((v) => !v);
            }}
            class="h-7 px-2.5 flex-row items-center gap-1.5 rounded bg-card border border-border hover:bg-accent disabled:opacity-50 shrink-0"
          >
            <View
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                backgroundColor: project()
                  ? activeEnvironment()?.color || "#3b82f6"
                  : "#64748b",
              }}
              class="shrink-0"
            />
            <Text class="text-xs font-medium text-foreground">
              {project() ? (activeEnvironment()?.name ?? activeEnvId()) : "无环境"}
            </Text>
            <Text class="text-xs text-muted-foreground shrink-0">▾</Text>
          </Button>

          <Button
            testID="env-manager-btn"
            onPress={() => envModalOpen.set(true)}
            class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">环境与密钥</Text>
          </Button>

          <Button
            testID="import-btn"
            onPress={() => {
              importModalTab.set("curl");
              importModalOpen.set(true);
            }}
            class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">导入 / 导出</Text>
          </Button>

          <Button
            testID="theme-toggle-btn"
            onPress={toggleTheme}
            class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">
              {appAppearance() === "dark" ? "☀ 浅色" : "🌙 深色"}
            </Text>
          </Button>
        </View>
      </View>

      {/* Project Switcher Flush Popover (avoids macOS hidden TitleBar +44px Select offset) */}
      <Dialog
        open={projectMenuOpen()}
        animation="fade"
        onOpenChange={(e) => {
          if (!e.open) projectMenuOpen.set(false);
        }}
        backdropClass="bg-transparent"
        class="w-full h-full items-start justify-start"
        style={{ pointerEvents: "box-none", paddingTop: 42, paddingLeft: 162 }}
      >
        <View
          testID="project-switcher-popover"
          style={{ pointerEvents: "auto" }}
          class="w-[400px] max-w-[90%] bg-popover border border-border rounded-lg shadow-2xl p-1 gap-0.5"
        >
          <Each of={recentProjects()} key={(rp) => rp.rootPath ?? ""}>
            {(rp) => {
              const isCurrent = () => rp().rootPath === project()?.rootPath;
              return (
                <Button
                  onPress={() => {
                    const target = rp().rootPath;
                    projectMenuOpen.set(false);
                    if (target && target !== project()?.rootPath) {
                      void switchProject(target);
                    }
                  }}
                  class={
                    isCurrent()
                      ? "px-2.5 py-2 rounded-md bg-primary/15 hover:bg-primary/20 flex-row items-center justify-between gap-3"
                      : "px-2.5 py-2 rounded-md hover:bg-accent flex-row items-center justify-between gap-3"
                  }
                >
                  <View class="flex-col gap-0.5 flex-1 min-w-0">
                    <Text
                      class={
                        isCurrent()
                          ? "text-xs font-semibold text-primary line-clamp-1"
                          : "text-xs font-medium text-popover-foreground line-clamp-1"
                      }
                    >
                      {rp().name ?? "Project"}
                    </Text>
                    <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
                      {rp().rootPath ?? ""}
                    </Text>
                  </View>
                  <If when={isCurrent()}>
                    <Text class="text-xs font-bold text-primary shrink-0">✓</Text>
                  </If>
                </Button>
              );
            }}
          </Each>
        </View>
      </Dialog>

      {/* Environment Switcher Flush Popover */}
      <Dialog
        open={envMenuOpen()}
        animation="fade"
        onOpenChange={(e) => {
          if (!e.open) envMenuOpen.set(false);
        }}
        backdropClass="bg-transparent"
        class="w-full h-full items-end justify-start"
        style={{ pointerEvents: "box-none", paddingTop: 42, paddingRight: 258 }}
      >
        <View
          testID="env-switcher-popover"
          style={{ pointerEvents: "auto" }}
          class="w-64 bg-popover border border-border rounded-lg shadow-2xl p-1 gap-0.5"
        >
          <Each of={project()?.environments ?? []} key={(env) => env.id ?? ""}>
            {(env) => {
              const isCurrent = () => env().id === activeEnvId();
              return (
                <Button
                  onPress={() => {
                    const target = env().id;
                    envMenuOpen.set(false);
                    if (target) void switchEnvironment(target);
                  }}
                  class={
                    isCurrent()
                      ? "px-2.5 py-1.5 rounded-md bg-primary/15 hover:bg-primary/20 flex-row items-center justify-between gap-3"
                      : "px-2.5 py-1.5 rounded-md hover:bg-accent flex-row items-center justify-between gap-3"
                  }
                >
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: env().color || "#3b82f6",
                      }}
                      class="shrink-0"
                    />
                    <Text
                      class={
                        isCurrent()
                          ? "text-xs font-semibold text-primary shrink-0"
                          : "text-xs font-medium text-popover-foreground shrink-0"
                      }
                    >
                      {env().name ?? env().id ?? ""}
                    </Text>
                    <Text class="text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1">
                      {env().id ?? ""}
                    </Text>
                  </View>
                  <If when={isCurrent()}>
                    <Text class="text-xs font-bold text-primary shrink-0">✓</Text>
                  </If>
                </Button>
              );
            }}
          </Each>
        </View>
      </Dialog>
    </TitleBar>
  );
}
