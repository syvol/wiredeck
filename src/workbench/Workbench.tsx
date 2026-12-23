//! Main Multi-Tab Workbench Container implementing:
//! - Multi-tab strip with a SQLite draft indicator and side-by-side split tabs
//! - 3-layer State Isolation Controls (`Working Draft` -> `Save Case ⌘S` -> `Sync Spec ⌘⇧S`)
//! - View modes: blended, split, debug and docs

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
  Tooltip,
} from "nsh/base";
import { AppSelect } from "../editors/AppSelect";
import { tr } from "../i18n";
import { AiSsePanel } from "../protocols/AiSsePanel";
import { GrpcPanel } from "../protocols/GrpcPanel";
import { HttpPanel } from "../protocols/HttpPanel";
import { McpPanel } from "../protocols/McpPanel";
import { WsPanel } from "../protocols/WsPanel";
import { EnvironmentSwitcher } from "../shell/EnvironmentSwitcher";
import { ProtocolBadge, protocolBadgeStyle } from "../shell/Sidebar";
import { createTabStrip } from "../shell/tabStrip";
import { TitleIcon, type TitleIconName } from "../shell/TitleIcon";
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
  workspaceKey,
  type WorkbenchTab,
  type OpenTab,
  project,
  resetTabDraft,
  saveCurrentCase,
  scratchpadModalOpen,
  selectTabCase,
  setTabMode,
  splitRightTab,
  type WorkbenchMode,
} from "../state/store";
import { FolderSettingsEditor } from "./FolderSettingsEditor";
import { ProjectSettingsEditor } from "./ProjectSettingsEditor";
import { SchemaEditor } from "./SchemaEditor";
import { DocStudioView } from "./DocStudioView";

const WORKBENCH_MODES: { id: WorkbenchMode; icon: TitleIconName; zh: string; en: string }[] = [
  { id: "blended", icon: "layers", zh: "融合", en: "Blended" },
  { id: "split", icon: "split", zh: "分屏", en: "Split" },
  { id: "debug", icon: "quick", zh: "纯调试", en: "Debug" },
  { id: "doc", icon: "bookOpen", zh: "纯文档", en: "Docs" },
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
  const toolbarWidth = signal(1000);
  const compact = computed(() => toolbarWidth() < 650);
  const shortLabels = computed(() => toolbarWidth() < 850);
  const mode = computed(() => WORKBENCH_MODES.find((m) => m.id === props.tab().mode) ?? WORKBENCH_MODES[0]);
  const docBannerOpen = signal(false);
  const saveAsOpen = signal(false);
  const newCaseName = signal("");

  const firstSummaryLine = computed(() => {
    const desc = (props.tab().endpoint.description ?? "").trim();
    if (!desc) {
      return tr(
        "暂无简要说明（可在「纯文档」或「分屏」中编写完整 Markdown 文档）",
        'No summary yet (author full Markdown docs in "Docs" or "Split" mode)',
      );
    }
    return desc.split("\n")[0].replace(/^#+\s*/, "");
  });

  return (
    <View class="flex-1 flex-col p-2.5 gap-2 overflow-hidden bg-background">
      {/* Top Workbench Header: Saved Cases (Horizontal Scroll) + 3-Layer Actions + 4-Mode Switcher */}
      <View
        class="flex-row items-center justify-between gap-2 min-w-0"
        onLayout={(e) => toolbarWidth.set(e.bounds.size.width)}
      >
        {/* Left: Saved Cases Selector */}
        <View class="flex-1 min-w-0 flex-row items-center gap-1.5 overflow-hidden">
          <Text class="text-xs font-medium text-muted-foreground shrink-0">
            {tr("用例", "Cases")}
          </Text>
          <Scroll horizontal={true} scrollbar={false} class="shrink min-w-0">
            <View class="flex-row items-center gap-1">
              <Button
                onPress={() => selectTabCase(props.tab().id, "")}
                class={
                  props.tab().activeCaseId === ""
                    ? "h-6 px-2 justify-center rounded-md bg-accent border border-primary/25 shrink-0"
                    : "h-6 px-2 justify-center rounded-md bg-card border border-border/70 hover:bg-accent shrink-0"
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
                        ? "h-6 px-2 justify-center rounded-md bg-accent border border-primary/25 shrink-0"
                        : "h-6 px-2 justify-center rounded-md bg-card border border-border/70 hover:bg-accent shrink-0"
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
              class="h-6 px-1 flex-row items-center gap-0.5 rounded-md hover:bg-accent shrink-0"
            >
              <TitleIcon name="plus" size={13} />
              <Text class="text-[11px] text-muted-foreground">
                {shortLabels() ? tr("另存", "Save As") : tr("另存用例", "Save Case")}
              </Text>
            </Button>
          </If>
        </View>

        {/* Draft, case and document actions + view switcher */}
        <View class="flex-row items-center gap-1.5 shrink-0">
          <If when={props.tab().hasDraft && !props.tab().isScratchpad}>
            <Button
              testID="reset-draft-btn"
              onPress={() => resetTabDraft(props.tab().id)}
              class="h-[26px] px-2 justify-center rounded-md hover:bg-accent shrink-0"
            >
              <Text class="text-[11px] font-medium text-muted-foreground">
                {shortLabels() ? tr("重置", "Reset") : tr("重置草稿", "Reset Draft")}
              </Text>
            </Button>
          </If>

          <Button
            testID="save-case-btn"
            onPress={() => void saveCurrentCase(props.tab().id)}
            class="h-[26px] px-2 justify-center rounded-md bg-card hover:bg-accent border border-border/80 shrink-0"
          >
            <Text class="text-[11px] font-medium text-secondary-foreground">
              {props.tab().isScratchpad
                ? tr("归档至项目", "Archive to Project")
                : shortLabels()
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
                  ? "h-[26px] px-2 justify-center rounded-md bg-amber-500/15 border border-amber-500/50 shrink-0"
                  : "h-[26px] px-2 justify-center rounded-md bg-card hover:bg-accent border border-border/80 shrink-0"
              }
            >
              <Text
                class={
                  props.tab().hasSpecEdits
                    ? "text-[11px] font-semibold text-amber-600 dark:text-amber-400"
                    : "text-[11px] font-medium text-secondary-foreground"
                }
              >
                {shortLabels() ? tr("同步", "Sync") : tr("同步至文档 ⌘⇧S", "Sync to Spec ⌘⇧S")}
              </Text>
            </Button>
          </If>

          <View class="w-px h-4 bg-border mx-0.5 shrink-0" />

          <If when={compact()} else={
            <ToggleGroup
              axis="horizontal"
              class="flex-row items-center bg-muted p-0.5 rounded-lg border border-border/70 gap-0.5 shrink-0"
            >
              {WORKBENCH_MODES.map((m) => (
                <Toggle
                  testID={`mode-${m.id}`}
                  accessibilityLabel={tr(m.zh, m.en)}
                  tooltip={shortLabels() ? (
                    <Tooltip placement="bottom" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
                      <Text class="text-xs text-popover-foreground">{tr(m.zh, m.en)}</Text>
                    </Tooltip>
                  ) : undefined}
                  pressed={props.tab().mode === m.id}
                  onChange={() => setTabMode(props.tab().id, m.id)}
                  class="h-6 px-2 flex-row gap-1 items-center rounded-md border border-transparent hover:bg-accent/60 aria-pressed:bg-card aria-pressed:border-primary/25"
                >
                  <TitleIcon name={m.icon} size={14} color={props.tab().mode === m.id ? token("primary") : undefined} />
                  <If when={!shortLabels()}>
                    <Text
                      class={props.tab().mode === m.id
                        ? "text-[11px] font-semibold text-primary"
                        : "text-[11px] text-muted-foreground"}
                    >
                      {tr(m.zh, m.en)}
                    </Text>
                  </If>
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
                <View class="h-[26px] px-2 gap-1 flex-row items-center rounded-md bg-card border border-border/80">
                  <TitleIcon name={mode().icon} size={14} color={token("primary")} />
                  <Text class="text-[11px] font-medium text-primary">{tr(mode().zh, mode().en)}</Text>
                  <TitleIcon name="chevron" size={12} />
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
                <TitleIcon name="fileText" size={14} />
                <Text testID="endpoint-summary-name" class="text-xs font-semibold text-foreground max-w-[200px] line-clamp-1">
                  {props.tab().endpoint.name}
                </Text>
                <View class="px-1.5 py-0.5 rounded bg-muted shrink-0">
                  <Text class="text-[10px] font-mono text-muted-foreground">
                    {props.tab().endpoint.status || "developing"}
                  </Text>
                </View>
                <Text class="text-xs text-muted-foreground flex-1 min-w-0 line-clamp-1">
                  {firstSummaryLine()}
                </Text>
              </View>
              <Button
                onPress={() => docBannerOpen.update((v) => !v)}
                class="px-1.5 py-0.5 flex-row items-center gap-1 rounded hover:bg-accent shrink-0"
              >
                <Text class="text-[11px] text-muted-foreground">
                  {docBannerOpen()
                    ? tr("收起完整说明", "Hide Full Docs")
                    : tr("展开完整说明", "Show Full Docs")}
                </Text>
                <TitleIcon name={docBannerOpen() ? "chevronUp" : "chevron"} size={12} />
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
  // Paths can match across projects. Keep the tab strip and split layout,
  // but give each workspace fresh native inputs, undo history and editors.
  return (
    <Each of={[workspaceKey()]} key={(key) => key}>
      {() => <WorkspaceEditor tab={props.tab} />}
    </Each>
  );
}

function WorkspaceEditor(props: { tab: () => WorkbenchTab }) {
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
  const strip = createTabStrip(activeTabId);
  return (
    <View class="flex-1 flex-col bg-background overflow-hidden">
      {/* Multi-Tab Bar */}
      <View
        testID="workbench-tab-bar"
        class="flex-row items-center bg-sidebar border-b border-border/70 pl-2.5 pr-3 gap-2 shrink-0 h-[42px]"
      >
        <Scroll
          testID="workbench-tabs"
          horizontal={true}
          scrollbar={false}
          onLayout={(e) => strip.width.set(e.bounds.size.width)}
          class="flex-1 min-w-0 h-9"
        >
          <View class="flex-row items-center gap-1 h-9">
            <Each of={workbenchTabs()} key={(t) => t.id}>
              {(tab) => {
                const tabRef = strip.track(tab().id);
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
                    ref={tabRef}
                    testID={activeTabId() === tab().id ? "active-workbench-tab" : undefined}
                    class={
                      activeTabId() === tab().id
                        ? "h-[30px] pl-1.5 pr-1 flex-row items-center gap-1 rounded-md bg-card border border-border/80"
                        : "h-[30px] pl-1.5 pr-1 flex-row items-center gap-1 rounded-md hover:bg-accent border border-transparent"
                    }
                  >
                    <Button
                      testID={`workbench-tab-${tab().id}`}
                      accessibilityLabel={title() || "Untitled"}
                      onPress={() => activateTab(tab().id)}
                      class="h-7 flex-row items-center gap-1.5"
                    >
                      <ProtocolBadge color={badge().color} label={badge().label} />
                      <Text
                        style={{ maxWidth: Math.min(240, Math.max(80, strip.width() - 124)) }}
                        class={
                          activeTabId() === tab().id
                            ? "text-xs font-medium text-foreground line-clamp-1"
                            : "text-xs font-medium text-muted-foreground line-clamp-1"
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
                        <View class="size-1.5 rounded-full bg-primary" />
                      </If>
                    </Button>
                    <Button
                      testID={activeTabId() === tab().id ? "close-active-tab-btn" : `close-tab-${tab().id}`}
                      accessibilityLabel={tr(`关闭标签「${title()}」`, `Close tab "${title()}"`)}
                      onPress={() => closeTab(tab().id)}
                      class="size-5 rounded hover:bg-muted focus-visible:bg-muted items-center justify-center"
                    >
                      <TitleIcon name="close" size={13} />
                    </Button>
                  </View>
                );
              }}
            </Each>
          </View>
        </Scroll>
        <If when={project()}><EnvironmentSwitcher /></If>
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
