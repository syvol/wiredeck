import { stat } from "fs/promises";
import { fileURLToPath } from "url";
import {
  Canvas,
  cleanup,
  colorScheme,
  computed,
  createAnimatedValue,
  Scroll,
  signal,
  Text,
  token,
  View,
  windowSize,
} from "nsh";
import { Button, Tooltip } from "nsh/base";
import { Menu } from "nsh/desktop";
import type { ProtocolKind } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { tr } from "../i18n";
import {
  currentWindowSession,
  hasScratchpads,
  knownProjectProtocols,
  lastProjectRoot,
  moveProjectToNewWindow,
  notify,
  openHomeImport,
  openProjectHub,
  openProjectInNewWindow,
  openScratchpadFromHome,
  openWorkspaceItems,
  requestCloseProject,
  runInWindow,
  scratchpadStreamCount,
  scratchpadTabsSummary,
  switchProject,
  unopenedRecentProjects,
  type HomeImportFormat,
} from "../state/store";
import { HomeActivity, compactScratchTarget, relativeTime } from "./HomeActivity";
import { HomeQuickStart } from "./HomeQuickStart";
import { StatusDot } from "./EnvironmentSwitcher";
import { TitleIcon, type TitleIconName } from "./TitleIcon";

const PROTOCOL_DOT: Record<ProtocolKind, string> = {
  http: "#22c55e",
  ws: "#0ea5e9",
  aisse: "#a855f7",
  mcp: "#ec4899",
  grpc: "#06b6d4",
};

function ProtocolDots(props: { kinds: ProtocolKind[] }) {
  return (
    <View class="flex-row items-center gap-1 shrink-0">
      <Each of={props.kinds} key={(k) => k}>
        {(kind) => (
          <View
            class="w-[6px] h-[6px] rounded-full opacity-80"
            style={{ backgroundColor: PROTOCOL_DOT[kind()] }}
          />
        )}
      </Each>
    </View>
  );
}

function LiveEqualizer(props: { count: number }) {
  const b1 = createAnimatedValue(4.2);
  const b2 = createAnimatedValue(4.2);
  const b3 = createAnimatedValue(4.2);

  void b1.keyframes([4.2, 12, 4.2], {
    duration: 1150,
    delay: 0,
    iterations: "infinite",
    easing: "easeInOut",
    frameRate: 30,
  });
  void b2.keyframes([4.2, 12, 4.2], {
    duration: 1150,
    delay: 200,
    iterations: "infinite",
    easing: "easeInOut",
    frameRate: 30,
  });
  void b3.keyframes([4.2, 12, 4.2], {
    duration: 1150,
    delay: 400,
    iterations: "infinite",
    easing: "easeInOut",
    frameRate: 30,
  });

  cleanup(() => {
    void b1.stop();
    void b2.stop();
    void b3.stop();
  });

  return (
    <View
      accessibilityLabel={tr(`${props.count} 个活跃连接`, `${props.count} active connection(s)`)}
      class="px-1 h-3 items-center justify-center shrink-0"
    >
      <Canvas
        class="shrink-0 pointer-events-none"
        style={{ width: 12, height: 12 }}
        draw={(ctx) => {
          ctx.fillStyle = colorScheme() === "dark" ? "#40d69a" : "#16a34a";
          ctx.beginPath();
          ctx.roundRect(1, b1.mul(-1).add(12), 2, b1, 1);
          ctx.roundRect(5, b2.mul(-1).add(12), 2, b2, 1);
          ctx.roundRect(9, b3.mul(-1).add(12), 2, b3, 1);
          ctx.fill();
        }}
      />
    </View>
  );
}

function EnvironmentBadge(props: { name: string; color?: string }) {
  return (
    <View class="max-w-[38%] rounded-md h-6 px-2 flex-row gap-1.5 items-center overflow-hidden">
      <View class="absolute inset-0 rounded-md opacity-[0.11]" style={{ backgroundColor: props.color ?? token("muted-foreground") }} />
      <StatusDot color={props.color} />
      <Text class="text-xs text-foreground font-medium shrink min-w-0 line-clamp-1">{props.name}</Text>
    </View>
  );
}

function ProjectCount(props: { count: number }) {
  return (
    <View class="px-1.5 min-w-5 h-5 items-center justify-center rounded-md bg-secondary">
      <Text class="text-[11px] font-medium text-muted-foreground">{props.count}</Text>
    </View>
  );
}

function Stat(props: { icon: TitleIconName; label: string; value: number }) {
  return (
    <View class="flex-row items-center gap-1.5">
      <TitleIcon name={props.icon} size={14} />
      <Text class="text-[13px] text-foreground font-semibold">{props.value}</Text>
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
    </View>
  );
}

function ActiveWorkspaces() {
  const win = currentWindowSession();
  const expanded = signal(false);
  const visible = computed(() => expanded() ? openWorkspaceItems() : openWorkspaceItems().slice(0, 2));
  return (
    <View testID="home-active" class="min-w-0 p-5 gap-3.5 bg-card rounded-2xl border border-border/60" style={{ flex: 1.25 }}>
      <View class="flex-row items-center gap-2 h-6">
        <TitleIcon name="layers" size={18} color={token("primary")} />
        <Text class="text-[15px] font-semibold text-foreground">{tr("活跃工作区", "Active Workspaces")}</Text>
        <ProjectCount count={openWorkspaceItems().length + Number(hasScratchpads())} />
        <View class="flex-1" />
        <If when={openWorkspaceItems().length > 2}>
          <Button onPress={() => expanded.update((v) => !v)} class="px-2 py-1 rounded hover:bg-accent">
            <Text class="text-xs text-primary">{expanded() ? tr("收起", "Show less") : tr("查看全部", "View all")}</Text>
          </Button>
        </If>
      </View>
      <Each of={visible()} key={(item) => item.rootPath}>
        {(item, index) => (
          <View
            onContextMenu={(ev) => {
              const path = item().rootPath;
              void Menu.popup(
                [
                  {
                    label: tr("移至新窗口", "Move to new window"),
                    onSelect: () => runInWindow(win, () => moveProjectToNewWindow(path, win)),
                  },
                  {
                    label: tr("在新窗口打开", "Open in new window"),
                    onSelect: () => runInWindow(win, () => void openProjectInNewWindow(path)),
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
            class="group rounded-xl bg-background border border-border/50 hover:border-primary/50"
          >
            <Button
              testID={`home-open-item-${index()}`}
              accessibilityLabel={tr(`切换到项目 ${item().name}`, `Switch to project ${item().name}`)}
              onPress={() => void switchProject(item().rootPath)}
              class="px-4 py-3.5 gap-3 rounded-xl focus-visible:bg-accent/50"
            >
              <View class="flex-row items-center gap-3 pr-14">
                <View class="size-10 rounded-xl items-center justify-center bg-primary/10 shrink-0">
                  <TitleIcon name="folder" size={22} color={token("primary")} />
                </View>
                <View class="flex-1 min-w-0 gap-1">
                  <Text class="text-sm font-semibold text-foreground line-clamp-1">{item().name}</Text>
                  <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
                    {item().rootPath}
                  </Text>
                </View>
                <If when={item().activeStreams > 0}>
                  <LiveEqualizer count={item().activeStreams} />
                </If>
                <If when={item().envName}>
                  <EnvironmentBadge name={item().envName} color={item().envColor} />
                </If>
              </View>
              <View class="flex-row items-center gap-4 pt-3 border-t border-border/50">
                <Stat icon="network" value={item().endpointCount} label={tr("接口", "APIs")} />
                <View class="h-3 w-px bg-border/70" />
                <Stat icon="box" value={item().schemaCount} label={tr("模型", "Models")} />
                <View class="h-3 w-px bg-border/70" />
                <Stat icon="tabs" value={item().tabCount} label={tr("标签页", "Tabs")} />
                <View class="flex-1" />
                <ProtocolDots kinds={item().protocols} />
              </View>
            </Button>
            <Button
              testID={`home-window-item-${index()}`}
              accessibilityLabel={tr(`将「${item().name}」移至新窗口`, `Move "${item().name}" to new window`)}
              tooltip={
                <Tooltip placement="top" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
                  <Text class="text-xs text-popover-foreground">{tr("移至新窗口", "Move to new window")}</Text>
                </Tooltip>
              }
              onPress={() => runInWindow(win, () => moveProjectToNewWindow(item().rootPath, win))}
              class="absolute top-[22px] right-9 size-6 rounded-md items-center justify-center opacity-50 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-accent"
            >
              <TitleIcon name="externalWindow" size={14} />
            </Button>
            <Button
              testID={`home-close-item-${index()}`}
              accessibilityLabel={tr(`关闭项目「${item().name}」`, `Close project "${item().name}"`)}
              tooltip={
                <Tooltip placement="top" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
                  <Text class="text-xs text-popover-foreground">{tr("关闭项目", "Close Project")}</Text>
                </Tooltip>
              }
              onPress={() => requestCloseProject(item().rootPath)}
              class="absolute top-[22px] right-2 size-6 rounded-md items-center justify-center opacity-50 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-destructive/15"
            >
              <TitleIcon name="close" size={14} />
            </Button>
          </View>
        )}
      </Each>
      <If when={hasScratchpads()}>
        <Button
          testID="home-scratchpads-row"
          onPress={() => openScratchpadFromHome()}
          class="flex-row items-center gap-2.5 px-3.5 py-3 rounded-xl bg-background border border-border/50 hover:border-primary/50 focus-visible:border-primary"
        >
          <TitleIcon name="quick" size={16} color={token("primary")} />
          <Text class="text-[13px] font-medium text-foreground">
            {tr("速调请求", "Scratchpads")} · {scratchpadTabsSummary().length}
          </Text>
          <Text class="text-xs font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1">
            {scratchpadTabsSummary().slice(-2).reverse().map(compactScratchTarget).join("  ·  ")}
          </Text>
          <If when={scratchpadStreamCount() > 0}><LiveEqualizer count={scratchpadStreamCount()} /></If>
          <TitleIcon name="arrowRight" size={15} />
        </Button>
      </If>
      <If when={!hasScratchpads() && !openWorkspaceItems().length}>
        <Button
          onPress={() => openProjectHub("create")}
          class="flex-1 min-h-[108px] rounded-xl gap-2 items-center justify-center bg-background hover:bg-accent/50 focus-visible:bg-accent"
        >
          <TitleIcon name="folderPlus" size={24} color={token("primary")} />
          <Text class="text-[13px] font-medium text-primary">{tr("新建工作区", "Create a workspace")}</Text>
        </Button>
      </If>
    </View>
  );
}

function RecentProjects(props: { now: number; dragging: boolean }) {
  const expanded = signal(false);
  const visible = computed(() => expanded() ? unopenedRecentProjects() : unopenedRecentProjects().slice(0, 3));
  const empty = () => !unopenedRecentProjects().length;
  return (
    <View testID="home-recent" class="flex-1 min-w-0 p-5 gap-3.5 bg-card rounded-2xl border border-border/60">
      <View class="flex-row items-center gap-2 h-6">
        <TitleIcon name="clock" size={17} color={token("primary")} />
        <Text class="text-[15px] font-semibold text-foreground">{tr("最近项目", "Recent Projects")}</Text>
        <ProjectCount count={unopenedRecentProjects().length} />
        <View class="flex-1" />
        <If when={unopenedRecentProjects().length > 3}>
          <Button onPress={() => expanded.update((v) => !v)} class="px-2 py-1 rounded hover:bg-accent">
            <Text class="text-xs text-primary">{expanded() ? tr("收起", "Show less") : tr("查看全部", "View all")}</Text>
          </Button>
        </If>
      </View>
      <If when={!empty()}>
        <View class="gap-1">
          <Each of={visible()} key={(rp) => rp.rootPath ?? rp.id ?? ""}>
            {(rp, index) => (
              <View
                onContextMenu={(ev) => {
                  const path = rp().rootPath;
                  if (!path) return;
                  void Menu.popup(
                    [
                      {
                        label: tr("打开项目", "Open project"),
                        onSelect: () => void switchProject(path),
                      },
                      {
                        label: tr("在新窗口打开", "Open in new window"),
                        onSelect: () => void openProjectInNewWindow(path),
                      },
                    ],
                    ev.pagePosition,
                  );
                }}
                class="group flex-row items-center gap-1 rounded-lg hover:bg-muted"
              >
                <Button
                  testID={`home-recent-item-${index()}`}
                  accessibilityLabel={tr(`打开最近项目 ${rp().name || rp().rootPath}`, `Open recent project ${rp().name || rp().rootPath}`)}
                  onPress={() => void switchProject(rp().rootPath ?? "")}
                  class="flex-1 min-w-0 flex-row items-center gap-2.5 px-2 py-2 rounded-lg focus-visible:bg-accent"
                >
                  <TitleIcon name="folder" size={19} />
                  <View class="min-w-0 flex-1 gap-1">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-[13px] font-medium text-foreground shrink line-clamp-1">{rp().name || rp().rootPath}</Text>
                      <If when={windowSize().width > 1080}>
                        <ProtocolDots kinds={knownProjectProtocols()[rp().rootPath ?? ""] ?? []} />
                      </If>
                    </View>
                    <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
                      {rp().rootPath}
                    </Text>
                  </View>
                  <If when={rp().activeEnv}>
                    <EnvironmentBadge name={rp().activeEnv ?? ""} />
                  </If>
                  <Text class="text-[11px] text-muted-foreground shrink-0">{relativeTime(rp().lastOpenedAt, props.now)}</Text>
                </Button>
                <Button
                  testID={`home-recent-window-${index()}`}
                  accessibilityLabel={tr(`在新窗口打开 ${rp().name || rp().rootPath}`, `Open ${rp().name || rp().rootPath} in new window`)}
                  tooltip={
                    <Tooltip placement="top" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
                      <Text class="text-xs text-popover-foreground">{tr("在新窗口打开", "Open in new window")}</Text>
                    </Tooltip>
                  }
                  onPress={() => void openProjectInNewWindow(rp().rootPath ?? "")}
                  class="size-7 mr-1 rounded-md items-center justify-center opacity-50 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-accent shrink-0"
                >
                  <TitleIcon name="externalWindow" size={14} />
                </Button>
              </View>
            )}
          </Each>
        </View>
      </If>
      <Button
        testID="home-drop-zone"
        onPress={() => openProjectHub("open")}
        class={`items-center justify-center rounded-xl border border-dashed hover:border-primary/60 hover:bg-accent/30 focus-visible:border-primary ${props.dragging ? "bg-accent border-primary" : "bg-background/70 border-border"} ${empty() ? "flex-1 min-h-[108px] gap-2" : "h-10 flex-row gap-2"}`}
      >
        <TitleIcon name="folderOpen" size={empty() ? 25 : 16} color={token("primary")} />
        <Text class="text-[13px] font-medium text-muted-foreground">
          {props.dragging ? tr("松开以打开项目", "Release to open") : tr("拖入项目目录，或点击打开", "Drop a project folder here or click to open")}
        </Text>
      </Button>
    </View>
  );
}

const IMPORTS: { format: HomeImportFormat; name: string; icon: TitleIconName; light: string; dark: string }[] = [
  { format: "openapi", name: "OpenAPI", icon: "braces", light: "#50851e", dark: "#a3d765" },
  { format: "postman", name: "Postman / Apifox", icon: "send", light: "#d95923", dark: "#ff9867" },
  { format: "curl", name: "cURL", icon: "terminal", light: "#3569c4", dark: "#7eabff" },
  { format: "mcp", name: "MCP", icon: "plug", light: "#8550c8", dark: "#c198fc" },
];

function QuickImports() {
  const selectedRoot = signal(lastProjectRoot());
  const destination = computed(() => openWorkspaceItems().find((w) => w.rootPath === selectedRoot()) ?? openWorkspaceItems()[0]);
  return (
    <View testID="home-imports" class="flex-1 min-w-0 p-5 gap-3.5 rounded-2xl border border-border/60 bg-card">
      <View class="flex-row items-center gap-2 h-6">
        <TitleIcon name="import" size={18} color={token("primary")} />
        <Text class="text-[15px] font-semibold text-foreground shrink-0">{tr("快捷导入", "Quick Import")}</Text>
        <View class="flex-1" />
        <If when={destination()}>
          <AppSelect
            testID="home-import-project"
            value={destination()?.rootPath}
            options={openWorkspaceItems().map((w) => ({ value: w.rootPath, title: w.name, subtitle: w.rootPath }))}
            subtitleBelow={true}
            popupClass="w-80"
            align="end"
            onChange={(root) => { if (root) selectedRoot.set(root); }}
            trigger={
              <View class="flex-row items-center gap-1.5 h-7 px-2 rounded-md hover:bg-muted">
                <TitleIcon name="folder" size={14} />
                <Text class="text-xs text-muted-foreground line-clamp-1 max-w-[160px]">{destination()?.name}</Text>
                <TitleIcon name="chevron" size={12} />
              </View>
            }
          />
        </If>
      </View>
      <View class="flex-1 gap-2.5">
        {[IMPORTS.slice(0, 2), IMPORTS.slice(2)].map((row) => (
          <View class="flex-row flex-1 gap-2.5">
            {row.map((source) => {
              const ink = () => colorScheme() === "dark" ? source.dark : source.light;
              const name = () => source.format === "mcp" ? tr("MCP 配置", "MCP Config") : source.name;
              return (
                <Button
                  testID={`home-import-${source.format}`}
                  accessibilityLabel={tr(`导入 ${name()}`, `Import ${name()}`)}
                  onPress={() => openHomeImport(source.format, destination()?.rootPath)}
                  class="group flex-1 min-w-0 min-h-[60px] flex-row items-center gap-2.5 px-3 py-2 rounded-xl bg-background/70 border border-border/50 hover:border-primary/60 focus-visible:border-primary"
                >
                  <View class="size-8 items-center justify-center shrink-0">
                    <View class="absolute inset-0 rounded-lg opacity-[0.11] group-hover:opacity-20" style={{ backgroundColor: ink() }} />
                    <TitleIcon name={source.icon} size={17} color={ink()} />
                  </View>
                  <Text class="flex-1 min-w-0 text-[13px] font-medium text-foreground">{name()}</Text>
                  <If when={windowSize().width >= 1160}>
                    <View class="opacity-50 group-hover:opacity-100"><TitleIcon name="arrowRight" size={14} /></View>
                  </If>
                </Button>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

export function HomePage() {
  const dragging = signal(false);
  const now = signal(Date.now());
  const timer = setInterval(() => now.set(Date.now()), 60_000);
  let active = true;
  cleanup(() => { clearInterval(timer); active = false; });

  const dropFolder = async (uri?: string) => {
    dragging.set(false);
    try {
      const path = uri ? fileURLToPath(uri) : "";
      if (!path || !(await stat(path)).isDirectory()) {
        if (active) notify(tr("请拖入本地项目目录", "Drop a local project folder"), "warn");
        return;
      }
      if (active) await switchProject(path);
    } catch (err) {
      if (active) notify(tr(`无法打开目录：${String(err)}`, `Unable to open folder: ${String(err)}`), "error");
    }
  };

  return (
    <View
      testID="home-page"
      class="flex-1 min-h-0 bg-background"
      onFileDragEnter={() => dragging.set(true)}
      onFileDragLeave={() => dragging.set(false)}
      onFileDrop={(e) => void dropFolder(e.uris?.[0])}
    >
      <Scroll class="flex-1">
        <View class="w-full items-center px-6 py-7">
          <View testID="home-container" class="w-full max-w-[1152px] gap-4">
            <HomeQuickStart />
            <View class="flex-row gap-4">
              <ActiveWorkspaces />
              <RecentProjects now={now()} dragging={dragging()} />
            </View>
            <View class="flex-row gap-4">
              <HomeActivity now={now()} />
              <QuickImports />
            </View>
          </View>
        </View>
      </Scroll>
      <If when={dragging()}>
        <View class="absolute inset-2 rounded-2xl border-2 border-dashed border-primary bg-primary/5 pointer-events-none" />
      </If>
    </View>
  );
}
