//! Main Multi-Tab Workbench Container implementing:
//! - Multi-tab strip with blue `●` SQLite Draft indicator + side-by-side Split Tab mode
//! - 3-layer State Isolation Controls (`Working Draft` -> `Save Case ⌘S` -> `Sync Spec ⌘⇧S`)
//! - 4-Mode View Switcher (`🔀 融合` / `◫ 分屏` / `⚡ 纯调试` / `📖 纯文档`)

import { computed, Scroll, signal, Text, View } from "nsh";
import {
  Button,
  Collapsible,
  Input,
  ResizablePanel,
  ResizablePanelGroup,
  TextView,
  Toggle,
  ToggleGroup,
} from "nsh/base";
import { AiSsePanel } from "../protocols/AiSsePanel";
import { GrpcPanel } from "../protocols/GrpcPanel";
import { HttpPanel } from "../protocols/HttpPanel";
import { McpPanel } from "../protocols/McpPanel";
import { WsPanel } from "../protocols/WsPanel";
import { protocolBadgeStyle } from "../shell/Sidebar";
import {
  activeTab,
  activeTabId,
  archiveModalTabId,
  closeTab,
  createScratchpadTab,
  handleProgressiveClose,
  openSpecSyncPreview,
  openTabs,
  type OpenTab,
  project,
  projectHubOpen,
  resetTabDraft,
  saveCurrentCase,
  scratchpadModalOpen,
  selectTabCase,
  setTabMode,
  splitRightTab,
  splitRightTabId,
  toggleSplitRightTab,
  type WorkbenchMode,
} from "../state/store";
import { DocStudioView } from "./DocStudioView";

const WORKBENCH_MODES: { id: WorkbenchMode; label: string; testId: string }[] = [
  { id: "blended", label: "🔀 融合", testId: "mode-blended" },
  { id: "split", label: "◫ 分屏", testId: "mode-split" },
  { id: "debug", label: "⚡ 纯调试", testId: "mode-debug" },
  { id: "doc", label: "📖 纯文档", testId: "mode-doc" },
];

function ProtocolBody(props: { tab: () => OpenTab; showDocMeta: () => boolean }) {
  return (
    <View class="flex-1 flex-col overflow-hidden">
      <If when={(props.tab().endpoint.kind ?? "http") === "http"}>
        <HttpPanel tab={props.tab} showDocMeta={props.showDocMeta} />
      </If>
      <If when={props.tab().endpoint.kind === "ws"}>
        <WsPanel tab={props.tab} showDocMeta={props.showDocMeta} />
      </If>
      <If when={props.tab().endpoint.kind === "aisse"}>
        <AiSsePanel tab={props.tab} showDocMeta={props.showDocMeta} />
      </If>
      <If when={props.tab().endpoint.kind === "mcp"}>
        <McpPanel tab={props.tab} showDocMeta={props.showDocMeta} />
      </If>
      <If when={props.tab().endpoint.kind === "grpc"}>
        <GrpcPanel tab={props.tab} showDocMeta={props.showDocMeta} />
      </If>
    </View>
  );
}

function EndpointWorkbenchPane(props: { tab: () => OpenTab }) {
  const docBannerOpen = signal(false);
  const saveAsOpen = signal(false);
  const newCaseName = signal("");

  const firstSummaryLine = computed(() => {
    const desc = (props.tab().endpoint.description ?? "").trim();
    if (!desc) return "暂无简要说明（可在「📖 纯文档」或「◫ 分屏」中编写完整 Markdown 文档）";
    return desc.split("\n")[0].replace(/^#+\s*/, "");
  });

  return (
    <View class="flex-1 flex-col p-2.5 gap-2 overflow-hidden bg-background">
      {/* Top Workbench Header: Saved Cases (Horizontal Scroll) + 3-Layer Actions + 4-Mode Switcher */}
      <View class="flex-row items-center justify-between gap-2 min-w-0">
        {/* Left: Saved Cases Selector */}
        <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
          <Text class="text-[11px] font-semibold text-muted-foreground shrink-0">用例:</Text>
          <Scroll horizontal={true} scrollbar={false} class="shrink min-w-0">
            <View class="flex-row items-center gap-1">
              <Button
                onPress={() => selectTabCase(props.tab().id, "")}
                class={
                  props.tab().activeCaseId === ""
                    ? "px-2 py-0.5 rounded bg-primary/15 border border-primary/50 shrink-0"
                    : "px-2 py-0.5 rounded bg-card border border-border hover:bg-accent shrink-0"
                }
              >
                <Text
                  class={
                    props.tab().activeCaseId === ""
                      ? "text-[11px] font-medium text-primary"
                      : "text-[11px] text-foreground"
                  }
                >
                  {props.tab().hasDraft ? "● " : ""}默认
                </Text>
              </Button>
              <Each of={props.tab().endpoint.cases ?? []} key={(c) => c.id ?? ""}>
                {(c) => (
                  <Button
                    onPress={() => selectTabCase(props.tab().id, c().id ?? "")}
                    class={
                      props.tab().activeCaseId === c().id
                        ? "px-2 py-0.5 rounded bg-primary/15 border border-primary/50 shrink-0"
                        : "px-2 py-0.5 rounded bg-card border border-border hover:bg-accent shrink-0"
                    }
                  >
                    <Text
                      class={
                        props.tab().activeCaseId === c().id
                          ? "text-[11px] font-medium text-primary"
                          : "text-[11px] text-foreground"
                      }
                    >
                      {c().name}
                    </Text>
                  </Button>
                )}
              </Each>
            </View>
          </Scroll>

          <If when={!props.tab().isScratchpad}>
            <Button
              onPress={() => saveAsOpen.update((v) => !v)}
              class="px-1.5 py-0.5 rounded bg-secondary hover:bg-accent border border-border shrink-0"
            >
              <Text class="text-[11px] text-secondary-foreground">+ 另存用例</Text>
            </Button>
          </If>
        </View>

        {/* Right: 3-Layer Save Controls + 4-Mode View Switcher (`🔀 融合` | `◫ 分屏` | `⚡ 纯调试` | `📖 纯文档`) */}
        <View class="flex-row items-center gap-1.5 shrink-0">
          <If when={props.tab().hasDraft && !props.tab().isScratchpad}>
            <Button
              onPress={() => resetTabDraft(props.tab().id)}
              class="px-2 py-0.5 rounded bg-muted hover:bg-accent border border-border shrink-0"
            >
              <Text class="text-[10px] text-muted-foreground">重置草稿</Text>
            </Button>
          </If>

          <Button
            testID="save-case-btn"
            onPress={() => void saveCurrentCase(props.tab().id)}
            class="px-2 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
          >
            <Text class="text-[11px] font-medium text-secondary-foreground">
              {props.tab().isScratchpad ? "归档至项目" : "保存用例 ⌘S"}
            </Text>
          </Button>

          <If when={!props.tab().isScratchpad}>
            <Button
              testID="sync-spec-btn"
              onPress={() => openSpecSyncPreview(props.tab().id)}
              class={
                props.tab().hasSpecEdits
                  ? "px-2 py-1 rounded bg-amber-500/20 border border-amber-500/60 shrink-0"
                  : "px-2 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
              }
            >
              <Text
                class={
                  props.tab().hasSpecEdits
                    ? "text-[11px] font-semibold text-amber-600 dark:text-amber-400"
                    : "text-[11px] font-medium text-secondary-foreground"
                }
              >
                同步至文档 ⌘⇧S
              </Text>
            </Button>
          </If>

          <View class="w-px h-4 bg-border mx-0.5 shrink-0" />

          <ToggleGroup
            axis="horizontal"
            class="flex-row items-center bg-muted p-0.5 rounded-lg border border-border gap-0.5 shrink-0"
          >
            {WORKBENCH_MODES.map((m) => (
              <Toggle
                testID={m.testId}
                pressed={props.tab().mode === m.id}
                onChange={() => setTabMode(props.tab().id, m.id)}
                class="px-2.5 py-1 rounded-md hover:bg-accent/60 aria-pressed:bg-card aria-pressed:border aria-pressed:border-primary/40"
              >
                <Text
                  class={
                    props.tab().mode === m.id
                      ? "text-[11px] font-semibold text-primary"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  {m.label}
                </Text>
              </Toggle>
            ))}
          </ToggleGroup>
        </View>
      </View>

      {/* Optional inline "Save As New Case" bar */}
      <If when={saveAsOpen()}>
        <View class="flex-row items-center gap-2 px-2.5 py-1.5 rounded bg-card border border-primary/40">
          <Input
            value={newCaseName()}
            placeholder="输入新调试用例名称（如：边界测试-优惠券过期）"
            onChange={(e) => newCaseName.set(e.value)}
            class="flex-1 h-7 px-2 text-xs bg-background text-foreground border border-border rounded"
          />
          <Button
            onPress={() => {
              const name = newCaseName().trim();
              if (name) {
                void saveCurrentCase(props.tab().id, name);
                newCaseName.set("");
                saveAsOpen.set(false);
              }
            }}
            class="h-7 px-3 rounded bg-primary items-center justify-center"
          >
            <Text class="text-xs font-semibold text-primary-foreground">确认另存</Text>
          </Button>
        </View>
      </If>

      {/* Mode 1: Blended Mode — Inline Collapsible Doc Summary + Merged Spec×Debug Panel */}
      <If when={props.tab().mode === "blended"}>
        <View testID="workbench-mode-blended" class="flex-1 flex-col gap-2 overflow-hidden">
          <Collapsible
            open={docBannerOpen()}
            class="rounded-md bg-card border border-border px-2.5 py-1.5"
            content={
              <View class="pt-2 mt-1.5 border-t border-border/60">
                <TextView
                  markdown={props.tab().endpoint.description || "_暂无详细 Markdown 说明_"}
                  selectable={true}
                />
              </View>
            }
          >
            <View class="flex-row items-center justify-between gap-2 min-w-0">
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <Text class="text-xs font-semibold text-foreground shrink-0">
                  📝 {props.tab().endpoint.name}
                </Text>
                <View class="px-1.5 py-0.5 rounded bg-secondary border border-border shrink-0">
                  <Text class="text-[10px] font-mono text-secondary-foreground">
                    {props.tab().endpoint.status || "developing"}
                  </Text>
                </View>
                <Text class="text-xs text-muted-foreground flex-1 min-w-0 line-clamp-1">
                  {firstSummaryLine()}
                </Text>
              </View>
              <Button
                onPress={() => docBannerOpen.update((v) => !v)}
                class="px-2 py-0.5 rounded bg-muted hover:bg-accent border border-border shrink-0"
              >
                <Text class="text-[10px] text-muted-foreground">
                  {docBannerOpen() ? "收起完整说明 ▴" : "展开完整说明 ▾"}
                </Text>
              </Button>
            </View>
          </Collapsible>

          <ProtocolBody tab={props.tab} showDocMeta={() => true} />
        </View>
      </If>

      {/* Mode 2: Split Mode — Left Full Docs, Right Compact Pure Debugger */}
      <If when={props.tab().mode === "split"}>
        <ResizablePanelGroup
          testID="workbench-mode-split"
          axis="horizontal"
          class="flex-1 min-h-0"
          handleClass="bg-transparent hover:bg-primary/40"
        >
          <ResizablePanel size={430} minSize={260} class="flex-col min-w-0 min-h-0 overflow-hidden pr-1.5">
            <DocStudioView tab={props.tab} />
          </ResizablePanel>
          <ResizablePanel minSize={320} class="flex-col min-w-0 min-h-0 overflow-hidden pl-1.5">
            <ProtocolBody tab={props.tab} showDocMeta={() => false} />
          </ResizablePanel>
        </ResizablePanelGroup>
      </If>

      {/* Mode 3: Pure Zen Debug Mode — Zero Documentation Clutter */}
      <If when={props.tab().mode === "debug"}>
        <View testID="workbench-mode-debug" class="flex-1 flex-col overflow-hidden">
          <ProtocolBody tab={props.tab} showDocMeta={() => false} />
        </View>
      </If>

      {/* Mode 4: Pure Doc Studio Mode */}
      <If when={props.tab().mode === "doc"}>
        <View testID="workbench-mode-doc" class="flex-1 flex-col overflow-hidden">
          <DocStudioView tab={props.tab} />
        </View>
      </If>
    </View>
  );
}

export function MainWorkbench() {
  return (
    <View class="flex-1 flex-col bg-background overflow-hidden">
      {/* Multi-Tab Bar */}
      <View class="h-9 flex-row items-center bg-sidebar border-b border-border px-1.5 gap-1">
        <Scroll horizontal={true} scrollbar={false} class="flex-1">
          <View class="flex-row items-center gap-1 h-9">
            <Each of={openTabs()} key={(t) => t.id}>
              {(tab) => {
                const badge = () =>
                  protocolBadgeStyle(tab().endpoint.kind, tab().endpoint.method);
                return (
                  <View
                    class={
                      activeTabId() === tab().id
                        ? "h-7 px-2 flex-row items-center gap-1.5 rounded bg-background border border-border"
                        : "h-7 px-2 flex-row items-center gap-1.5 rounded hover:bg-accent"
                    }
                  >
                    <Button
                      onPress={() => activeTabId.set(tab().id)}
                      class="flex-row items-center gap-1.5"
                    >
                      <Text
                        style={{ color: badge().color }}
                        class="text-[10px] font-bold font-mono"
                      >
                        {badge().label}
                      </Text>
                      <Text
                        class={
                          activeTabId() === tab().id
                            ? "text-xs font-medium text-foreground"
                            : "text-xs text-muted-foreground"
                        }
                      >
                        {tab().endpoint.name || "Untitled"}
                      </Text>
                      <If when={tab().hasDraft}>
                        <Text class="text-[10px] text-primary">●</Text>
                      </If>
                    </Button>
                    <Button
                      testID={activeTabId() === tab().id ? "close-active-tab-btn" : undefined}
                      onPress={() => closeTab(tab().id)}
                      class="size-4 rounded hover:bg-destructive/20 items-center justify-center"
                    >
                      <Text class="text-[11px] text-muted-foreground">×</Text>
                    </Button>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>

        <Button
          testID="tabbar-scratchpad-btn"
          onPress={() => scratchpadModalOpen.set(true)}
          class="h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
        >
          <Text class="text-[11px] text-secondary-foreground">+ 速调</Text>
        </Button>

        <Button
          onPress={toggleSplitRightTab}
          class={
            splitRightTabId()
              ? "h-6 px-2 rounded bg-primary/15 border border-primary/50 items-center justify-center"
              : "h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
          }
        >
          <Text class="text-[11px] text-foreground">◫ 双页对比</Text>
        </Button>
      </View>

      {/* Active Tab (or Side-by-Side Split Tabs) */}
      <If
        when={activeTab()}
        else={
          <View class="flex-1 items-center justify-center gap-3 p-6">
            <If
              when={Boolean(project())}
              else={
                <View class="items-center gap-3">
                  <Text class="text-lg font-bold text-foreground">当前未打开任何项目</Text>
                  <Text class="text-xs text-muted-foreground">
                    打开或新建本地 YAML 项目目录，按 ⌘N 创建多协议速调，或按 ⌘W 退出 Wiredeck
                  </Text>
                  <View class="flex-row items-center gap-2">
                    <Button
                      onPress={() => {
                        archiveModalTabId.set(null);
                        projectHubOpen.set(true);
                      }}
                      class="px-3.5 py-1.5 rounded bg-primary items-center justify-center"
                    >
                      <Text class="text-xs font-semibold text-primary-foreground">
                        打开 / 新建本地项目
                      </Text>
                    </Button>
                    <Button
                      onPress={() => scratchpadModalOpen.set(true)}
                      class="px-3 py-1.5 rounded bg-card border border-border hover:border-primary"
                    >
                      <Text class="text-xs font-medium text-foreground">⚡ 新建多协议速调 ⌘N</Text>
                    </Button>
                    <Button
                      testID="empty-quit-app-btn"
                      onPress={() => handleProgressiveClose()}
                      class="px-3 py-1.5 rounded bg-secondary hover:bg-destructive/15 border border-border"
                    >
                      <Text class="text-xs text-muted-foreground">退出应用 ⌘W</Text>
                    </Button>
                  </View>
                </View>
              }
            >
              <View class="items-center gap-3">
                <Text class="text-lg font-bold text-foreground">当前没有打开的标签页</Text>
                <Text class="text-xs text-muted-foreground">
                  从左侧目录选择接口，按 ⌘N 选择协议新建速调，或按 ⌘W 关闭当前项目「{project()?.name}」
                </Text>
                <View class="flex-row items-center gap-2">
                  <Button
                    onPress={() => scratchpadModalOpen.set(true)}
                    class="px-3.5 py-1.5 rounded bg-primary items-center justify-center"
                  >
                    <Text class="text-xs font-semibold text-primary-foreground">
                      ⚡ 新建多协议速调 ⌘N
                    </Text>
                  </Button>
                  <Button
                    testID="empty-close-project-btn"
                    onPress={() => handleProgressiveClose()}
                    class="px-3 py-1.5 rounded bg-secondary hover:bg-destructive/15 border border-border"
                  >
                    <Text class="text-xs text-secondary-foreground">关闭当前项目 ⌘W</Text>
                  </Button>
                </View>
                <View class="flex-row gap-2 pt-1">
                  {(["http", "ws", "aisse", "mcp", "grpc"] as const).map((k) => (
                    <Button
                      onPress={() => createScratchpadTab(k)}
                      class="px-3 py-1.5 rounded bg-card border border-border hover:border-primary"
                    >
                      <Text class="text-xs font-mono text-foreground">+ {k.toUpperCase()}</Text>
                    </Button>
                  ))}
                </View>
              </View>
            </If>
          </View>
        }
      >
        {(mainTab) => (
          <If
            when={splitRightTab()}
            else={<EndpointWorkbenchPane tab={mainTab} />}
          >
            {(rightTab) => (
              <ResizablePanelGroup
                axis="horizontal"
                class="flex-1 min-h-0"
                handleClass="bg-transparent hover:bg-primary/40"
              >
                <ResizablePanel size={500} minSize={320} class="flex-col min-w-0 min-h-0 overflow-hidden">
                  <EndpointWorkbenchPane tab={mainTab} />
                </ResizablePanel>
                <ResizablePanel minSize={320} class="flex-col min-w-0 min-h-0 overflow-hidden border-l border-border">
                  <EndpointWorkbenchPane tab={rightTab} />
                </ResizablePanel>
              </ResizablePanelGroup>
            )}
          </If>
        )}
      </If>
    </View>
  );
}
