//! Collapsible Bottom Drawer housing:
//! 1. Script & Pipeline Console Logs
//! 2. Native `<Terminal readOnly />` streaming live ANSI stderr from local `stdio` MCP Servers
//! 3. Active Stateful Streams Monitor

import { effect, Scroll, Text, View } from "nsh";
import { Button, Tab, Tabs, Terminal, type TerminalRef } from "nsh/base";
import { tr } from "../i18n";
import {
  activeStreamCount,
  activeTab,
  activeWorkbenchTab,
  bottomDrawerOpen,
  bottomDrawerTab,
  consoleLogs,
  openTabs,
  stopStream,
  streamStates,
  terminalLines,
  terminalResetVersion,
} from "../state/store";

export function BottomDrawer() {
  let termRef: TerminalRef | null = null;
  let writtenCount = 0;

  effect(() => {
    const _reset = terminalResetVersion();
    const lines = terminalLines();
    if (!termRef) return;
    if (lines.length < writtenCount) {
      termRef.reset();
      writtenCount = 0;
    }
    while (writtenCount < lines.length) {
      termRef.write(lines[writtenCount]);
      writtenCount += 1;
    }
  });

  return (
    <View class="flex-col bg-sidebar border-t border-border">
      {/* Status Footer Strip (always visible) */}
      <View class="h-7 px-3 flex-row items-center justify-between bg-sidebar">
        <View class="flex-row items-center gap-3">
          <Button
            testID="toggle-drawer-btn"
            onPress={() => bottomDrawerOpen.update((v) => !v)}
            class="flex-row items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-accent"
          >
            <Text class="text-[11px] font-medium text-foreground">
              {bottomDrawerOpen() ? "▾" : "▸"} {tr("控制台 & MCP 终端", "Console & MCP Terminal")}
            </Text>
          </Button>
          <Text class="text-[11px] font-mono text-muted-foreground">
            {tr(`活跃长连接: ${activeStreamCount()}`, `Active Streams: ${activeStreamCount()}`)}
          </Text>
        </View>
        <Text class="text-[10px] font-mono text-muted-foreground">
          {activeWorkbenchTab() && !activeTab()
            ? tr(
                "⌘K 命令 · ⌘S 保存模型 · ⌘W 关闭标签页 · ⌘J 抽屉",
                "⌘K Commands · ⌘S Save · ⌘W Close Tab · ⌘J Drawer",
              )
            : tr(
                "⌘K 命令 · ⌘1-4 切视图 · ⌘↩ 执行 · ⌘S 保存用例 · ⌘⇧S 同步文档 · ⌘J 抽屉",
                "⌘K Commands · ⌘1-4 Views · ⌘↩ Send · ⌘S Save Case · ⌘⇧S Sync Spec · ⌘J Drawer",
              )}
        </Text>
      </View>

      {/* Expandable Drawer Body */}
      <If when={bottomDrawerOpen()}>
        <View class="h-48 border-t border-border bg-card flex-col">
          <View class="flex-row items-center justify-between px-2 py-1 bg-muted/40 border-b border-border">
            <Tabs orientation="horizontal" class="flex-row gap-1">
              <Tab
                selected={bottomDrawerTab() === "console"}
                onPress={() => bottomDrawerTab.set("console")}
                class="px-2.5 py-0.5 rounded text-xs selected:bg-primary/15"
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {tr(`运行日志 (${consoleLogs().length})`, `Console Logs (${consoleLogs().length})`)}
                </Text>
              </Tab>
              <Tab
                selected={bottomDrawerTab() === "terminal"}
                onPress={() => bottomDrawerTab.set("terminal")}
                class="px-2.5 py-0.5 rounded text-xs selected:bg-primary/15"
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {tr(
                    `MCP Stderr 终端 (${terminalLines().length})`,
                    `MCP Stderr Terminal (${terminalLines().length})`,
                  )}
                </Text>
              </Tab>
              <Tab
                selected={bottomDrawerTab() === "wire"}
                onPress={() => bottomDrawerTab.set("wire")}
                class="px-2.5 py-0.5 rounded text-xs selected:bg-primary/15"
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {tr(`活跃会话 (${activeStreamCount()})`, `Active Sessions (${activeStreamCount()})`)}
                </Text>
              </Tab>
            </Tabs>

            <Button
              onPress={() => {
                if (bottomDrawerTab() === "console") {
                  consoleLogs.set([]);
                } else if (bottomDrawerTab() === "terminal") {
                  terminalLines.set([]);
                  terminalResetVersion.update((n) => n + 1);
                }
              }}
              class="px-2 py-0.5 rounded bg-secondary border border-border"
            >
              <Text class="text-[10px] text-muted-foreground">{tr("清屏", "Clear")}</Text>
            </Button>
          </View>

          <If when={bottomDrawerTab() === "console"}>
            <Scroll class="flex-1 p-2">
              <View class="gap-0.5">
                <Each of={consoleLogs()} key="index">
                  {(line) => (
                    <Text class="text-[11px] font-mono text-foreground">{line()}</Text>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>

          <If when={bottomDrawerTab() === "terminal"}>
            <Terminal
              ref={(r) => {
                termRef = r;
                writtenCount = 0;
                const lines = terminalLines();
                for (const l of lines) r.write(l);
                writtenCount = lines.length;
              }}
              readOnly={true}
              fontSize={12}
              lineHeight={17}
              class="flex-1 bg-background p-2"
            />
          </If>

          <If when={bottomDrawerTab() === "wire"}>
            <Scroll class="flex-1 p-2">
              <View class="gap-1.5">
                <Each
                  of={openTabs().filter((t) => {
                    const st = streamStates()[t.id]?.status;
                    return st === "active" || st === "connecting";
                  })}
                  key={(t) => t.id}
                >
                  {(tab) => (
                    <View class="p-2 rounded bg-background border border-border flex-row items-center justify-between">
                      <Text class="text-xs font-mono text-foreground">
                        [{(tab().endpoint.kind ?? "").toUpperCase()}] {tab().endpoint.name} —{" "}
                        {streamStates()[tab().id]?.frames.length ?? 0} frames
                      </Text>
                      <Button
                        onPress={() => stopStream(tab().id)}
                        class="px-2 py-0.5 rounded bg-destructive/15 border border-destructive/40"
                      >
                        <Text class="text-[10px] text-destructive">{tr("断开", "Disconnect")}</Text>
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>
        </View>
      </If>
    </View>
  );
}
