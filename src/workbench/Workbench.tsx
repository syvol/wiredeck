//! Main Multi-Tab Workbench Container implementing:
//! - Multi-tab strip with a SQLite draft indicator and side-by-side split tabs
//! - 3-layer State Isolation Controls (`Working Draft` -> `Save Case ⌘S` -> `Sync Spec ⌘⇧S`)
//! - 4-Mode View Switcher (`🔀 融合` / `◫ 分屏` / `⚡ 纯调试` / `📖 纯文档`)

import { computed, Scroll, signal, Text, token, View } from "nsh";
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
import { AppSelect } from "../editors/AppSelect";
import { tr } from "../i18n";
import { AiSsePanel } from "../protocols/AiSsePanel";
import { GrpcPanel } from "../protocols/GrpcPanel";
import { HttpPanel } from "../protocols/HttpPanel";
import { McpPanel } from "../protocols/McpPanel";
import { WsPanel } from "../protocols/WsPanel";
import { protocolBadgeStyle } from "../shell/Sidebar";
import {
  activateTab,
  activeWorkbenchTab,
  activeTabId,
  closeTab,
  createScratchpadTab,
  handleProgressiveClose,
  isFolderSettingsTab,
  isProjectSettingsTab,
  isRequest,
  isSchemaTab,
  openSpecSyncPreview,
  workbenchTabs,
  type WorkbenchTab,
  type OpenTab,
  project,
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
import { FolderSettingsEditor } from "./FolderSettingsEditor";
import { ProjectSettingsEditor } from "./ProjectSettingsEditor";
import { SchemaEditor } from "./SchemaEditor";
import { DocStudioView } from "./DocStudioView";

const WORKBENCH_MODES: { id: WorkbenchMode; zh: string; en: string; testId: string }[] = [
  { id: "blended", zh: "🔀 融合", en: "🔀 Blended", testId: "mode-blended" },
  { id: "split", zh: "◫ 分屏", en: "◫ Split", testId: "mode-split" },
  { id: "debug", zh: "⚡ 纯调试", en: "⚡ Debug", testId: "mode-debug" },
  { id: "doc", zh: "📖 纯文档", en: "📖 Docs", testId: "mode-doc" },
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
  const compact = signal(false);
  const docBannerOpen = signal(false);
  const saveAsOpen = signal(false);
  const newCaseName = signal("");

  const firstSummaryLine = computed(() => {
    const desc = (props.tab().endpoint.description ?? "").trim();
    if (!desc) {
      return tr(
        "暂无简要说明（可在「📖 纯文档」或「◫ 分屏」中编写完整 Markdown 文档）",
        'No summary yet (author full Markdown docs in "📖 Docs" or "◫ Split" mode)',
      );
    }
    return desc.split("\n")[0].replace(/^#+\s*/, "");
  });

  return (
    <View class="flex-1 flex-col p-2.5 gap-2 overflow-hidden bg-background">
      {/* Top Workbench Header: Saved Cases (Horizontal Scroll) + 3-Layer Actions + 4-Mode Switcher */}
      <View
        class="flex-row items-center justify-between gap-2 min-w-0"
        onLayout={(e) => compact.set(e.bounds.size.width < 650)}
      >
        {/* Left: Saved Cases Selector */}
        <View class="flex-1 min-w-0 flex-row items-center gap-1.5 overflow-hidden">
          <Text class="text-[11px] font-semibold text-muted-foreground shrink-0">
            {tr("用例:", "Cases:")}
          </Text>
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
                  {props.tab().hasDraft ? "● " : ""}
                  {tr("默认", "Default")}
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
              <Text class="text-[11px] text-secondary-foreground">
                {compact() ? tr("+ 另存", "+ Save As") : tr("+ 另存用例", "+ Save Case")}
              </Text>
            </Button>
          </If>
        </View>

        {/* Right: 3-Layer Save Controls + 4-Mode View Switcher (`🔀 融合` | `◫ 分屏` | `⚡ 纯调试` | `📖 纯文档`) */}
        <View class="flex-row items-center gap-1.5 shrink-0">
          <If when={props.tab().hasDraft && !props.tab().isScratchpad}>
            <Button
              testID="reset-draft-btn"
              onPress={() => resetTabDraft(props.tab().id)}
              class="px-2 py-1 rounded bg-muted hover:bg-accent border border-border shrink-0"
            >
              <Text class="text-[11px] font-medium text-muted-foreground">
                {compact() ? tr("重置", "Reset") : tr("重置草稿", "Reset Draft")}
              </Text>
            </Button>
          </If>

          <Button
            testID="save-case-btn"
            onPress={() => void saveCurrentCase(props.tab().id)}
            class="px-2 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
          >
            <Text class="text-[11px] font-medium text-secondary-foreground">
              {props.tab().isScratchpad
                ? tr("归档至项目", "Archive to Project")
                : compact()
                  ? tr("保存", "Save")
                  : tr("保存用例 ⌘S", "Save Case ⌘S")}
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
                {compact() ? tr("同步", "Sync") : tr("同步至文档 ⌘⇧S", "Sync to Spec ⌘⇧S")}
              </Text>
            </Button>
          </If>

          <View class="w-px h-4 bg-border mx-0.5 shrink-0" />

          <If when={compact()} else={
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
                    {tr(m.zh, m.en)}
                  </Text>
                </Toggle>
              ))}
            </ToggleGroup>
          }>
            <AppSelect
              testID="compact-mode-picker"
              value={props.tab().mode}
              options={WORKBENCH_MODES.map((m) => ({ value: m.id, title: tr(m.zh, m.en) }))}
              align="end"
              popupClass="min-w-28"
              onChange={(value) => {
                const mode = WORKBENCH_MODES.find((m) => m.id === value);
                if (mode) setTabMode(props.tab().id, mode.id);
              }}
              trigger={
                <View class="h-6 px-2 rounded bg-secondary border border-border justify-center">
                  <Text class="text-[11px] font-medium text-foreground">
                    {(() => {
                      const cur = WORKBENCH_MODES.find((m) => m.id === props.tab().mode);
                      return cur ? tr(cur.zh, cur.en) : "";
                    })()}{" "}
                    ▾
                  </Text>
                </View>
              }
            />
          </If>
        </View>
      </View>

      {/* Optional inline "Save As New Case" bar */}
      <If when={saveAsOpen()}>
        <View class="flex-row items-center gap-2 px-2.5 py-1.5 rounded bg-card border border-primary/40">
          <Input
            value={newCaseName()}
            placeholder={tr(
              "输入新调试用例名称（如：边界测试-优惠券过期）",
              "Enter new case name (e.g., Edge Case - Expired Coupon)",
            )}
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
            <Text class="text-xs font-semibold text-primary-foreground">
              {tr("确认另存", "Save Case")}
            </Text>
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
                  markdown={
                    props.tab().endpoint.description ||
                    tr("_暂无详细 Markdown 说明_", "_No Markdown description yet_")
                  }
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
                  {docBannerOpen()
                    ? tr("收起完整说明 ▴", "Hide Full Docs ▴")
                    : tr("展开完整说明 ▾", "Show Full Docs ▾")}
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

function WorkbenchPane(props: { tab: () => WorkbenchTab }) {
  const request = () => {
    const tab = props.tab();
    return isRequest(tab) ? tab : null;
  };
  const model = () => {
    const tab = props.tab();
    return isSchemaTab(tab) ? tab : null;
  };
  const projectSettings = () => {
    const tab = props.tab();
    return isProjectSettingsTab(tab) ? tab : null;
  };
  const folderSettings = () => {
    const tab = props.tab();
    return isFolderSettingsTab(tab) ? tab : null;
  };
  return (
    <View class="flex-1 min-h-0 min-w-0 overflow-hidden">
      <If when={request()}>{(tab) => <EndpointWorkbenchPane tab={tab} />}</If>
      <If when={model()}>
        {(tab) => (
          <Each of={[tab().id]} key={(id) => id}>
            {() => <SchemaEditor tab={tab} />}
          </Each>
        )}
      </If>
      <If when={projectSettings()}>
        {(tab) => (
          <Each of={[tab().id]} key={(id) => id}>
            {() => <ProjectSettingsEditor tab={tab} />}
          </Each>
        )}
      </If>
      <If when={folderSettings()}>
        {(tab) => (
          <Each of={[tab().id]} key={(id) => id}>
            {() => <FolderSettingsEditor tab={tab} />}
          </Each>
        )}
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
            <Each of={workbenchTabs()} key={(t) => t.id}>
              {(tab) => {
                const badge = () => {
                  const item = tab();
                  if (isSchemaTab(item)) return { label: tr("模型", "MODEL"), color: "#8b5cf6" };
                  if (isProjectSettingsTab(item)) {
                    return { label: tr("项目", "PROJ"), color: token("primary") };
                  }
                  if (isFolderSettingsTab(item)) return { label: tr("目录", "DIR"), color: "#0284c7" };
                  return protocolBadgeStyle(item.endpoint.kind, item.endpoint.method);
                };
                const title = () => {
                  const item = tab();
                  if (isSchemaTab(item)) return item.schema.name;
                  if (isProjectSettingsTab(item)) {
                    return item.settings.name || tr("项目设置", "Project Settings");
                  }
                  if (isFolderSettingsTab(item)) return item.folder.name || item.folderPath;
                  return item.endpoint.name;
                };
                return (
                  <View
                    class={
                      activeTabId() === tab().id
                        ? "h-7 px-2 flex-row items-center gap-1.5 rounded bg-background border border-border"
                        : "h-7 px-2 flex-row items-center gap-1.5 rounded hover:bg-accent"
                    }
                  >
                    <Button
                      testID={`workbench-tab-${tab().id}`}
                      onPress={() => activateTab(tab().id)}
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
                        {title() || "Untitled"}
                      </Text>
                      <If
                        when={
                          tab().hasDraft ||
                          ("hasSpecEdits" in tab() && (tab() as OpenTab).hasSpecEdits)
                        }
                      >
                        <Text class="text-[10px] text-primary">●</Text>
                      </If>
                    </Button>
                    <Button
                      testID={activeTabId() === tab().id ? "close-active-tab-btn" : `close-tab-${tab().id}`}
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
          <Text class="text-[11px] text-secondary-foreground">{tr("+ 速调", "+ Quick")}</Text>
        </Button>

        <Button
          onPress={toggleSplitRightTab}
          class={
            splitRightTabId()
              ? "h-6 px-2 rounded bg-primary/15 border border-primary/50 items-center justify-center"
              : "h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
          }
        >
          <Text class="text-[11px] text-foreground">{tr("◫ 双页对比", "◫ Split Tabs")}</Text>
        </Button>
      </View>

      {/* Active Tab (or Side-by-Side Split Tabs) */}
      <If
        when={activeWorkbenchTab()}
        else={
          <View class="flex-1 items-center justify-center gap-3 p-6">
            <View class="items-center gap-3">
              <Text class="text-lg font-bold text-foreground">
                {tr("当前没有打开的标签页", "No open tabs")}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {tr(
                  `从左侧选择接口或模型，按 ⌘N 新建速调，或按 ⌘W 关闭当前项目「${project()?.name}」`,
                  `Select an endpoint or model from the sidebar, press ⌘N for Scratchpad, or press ⌘W to close "${project()?.name}"`,
                )}
              </Text>
              <View class="flex-row items-center gap-2">
                <Button
                  onPress={() => scratchpadModalOpen.set(true)}
                  class="px-3.5 py-1.5 rounded bg-primary items-center justify-center"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">
                    {tr("⚡ 新建多协议速调 ⌘N", "⚡ New Scratchpad ⌘N")}
                  </Text>
                </Button>
                <Button
                  testID="empty-close-project-btn"
                  onPress={() => handleProgressiveClose()}
                  class="px-3 py-1.5 rounded bg-secondary hover:bg-destructive/15 border border-border"
                >
                  <Text class="text-xs text-secondary-foreground">
                    {tr("关闭当前项目 ⌘W", "Close Project ⌘W")}
                  </Text>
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
          </View>
        }
      >
        {(mainTab) => (
          <If
            when={splitRightTab()}
            else={<WorkbenchPane tab={mainTab} />}
          >
            {(rightTab) => (
              <ResizablePanelGroup
                axis="horizontal"
                class="flex-1 min-h-0"
                handleClass="bg-transparent hover:bg-primary/40"
              >
                <ResizablePanel size={500} minSize={320} class="flex-col min-w-0 min-h-0 overflow-hidden">
                  <WorkbenchPane tab={mainTab} />
                </ResizablePanel>
                <ResizablePanel minSize={320} class="flex-col min-w-0 min-h-0 overflow-hidden border-l border-border">
                  <WorkbenchPane tab={rightTab} />
                </ResizablePanel>
              </ResizablePanelGroup>
            )}
          </If>
        )}
      </If>
    </View>
  );
}
