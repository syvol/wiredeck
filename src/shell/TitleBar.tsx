import { computed, platform, Scroll, signal, Text, token, View, windowSize } from "nsh";
import { Button, Popover, TitleBar, Tooltip } from "nsh/base";
import { Menu } from "nsh/desktop";
import { tr } from "../i18n";
import { formatKeystroke, resolveShortcut } from "../state/shortcuts";
import {
  checkExternalProjectChanges,
  commandOpen,
  currentWindowSession,
  globalSettings,
  hasScratchpads,
  isHome,
  moveProjectToMainWindow,
  moveProjectToNewWindow,
  openGlobalSettings,
  openNewWindow,
  openProjectHub,
  openProjectInNewWindow,
  openProjectSettingsTab,
  openProjects,
  project,
  requestCloseProject,
  runInWindow,
  scratchpadModalOpen,
  showHome,
  showScratchpads,
  switchProject,
  unopenedRecentProjects,
  workspaceKey,
} from "../state/store";
import { updates } from "../state/updates";
import { createTabStrip } from "./tabStrip";
import { TitleIcon, type TitleIconName } from "./TitleIcon";

function ToolButton(props: {
  id: string;
  label: string;
  icon: TitleIconName;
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
      class="h-7 w-7 items-center justify-center rounded-md hover:bg-accent selected:bg-accent focus-visible:bg-accent shrink-0"
    >
      <TitleIcon name={props.icon} size={17} color={props.selected ? token("primary") : undefined} />
      <If when={props.badge}>
        <View class="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary pointer-events-none" />
      </If>
    </Button>
  );
}

function ProjectTabs() {
  const win = currentWindowSession();
  const strip = createTabStrip(workspaceKey);
  const compact = computed(() => windowSize().width < 1100);
  return (
    <Scroll
      testID="project-tabs"
      horizontal={true}
      scrollbar={false}
      onLayout={(e) => strip.width.set(e.bounds.size.width)}
      class="shrink min-w-0 h-8"
    >
      <View class="flex-row items-center h-8 gap-0.5">
        <Each of={openProjects()} key={(item) => item.rootPath!}>
          {(item, index) => {
            const path = item().rootPath!;
            const selected = () => path === workspaceKey();
            const tabRef = strip.track(path);
            return (
              <View
                ref={tabRef}
                onContextMenu={(ev) => {
                  void Menu.popup(
                    [
                      {
                        label: tr("在新窗口打开", "Open in new window"),
                        onSelect: () => runInWindow(win, () => void openProjectInNewWindow(path)),
                      },
                      {
                        label: tr("移至新窗口", "Move to new window"),
                        onSelect: () => runInWindow(win, () => moveProjectToNewWindow(path, win)),
                      },
                      ...(!win.isMain
                        ? [
                            {
                              label: tr("移至主窗口", "Move to main window"),
                              onSelect: () =>
                                runInWindow(win, () => moveProjectToMainWindow(path, win)),
                            },
                          ]
                        : []),
                      { type: "separator" },
                      {
                        label: tr("项目设置", "Project Settings"),
                        onSelect: () =>
                          runInWindow(win, () => {
                            void switchProject(path, win).then((ok) => {
                              if (ok) runInWindow(win, () => openProjectSettingsTab());
                            });
                          }),
                      },
                      {
                        label: tr("重新加载项目", "Reload Project"),
                        onSelect: () =>
                          runInWindow(win, () => {
                            void switchProject(path, win).then((ok) => {
                              if (ok) runInWindow(win, () => void checkExternalProjectChanges(true));
                            });
                          }),
                      },
                      { type: "separator" },
                      {
                        label: tr("关闭项目", "Close project"),
                        onSelect: () => runInWindow(win, () => requestCloseProject(path)),
                      },
                    ],
                    ev.pagePosition,
                  );
                }}
                class={selected()
                  ? "h-[30px] flex-row items-center rounded-md bg-accent border border-primary/25 pr-1 shrink-0"
                  : "group h-[30px] flex-row items-center rounded-md hover:bg-accent/60 border border-transparent pr-1 shrink-0"}
              >
                <Button
                  testID={`project-tab-${index()}`}
                  selected={selected()}
                  accessibilityLabel={`${item().name} · ${path}`}
                  onPress={() => { if (!selected()) void switchProject(path); }}
                  tooltip={
                    <Tooltip placement="bottom" class="max-w-[400px] bg-popover border border-border px-2 py-1 rounded-md shadow-md">
                      <Text class="text-xs text-popover-foreground">{item().name}</Text>
                      <Text class="text-[11px] text-muted-foreground">{path}</Text>
                    </Tooltip>
                  }
                  class={compact()
                    ? "h-7 flex-row items-center pl-1.5 pr-0.5 gap-1 rounded-md focus-visible:bg-accent"
                    : "h-7 flex-row items-center pl-2 pr-1 gap-1.5 rounded-md focus-visible:bg-accent"}
                >
                  <TitleIcon name="folder" size={15} color={selected() ? token("primary") : undefined} />
                  <Text
                    class={selected()
                      ? "font-medium text-primary max-w-[168px] line-clamp-1"
                      : "font-medium text-muted-foreground max-w-[168px] line-clamp-1"}
                    style={{ fontSize: compact() ? 12 : 13 }}
                  >
                    {item().name}
                  </Text>
                </Button>
                <Button
                  testID={selected() ? "close-active-project" : `close-project-tab-${index()}`}
                  accessibilityLabel={tr(`关闭项目「${item().name}」`, `Close project "${item().name}"`)}
                  onPress={() => requestCloseProject(path)}
                  class={selected()
                    ? "size-5 rounded items-center justify-center hover:bg-primary/10 focus-visible:bg-primary/10"
                    : "size-5 rounded items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-muted"}
                >
                  <TitleIcon name="close" size={13} color={selected() ? token("primary") : undefined} />
                </Button>
                <If when={!selected() && index() + 1 < openProjects().length && openProjects()[index() + 1]?.rootPath !== workspaceKey()}>
                  <View class="absolute right-0 h-3.5 w-px bg-border/70 group-hover:opacity-0 pointer-events-none" />
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    </Scroll>
  );
}

function ProjectMenu() {
  const win = currentWindowSession();
  const open = signal(false);
  const close = () => open.set(false);
  return (
    <Popover
      open={open()}
      onOpenChange={(e) => open.set(e.open)}
      placement="bottom"
      align="start"
      offset={7}
      popupClass="bg-popover border border-border/70 rounded-xl shadow-xl"
      trigger={
        <View
          testID="project-switcher"
          accessibilityLabel={tr("切换项目", "Switch project")}
          class="size-7 rounded-md items-center justify-center hover:bg-accent focus-visible:bg-accent"
        >
          <TitleIcon name="chevron" size={14} />
        </View>
      }
    >
      <View testID="project-switcher-popover" class="w-[344px] p-1.5 gap-1">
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
                      id={`move-project-window-${index()}`}
                      icon="externalWindow"
                      label={tr(`将「${item().name}」移至新窗口`, `Move "${item().name}" to new window`)}
                      onPress={() => { close(); runInWindow(win, () => moveProjectToNewWindow(item().rootPath!, win)); }}
                    />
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
                <View class="flex-row items-center">
                  <Button
                    testID={`recent-project-${index()}`}
                    onPress={() => { close(); void switchProject(item().rootPath!); }}
                    class="flex-1 min-w-0 px-2 py-1.5 rounded-md hover:bg-accent items-start gap-0.5"
                  >
                    <Text class="text-xs font-medium text-foreground line-clamp-1">{item().name}</Text>
                    <Text class="text-[11px] text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>{item().rootPath}</Text>
                  </Button>
                  <ToolButton
                    id={`open-recent-window-${index()}`}
                    icon="externalWindow"
                    label={tr(`在新窗口打开「${item().name}」`, `Open "${item().name}" in new window`)}
                    onPress={() => { close(); void openProjectInNewWindow(item().rootPath!); }}
                  />
                </View>
              )}
            </Each>
          </If>
        </Scroll>
        <View class="bg-border/60 h-px mx-1" />
        <If when={Boolean(project())}>
          <Button
            testID="reload-project-btn"
            onPress={() => { close(); void checkExternalProjectChanges(true); }}
            class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2"
          >
            <TitleIcon name="reload" />
            <Text class="text-xs font-medium text-foreground">{tr("重新加载项目", "Reload Project")}</Text>
          </Button>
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
        <Button testID="open-another-project" onPress={() => { close(); openProjectHub("open"); }} class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2">
          <TitleIcon name="plus" />
          <Text class="text-xs font-medium text-foreground">
            {tr("打开或新建项目…", "Open or Create Project…")}
          </Text>
        </Button>
        <Button testID="new-window-btn" onPress={() => { close(); openNewWindow("home"); }} class="h-8 px-2 rounded-md hover:bg-accent flex-row items-center gap-2">
          <TitleIcon name="externalWindow" />
          <Text class="text-xs font-medium text-foreground">
            {tr("新建窗口", "New Window")}
          </Text>
        </Button>
      </View>
    </Popover>
  );
}

export function AppTitleBar() {
  const searchWidth = computed(() => Math.min(340, Math.max(218, Math.round(windowSize().width * 0.3) - 70)));
  return (
    <TitleBar class="h-11 bg-background border-b border-border/70 items-center">
      <View class="flex-1 flex-row items-center pl-2 pr-3 gap-1 min-w-0">
        <ToolButton
          id="home-btn"
          icon="home"
          label={tr("首页", "Home")}
          selected={isHome()}
          onPress={showHome}
        />
        <View class="h-4 w-px mx-1 bg-border shrink-0" />
        <If when={openProjects().length > 0}><ProjectTabs /></If>
        <View class="flex-row items-center shrink-0">
          <ProjectMenu />
          <View class="w-px h-3.5 bg-border/80 mx-0.5" />
          <ToolButton
            id="project-hub-btn"
            icon="plus"
            label={tr("打开或新建项目", "Open or Create Project")}
            onPress={() => openProjectHub("open")}
          />
        </View>
        <If when={!project()}>
          <Button
            testID="quick-request-btn"
            onPress={() => scratchpadModalOpen.set(true)}
            class="h-7 px-2 flex-row gap-1.5 rounded-md items-center hover:bg-accent focus-visible:bg-accent shrink-0"
          >
            <TitleIcon name="quick" size={15} />
            <Text class="text-xs font-medium text-foreground">{tr("速调请求", "Scratchpad")}</Text>
          </Button>
        </If>
        <View class="flex-1 min-w-0" />
        <If when={platform.os !== "macos"}>
          <ToolButton
            id="settings-btn"
            icon="settings"
            badge={updates.hasUpdate()}
            label={updates.hasUpdate() ? tr("全局设置 · 软件更新", "Settings · Software Update") : tr("全局设置", "Global Settings")}
            onPress={() => openGlobalSettings(updates.hasUpdate() ? "updates" : "proxy")}
          />
        </If>
        <Button
          testID="command-palette-trigger"
          accessibilityLabel={tr("全局搜索与命令面板", "Search & Command Palette")}
          onPress={() => commandOpen.set(true)}
          style={{ width: searchWidth() }}
          class="h-[30px] pl-2.5 pr-1.5 ml-1 flex-row items-center gap-2 rounded-md bg-card border border-border/80 hover:border-primary/60 focus-visible:border-primary shrink-0"
        >
          <TitleIcon name="search" size={15} />
          <Text class="text-xs text-muted-foreground flex-1 min-w-0 line-clamp-1">
            {project() ? tr("搜索接口或命令", "Search APIs or commands") : tr("搜索项目或命令", "Search projects or commands")}
          </Text>
          <Text class="px-1.5 py-0.5 text-[11px] text-muted-foreground font-medium shrink-0 bg-muted rounded">
            {formatKeystroke(resolveShortcut(globalSettings().shortcuts, "commandPalette"))}
          </Text>
        </Button>
      </View>
    </TitleBar>
  );
}
