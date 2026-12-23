import { colorScheme, computed, Scroll, signal, Text, token, View, windowSize } from "nsh";
import { Button, Dialog, TitleBar, Tooltip } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { tr } from "../i18n";
import { updates } from "../state/updates";
import { formatKeystroke, resolveShortcut } from "../state/shortcuts";
import {
  activeEnvId,
  activeEnvironment,
  checkExternalProjectChanges,
  commandOpen,
  envModalOpen,
  globalSettings,
  hasScratchpads,
  isHome,
  openGlobalSettings,
  openImportModal,
  openProjectHub,
  openProjectSettingsTab,
  openProjects,
  project,
  requestCloseProject,
  scratchpadModalOpen,
  showHome,
  showScratchpads,
  switchEnvironment,
  switchProject,
  toggleTheme,
  unopenedRecentProjects,
} from "../state/store";
import { TitleIcon, type TitleIconName } from "./TitleIcon";

// Give the built-in environment colors enough contrast at icon size.
export function environmentInk(color: string) {
  const dark = colorScheme() === "dark";
  switch (color.toLowerCase()) {
    case "#22c55e": return dark ? "#40d69a" : "#10855e";
    case "#f59e0b": return dark ? "#ffc266" : "#b26907";
    case "#ef4444": return dark ? "#ff919c" : "#c9343c";
    default: return color || (dark ? "#afbed1" : "#57687e");
  }
}

function ToolButton(props: {
  id: string;
  label: string;
  icon: TitleIconName;
  tint?: string;
  selected?: boolean;
  badge?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      testID={props.id}
      accessibilityLabel={props.label}
      selected={props.selected}
      tooltip={
        <Tooltip placement="bottom" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
          <Text class="text-xs text-popover-foreground">{props.label}</Text>
        </Tooltip>
      }
      onPress={props.onPress}
      class={
        props.tint
          ? "group h-[25px] w-[26px] items-center justify-center rounded-md focus-visible:bg-accent shrink-0"
          : "h-7 w-7 items-center justify-center rounded-md hover:bg-accent selected:bg-accent focus-visible:bg-accent shrink-0"
      }
    >
      <If when={props.tint}>
        <View
          class="absolute inset-0 rounded-md opacity-[0.09] group-hover:opacity-[0.19] pointer-events-none"
          style={{ backgroundColor: props.tint }}
        />
      </If>
      <TitleIcon name={props.icon} size={props.tint ? 15 : 16} color={props.selected ? token("primary") : props.tint} />
      <If when={props.badge}>
        <View class="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary pointer-events-none" />
      </If>
    </Button>
  );
}

export function StatusDot(props: { color?: string }) {
  return (
    <View class="w-[13px] h-[13px] items-center justify-center shrink-0">
      <View
        class="absolute inset-0 rounded-full opacity-[0.14]"
        style={{ backgroundColor: props.color || "#64748b" }}
      />
      <View class="w-[7px] h-[7px] rounded-full" style={{ backgroundColor: props.color || "#64748b" }} />
    </View>
  );
}

export function AppTitleBar() {
  const menu = signal<"projects" | "environments" | null>(null);
  const close = () => menu.set(null);
  const openHub = () => {
    close();
    openProjectHub("open");
  };

  // TitleBar already reserves the platform's window controls. Subtract the
  // actual left inset from half of the free width to center on the window.
  const searchWidth = computed(() => Math.min(408, Math.max(228, windowSize().width - 728)));
  const leftWidth = computed(() => (windowSize().width - searchWidth()) / 2 - titleBar().left);
  const compact = computed(() => windowSize().width <= 1080);
  const projectLabel = computed(() =>
    project()?.name || (isHome() ? tr("首页", "Home") : tr("速调请求", "Scratchpad")),
  );
  const envLabel = computed(() =>
    activeEnvironment()?.name || activeEnvId() || tr("无环境", "No Env"),
  );
  const envInk = computed(() => environmentInk(activeEnvironment()?.color ?? ""));
  const production = computed(() => /^(prod|production)$/i.test(activeEnvId()));

  return (
    <TitleBar class="h-11 bg-[#f8f9fb] dark:bg-[#111925] border-b border-border/60 items-center">
      <View class="flex-row items-center pl-2 pr-2 min-w-0 shrink-0" style={{ width: leftWidth() }}>
        <ToolButton
          id="home-btn"
          icon="home"
          label={tr("首页", "Home")}
          selected={isHome()}
          onPress={showHome}
        />
        <View class="flex-row items-center min-w-0 shrink ml-1 pl-0.5 rounded-lg hover:bg-accent/40">
          <ToolButton
            id="project-hub-btn"
            icon="folder"
            tint={token("primary")}
            label={tr("项目管理", "Projects")}
            onPress={openHub}
          />
          <Button
            testID="project-switcher"
            accessibilityLabel={`${tr("切换项目", "Switch project")}，${projectLabel()}`}
            hasPopup={true}
            expanded={menu() === "projects"}
            selected={menu() === "projects"}
            onPress={() => menu.set("projects")}
            class="h-[30px] pl-[7px] pr-1.5 flex-row items-center gap-1.5 rounded-md hover:bg-accent selected:bg-accent focus-visible:bg-accent min-w-0 shrink"
          >
            <Text class="font-semibold text-foreground line-clamp-1 min-w-0 shrink" style={{ fontSize: compact() ? 12 : 13 }}>
              {projectLabel()}
            </Text>
            <TitleIcon name="chevron" size={13} />
          </Button>
        </View>
        <If when={project()}>
          <ToolButton
            id="reload-project-btn"
            icon="reload"
            label={tr("重新加载项目", "Reload Project")}
            onPress={() => void checkExternalProjectChanges(true)}
          />
        </If>
      </View>

      <Button
        testID="command-palette-trigger"
        accessibilityLabel={tr("全局搜索与命令面板", "Search & Command Palette")}
        onPress={() => commandOpen.set(true)}
        style={{ width: searchWidth() }}
        class="h-7 pl-[9px] pr-1.5 flex-row items-center gap-2 rounded-[7px] bg-[#eef1f5] dark:bg-[#0a111d] border border-[#e5eaf0] dark:border-[#27374c] hover:border-primary/60 focus-visible:border-primary shrink-0"
      >
        <TitleIcon name="search" size={14} />
        <Text class="text-xs text-muted-foreground flex-1 min-w-0 line-clamp-1">
          {!project()
            ? tr("搜索项目、粘贴 cURL 或运行命令…", "Search projects, paste cURL, or run commands…")
            : searchWidth() >= 348
              ? tr("搜索接口、切换环境、粘贴 cURL 或调用 MCP...", "Search endpoints, switch env, paste cURL, or call MCP...")
              : tr("搜索接口、项目或运行命令…", "Search endpoints, projects, or commands…")}
        </Text>
        <Text class="px-1 text-[11px] text-muted-foreground font-medium shrink-0">
          {formatKeystroke(resolveShortcut(globalSettings().shortcuts, "commandPalette"))}
        </Text>
      </Button>

      <View class="flex-row flex-1 min-w-0 items-center justify-end gap-1 pl-2.5 pr-3">
        <If when={project()} else={
          <Button
            testID="quick-request-btn"
            onPress={() => scratchpadModalOpen.set(true)}
            class="h-7 px-2 flex-row gap-1.5 rounded-md items-center hover:bg-accent focus-visible:bg-accent"
          >
            <TitleIcon name="quick" size={15} />
            <Text class="text-xs font-medium text-foreground">{tr("速调请求", "Scratchpad")}</Text>
          </Button>
        }>
          <View class="flex-row items-center min-w-0 shrink pl-0.5 rounded-lg hover:bg-accent/40">
            <ToolButton
              id="env-manager-btn"
              icon="key"
              tint={envInk()}
              label={tr("环境与密钥", "Environments & Secrets")}
              onPress={() => envModalOpen.set(true)}
            />
            <Button
              testID="env-switcher"
              accessibilityLabel={`${tr("切换环境", "Switch environment")}，${envLabel()}`}
              hasPopup={true}
              expanded={menu() === "environments"}
              selected={menu() === "environments"}
              onPress={() => menu.set("environments")}
              class="h-[30px] pl-[7px] pr-[3px] flex-row items-center gap-1.5 rounded-md hover:bg-accent selected:bg-accent focus-visible:bg-accent min-w-0 shrink"
            >
              <Text
                class="font-medium text-foreground line-clamp-1 min-w-0 shrink"
                style={{ fontSize: compact() ? 12 : 13, color: production() ? envInk() : undefined }}
              >
                {envLabel()}
              </Text>
              <TitleIcon name="chevron" size={13} />
            </Button>
          </View>
        </If>
        <View class="h-[15px] w-px mx-[7px] bg-[#d7dde6] dark:bg-[#344153] shrink-0" />
        <ToolButton
          id="import-btn"
          icon="transfer"
          label={project() ? tr("导入 / 导出", "Import / Export") : tr("导入 cURL", "Import cURL")}
          onPress={() => openImportModal("collections", "curl")}
        />
        <ToolButton
          id="theme-toggle-btn"
          icon={colorScheme() === "dark" ? "sun" : "moon"}
          label={colorScheme() === "dark" ? tr("切换浅色主题", "Switch to Light") : tr("切换深色主题", "Switch to Dark")}
          onPress={toggleTheme}
        />
        <ToolButton
          id="settings-btn"
          icon="settings"
          badge={updates.hasUpdate()}
          label={updates.hasUpdate() ? tr("全局设置 · 软件更新", "Settings · Software Update") : tr("全局设置", "Global Settings")}
          onPress={() => openGlobalSettings(updates.hasUpdate() ? "updates" : "proxy")}
        />
      </View>

      <Dialog
        open={menu() === "projects"}
        animation="fade"
        onOpenChange={(e) => { if (!e.open) close(); }}
        backdropClass="bg-transparent"
        class="w-full h-full items-start justify-start"
        style={{ pointerEvents: "box-none", paddingTop: 42, paddingLeft: titleBar().left + 8 + 28 + 4 }}
      >
        <View
          testID="project-switcher-popover"
          style={{ pointerEvents: "auto" }}
          class="w-[344px] bg-popover border border-border/70 rounded-xl shadow-xl p-1.5 gap-1"
        >
          <Button
            testID="switch-home"
            onPress={() => { close(); showHome(); }}
            class="px-2 h-8 rounded-md hover:bg-accent flex-row items-center gap-2"
          >
            <TitleIcon name="home" />
            <Text class="text-xs font-medium text-foreground flex-1">{tr("首页", "Home")}</Text>
            <If when={isHome()}><TitleIcon name="check" /></If>
          </Button>
          <If when={hasScratchpads()}>
            <Button
              testID="switch-scratchpads"
              onPress={() => { close(); showScratchpads(); }}
              class="px-2 h-8 rounded-md hover:bg-accent flex-row items-center gap-2"
            >
              <TitleIcon name="quick" />
              <Text class="text-xs font-medium text-foreground flex-1">{tr("速调请求", "Scratchpad")}</Text>
              <If when={!project() && !isHome()}><TitleIcon name="check" /></If>
            </Button>
          </If>
          <Scroll class="max-h-[380px]">
            <If when={openProjects().length > 0}>
              <Text class="px-2 py-1.5 text-[11px] text-muted-foreground">
                {tr(`已打开 (${openProjects().length})`, `Open (${openProjects().length})`)}
              </Text>
              <Each of={openProjects()} key={(p) => p.rootPath ?? ""}>
                {(item, index) => {
                  const selected = () => item().rootPath === project()?.rootPath;
                  return (
                    <View class={selected() ? "flex-row items-center rounded-lg bg-primary/10" : "flex-row items-center"}>
                      <Button
                        testID={`switch-project-${index()}`}
                        onPress={() => { close(); void switchProject(item().rootPath!); }}
                        class="flex-1 min-w-0 flex-row items-center gap-2 p-2 rounded-md hover:bg-accent/60"
                      >
                        <View class="flex-1 min-w-0 gap-0.5">
                          <Text class={selected() ? "text-xs font-semibold text-primary line-clamp-1" : "text-xs font-medium text-foreground line-clamp-1"}>
                            {item().name}
                          </Text>
                          <Text class="text-[11px] text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>{item().rootPath}</Text>
                        </View>
                        <If when={selected()}><TitleIcon name="check" /></If>
                      </Button>
                      <ToolButton
                        id={`close-project-${index()}`}
                        icon="close"
                        label={tr(`关闭项目「${item().name}」`, `Close project "${item().name}"`)}
                        onPress={() => { close(); requestCloseProject(item().rootPath!); }}
                      />
                    </View>
                  );
                }}
              </Each>
            </If>
            <If when={unopenedRecentProjects().length > 0}>
              <Text class="px-2 py-1.5 text-[11px] text-muted-foreground">{tr("最近打开", "Recent")}</Text>
              <Each of={unopenedRecentProjects().slice(0, 5)} key={(p) => p.rootPath ?? ""}>
                {(item, index) => (
                  <Button
                    testID={`recent-project-${index()}`}
                    onPress={() => { close(); void switchProject(item().rootPath!); }}
                    class="px-2 py-1.5 rounded-md hover:bg-accent items-start gap-0.5"
                  >
                    <Text class="text-xs font-medium text-foreground line-clamp-1">{item().name}</Text>
                    <Text class="text-[11px] text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>{item().rootPath}</Text>
                  </Button>
                )}
              </Each>
            </If>
          </Scroll>
          <View class="bg-border/60 h-px mx-1" />
          <If when={Boolean(project())}>
            <Button
              testID="popover-project-settings-btn"
              onPress={() => {
                close();
                openProjectSettingsTab();
              }}
              class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2"
            >
              <TitleIcon name="sliders" />
              <Text class="text-xs font-medium text-foreground">
                {tr("项目设置", "Project Settings")}
              </Text>
            </Button>
          </If>
          <Button testID="open-another-project" onPress={openHub} class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2">
            <TitleIcon name="plus" />
            <Text class="text-xs font-medium text-foreground">
              {tr("打开或新建项目…", "Open or Create Project…")}
            </Text>
          </Button>
        </View>
      </Dialog>

      <Dialog
        open={menu() === "environments"}
        animation="fade"
        onOpenChange={(e) => { if (!e.open) close(); }}
        backdropClass="bg-transparent"
        class="w-full h-full items-end justify-start"
        style={{ pointerEvents: "box-none", paddingTop: 42, paddingRight: titleBar().right + 127 }}
      >
        <View
          testID="env-switcher-popover"
          style={{ pointerEvents: "auto" }}
          class="w-60 bg-popover border border-border/70 rounded-xl shadow-xl p-1.5"
        >
          <Scroll class="max-h-[380px]">
            <Each of={project()?.environments ?? []} key={(env) => env.id ?? ""}>
              {(env) => (
                <Button
                  testID={`switch-env-${env().id}`}
                  onPress={() => {
                    const target = env().id;
                    close();
                    if (target && target !== activeEnvId()) void switchEnvironment(target);
                  }}
                  selected={env().id === activeEnvId()}
                  class="px-2 h-9 rounded-md hover:bg-accent selected:bg-primary/10 flex-row items-center gap-2"
                >
                  <StatusDot color={env().color} />
                  <Text class="text-xs font-medium text-foreground min-w-0 flex-1 line-clamp-1">{env().name || env().id}</Text>
                  <If when={env().id === activeEnvId()}><TitleIcon name="check" /></If>
                </Button>
              )}
            </Each>
          </Scroll>
          <View class="h-px bg-border/60 mx-1 my-1" />
          <Button
            onPress={() => { close(); envModalOpen.set(true); }}
            class="h-8 px-2 flex-row gap-2 items-center rounded-md hover:bg-accent"
          >
            <TitleIcon name="key" />
            <Text class="text-xs font-medium text-foreground">
              {tr("管理环境与密钥…", "Manage Environments & Secrets…")}
            </Text>
          </Button>
        </View>
      </Dialog>
    </TitleBar>
  );
}
