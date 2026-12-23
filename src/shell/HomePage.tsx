//! Minimalist Single-Column Centered Home Page (Layout A):
//! Icon-first direct actions, 1-click multi-protocol Scratchpad dock,
//! elevated active workspaces with status halos & live stream equalizer,
//! and quiet dormant recent projects separated by a single hairline.

import {
  Canvas,
  cleanup,
  colorScheme,
  createAnimatedValue,
  Scroll,
  Text,
  token,
  View,
} from "nsh";
import { Button, Tooltip } from "nsh/base";
import type { ProtocolKind } from "wiredeck-native";
import { tr } from "../i18n";
import {
  createScratchpadTab,
  hasScratchpads,
  knownProjectProtocols,
  openImportModal,
  openProjectHub,
  openScratchpadFromHome,
  openWorkspaceItems,
  requestCloseProject,
  scratchpadStreamCount,
  scratchpadTabsSummary,
  switchProject,
  unopenedRecentProjects,
  type OpenTab,
} from "../state/store";
import { protocolBadgeStyle } from "./Sidebar";
import { StatusDot } from "./TitleBar";
import { TitleIcon } from "./TitleIcon";

const HOME_PROTOCOLS: { kind: ProtocolKind; label: string; dot: string }[] = [
  { kind: "http", label: "HTTP", dot: "#22c55e" },
  { kind: "ws", label: "WS", dot: "#0ea5e9" },
  { kind: "aisse", label: "SSE", dot: "#a855f7" },
  { kind: "mcp", label: "MCP", dot: "#ec4899" },
  { kind: "grpc", label: "gRPC", dot: "#06b6d4" },
];

const PROTOCOL_DOT: Record<ProtocolKind, string> = {
  http: "#22c55e",
  ws: "#0ea5e9",
  aisse: "#a855f7",
  mcp: "#ec4899",
  grpc: "#06b6d4",
};

function protocolInk(kind: ProtocolKind): string {
  const dark = colorScheme() === "dark";
  switch (kind) {
    case "http": return dark ? "#4ade80" : "#15803d";
    case "ws": return dark ? "#38bdf8" : "#0284c7";
    case "aisse": return dark ? "#c084fc" : "#9333ea";
    case "mcp": return dark ? "#f472b6" : "#db2777";
    case "grpc": return dark ? "#22d3ee" : "#0891b2";
  }
}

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

function compactScratchTarget(tab: OpenTab): string {
  const ep = tab.endpoint;
  const raw =
    (ep.kind === "mcp" ? ep.mcpUrl || ep.mcpCommand : "") ||
    tab.resolvedUrl ||
    ep.path ||
    ep.name ||
    "";
  const cleaned = raw.trim().replace(/^(https?|wss?):\/\//i, "").replace(/\/+$/, "");
  return cleaned || ep.name || "scratchpad";
}

export function HomePage() {
  const hasRunning = () => openWorkspaceItems().length > 0 || hasScratchpads();
  const hasRecent = () => unopenedRecentProjects().length > 0;

  return (
    <View testID="home-page" class="flex-1 min-h-0 bg-background">
      <Scroll class="flex-1">
        <View class="w-full items-center px-6 py-11">
          <View testID="home-container" class="w-full max-w-[680px] gap-6">
            {/* Top Bar: Direct Actions (Left) + 1-Click Scratchpad Protocol Dock (Right) */}
            <View class="flex-row flex-wrap items-center justify-between gap-3 pb-1">
              <View class="flex-row items-center gap-2">
                <Button
                  testID="home-open-project-btn"
                  accessibilityLabel={tr("打开项目", "Open Project")}
                  onPress={() => openProjectHub("open")}
                  class="h-8 px-3 rounded-lg bg-card hover:bg-accent focus-visible:bg-accent border border-border flex-row items-center gap-1.5"
                >
                  <TitleIcon
                    name="folder"
                    size={14}
                    color={token("primary")}
                  />
                  <Text class="text-xs font-medium text-foreground">{tr("打开", "Open")}</Text>
                </Button>

                <Button
                  testID="home-create-project-btn"
                  accessibilityLabel={tr("新建项目", "Create Project")}
                  onPress={() => openProjectHub("create")}
                  class="h-8 px-3 rounded-lg bg-card hover:bg-accent focus-visible:bg-accent border border-border flex-row items-center gap-1.5"
                >
                  <TitleIcon name="plus" size={14} />
                  <Text class="text-xs font-medium text-foreground">{tr("新建", "New")}</Text>
                </Button>

                <Button
                  testID="home-import-btn"
                  accessibilityLabel={tr("导入 cURL", "Import cURL")}
                  onPress={() => openImportModal("collections", "curl")}
                  class="h-8 px-3 rounded-lg bg-card hover:bg-accent focus-visible:bg-accent border border-border flex-row items-center gap-1.5"
                >
                  <TitleIcon name="transfer" size={14} />
                  <Text class="text-xs font-medium text-foreground">{tr("导入", "Import")}</Text>
                </Button>
              </View>

              <View class="flex-row items-center gap-1 p-1 rounded-lg bg-sidebar border border-border">
                <View class="px-1.5 items-center justify-center">
                  <TitleIcon name="quick" size={13} />
                </View>
                {HOME_PROTOCOLS.map((p) => (
                  <Button
                    testID={`home-quick-${p.kind}`}
                    accessibilityLabel={tr(`新建 ${p.label} 速调`, `New ${p.label} Scratchpad`)}
                    onPress={() => createScratchpadTab(p.kind)}
                    class="h-6 px-2 rounded-md hover:bg-card focus-visible:bg-card items-center justify-center shrink-0"
                  >
                    <Text
                      class="text-xs font-mono font-bold"
                      style={{ color: protocolInk(p.kind) }}
                    >
                      {p.label}
                    </Text>
                  </Button>
                ))}
              </View>
            </View>

            {/* Visual-Hierarchy Workspaces: Elevated Active + Hairline + Quiet Recents */}
            <View class="gap-2">
              <Each of={openWorkspaceItems()} key={(item) => item.rootPath}>
                {(item, index) => (
                  <View class="group rounded-xl bg-card border border-border hover:border-primary/50 flex-row items-center pr-2.5">
                    <Button
                      testID={`home-open-item-${index()}`}
                      accessibilityLabel={tr(`切换到项目 ${item().name}`, `Switch to project ${item().name}`)}
                      onPress={() => void switchProject(item().rootPath)}
                      class="flex-1 min-w-0 pl-3.5 pr-1.5 py-2.5 rounded-l-xl flex-row items-center justify-between gap-3 focus-visible:bg-accent/40"
                    >
                      <View class="flex-row items-center gap-3 min-w-0 flex-1">
                        <View class="w-8 h-8 rounded-lg items-center justify-center shrink-0">
                          <View
                            class="absolute inset-0 rounded-lg opacity-[0.12] pointer-events-none"
                            style={{ backgroundColor: item().envColor }}
                          />
                          <StatusDot color={item().envColor} />
                        </View>
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
                            {item().name}
                          </Text>
                          <Text
                            class="text-xs font-mono text-muted-foreground line-clamp-1"
                            style={{ textOverflow: "ellipsis-middle" }}
                          >
                            {item().rootPath}
                          </Text>
                        </View>
                      </View>

                      <View class="flex-row items-center gap-2 shrink-0">
                        <If when={item().activeStreams > 0}>
                          <LiveEqualizer count={item().activeStreams} />
                        </If>
                        <If when={item().protocols.length > 0}>
                          <ProtocolDots kinds={item().protocols} />
                        </If>
                        <If when={Boolean(item().envName)}>
                          <View class="px-2 py-0.5 rounded-md bg-sidebar border border-border/70">
                            <Text class="text-xs font-medium text-foreground">
                              {item().envName}
                            </Text>
                          </View>
                        </If>
                      </View>
                    </Button>

                    <Button
                      testID={`home-close-item-${index()}`}
                      accessibilityLabel={tr(`关闭项目「${item().name}」`, `Close project "${item().name}"`)}
                      tooltip={
                        <Tooltip
                          placement="top"
                          class="bg-popover border border-border px-2 py-1 rounded-md shadow-md"
                        >
                          <Text class="text-xs text-popover-foreground">{tr("关闭项目", "Close Project")}</Text>
                        </Tooltip>
                      }
                      onPress={() => requestCloseProject(item().rootPath)}
                      class="w-6 h-6 rounded-md items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-destructive/15 shrink-0"
                    >
                      <TitleIcon name="close" size={13} />
                    </Button>
                  </View>
                )}
              </Each>

              <If when={hasScratchpads()}>
                <Button
                  testID="home-scratchpads-row"
                  accessibilityLabel={tr("打开速调请求", "Open Scratchpad Requests")}
                  onPress={() => openScratchpadFromHome()}
                  class="group px-3.5 py-2.5 rounded-xl bg-card border border-border hover:border-primary/50 focus-visible:border-primary flex-row items-center justify-between gap-3"
                >
                  <View class="flex-row items-center gap-3 min-w-0 flex-1">
                    <View class="w-8 h-8 rounded-lg bg-secondary items-center justify-center shrink-0">
                      <TitleIcon name="quick" size={15} />
                    </View>
                    <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
                      <Each of={scratchpadTabsSummary().slice(0, 3)} key={(t) => t.id}>
                        {(tab) => {
                          const badge = () =>
                            protocolBadgeStyle(tab().endpoint.kind, tab().endpoint.method);
                          const target = () => compactScratchTarget(tab());
                          return (
                            <View class="px-2 py-0.5 rounded-md bg-background border border-border/70 flex-row items-center gap-1.5 max-w-[196px] shrink">
                              <Text
                                class="text-xs font-mono font-bold shrink-0"
                                style={{ color: badge().color }}
                              >
                                {badge().label}
                              </Text>
                              <Text class="text-xs font-mono text-muted-foreground line-clamp-1 min-w-0 shrink">
                                {target()}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                      <If when={scratchpadTabsSummary().length > 3}>
                        <Text class="text-xs font-mono text-muted-foreground shrink-0">
                          +{scratchpadTabsSummary().length - 3}
                        </Text>
                      </If>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-2 shrink-0">
                    <If when={scratchpadStreamCount() > 0}>
                      <LiveEqualizer count={scratchpadStreamCount()} />
                    </If>
                    <View class="opacity-0 group-hover:opacity-100 pointer-events-none">
                      <TitleIcon name="arrowRight" size={14} />
                    </View>
                  </View>
                </Button>
              </If>

              <If when={hasRunning() && hasRecent()}>
                <View class="h-px bg-border/60 my-1.5 mx-1" />
              </If>

              <If when={hasRecent()}>
                <View class="gap-0.5">
                  <Each of={unopenedRecentProjects()} key={(rp) => rp.rootPath ?? rp.id ?? ""}>
                    {(rp, index) => {
                      const kinds = () => knownProjectProtocols()[rp().rootPath ?? ""] ?? [];
                      return (
                        <Button
                          testID={`home-recent-item-${index()}`}
                          accessibilityLabel={tr(
                            `打开最近项目 ${rp().name || rp().rootPath}`,
                            `Open recent project ${rp().name || rp().rootPath}`,
                          )}
                          onPress={() => {
                            const p = rp().rootPath;
                            if (p) void switchProject(p);
                          }}
                          class="group px-3.5 py-2 rounded-xl border border-transparent hover:bg-card hover:border-border focus-visible:bg-card focus-visible:border-border flex-row items-center justify-between gap-3"
                        >
                          <View class="flex-row items-center gap-3 min-w-0 flex-1">
                            <View class="w-8 h-8 rounded-lg items-center justify-center shrink-0">
                              <TitleIcon name="folder" size={16} />
                            </View>
                            <View class="min-w-0 flex-1 gap-0.5">
                              <Text class="text-[13px] font-medium text-foreground line-clamp-1">
                                {rp().name || rp().rootPath}
                              </Text>
                              <Text
                                class="text-xs font-mono text-muted-foreground line-clamp-1"
                                style={{ textOverflow: "ellipsis-middle" }}
                              >
                                {rp().rootPath}
                              </Text>
                            </View>
                          </View>

                          <View class="flex-row items-center gap-2.5 shrink-0">
                            <If when={kinds().length > 0}>
                              <ProtocolDots kinds={kinds()} />
                            </If>
                            <View class="opacity-0 group-hover:opacity-100 pointer-events-none">
                              <TitleIcon name="arrowRight" size={14} />
                            </View>
                          </View>
                        </Button>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
          </View>
        </View>
      </Scroll>
    </View>
  );
}
