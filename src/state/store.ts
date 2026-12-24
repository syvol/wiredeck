//! Central reactive store for Wiredeck Desktop Workbench.
//! Manages Project YAML state, Multi-Service Environments, Open Tabs + Split Tab,
//! 4-Mode Spec×Debug state, 3-layer SQLite Working Drafts, Unary results,
//! 16ms-coalesced StreamSessions, AI SSE × MCP tool bridge, and Modals.

import { batch, colorScheme, computed, linkedSignal, setColorScheme, setFontScale, signal, type Signal } from "nsh";
import { setLocale } from "nsh/i18n";
import {
  EngineApi,
  InteropApi,
  WorkspaceApi,
  type AiTelemetry,
  type AuthConfig,
  type CollectionRunReport,
  type EndpointDoc,
  type EndpointStatus,
  type EnvironmentDoc,
  type FolderDoc,
  type GlobalSettings,
  type GrpcServiceInfo,
  type HistoryEntry,
  type ImportCommitRequest,
  type ImportHistoryEntry,
  type KvParam,
  type McpToolSnapshot,
  type ProjectData,
  type ProjectSettingsDoc,
  type ProtocolKind,
  type RecentProject,
  type SavedCase,
  type SchemaDiagnostic,
  type SchemaDoc,
  type StreamSession,
  type UnaryResult,
  type WireFrame,
} from "wiredeck-native";
import { bodyType, type BodyType } from "../protocols/bodyTypes";
import { ensurePathParams } from "../protocols/pathParams";
import { runUserScript } from "../pipeline/scriptRunner";
import { setAppLanguage, tr } from "../i18n";
import { DEFAULT_SHORTCUTS } from "./shortcuts";
import { hasSelectedAncestor, parentFolderPathOf } from "./folders";
export { parentFolderPathOf } from "./folders";

export type WorkbenchMode = "blended" | "split" | "debug" | "doc";
export type SidebarSection = "collections" | "schemas" | "runner" | "history";
export type BottomDrawerTab = "console" | "terminal" | "wire";
export type SettingsSection =
  | "proxy"
  | "general"
  | "certificates"
  | "tokens"
  | "appearance"
  | "i18n"
  | "shortcuts"
  | "updates";

export interface OpenTab {
  id: string;
  relPath: string; // "" for Scratchpad
  isScratchpad: boolean;
  mode: WorkbenchMode;
  activeCaseId: string; // "" means default / base endpoint
  hasDraft: boolean; // Layer 1 SQLite draft dirty marker
  hasSpecEdits: boolean; // Unsaved spec metadata edits
  endpoint: EndpointDoc;
  bodyDrafts?: Partial<Record<BodyType, string>>;
  loading: boolean;
  error: string;
  resolvedUrl: string;
  diagnostics: SchemaDiagnostic[];
  grpcServices: GrpcServiceInfo[];
}

export interface SchemaTab {
  id: string;
  schema: SchemaDoc;
  originalSchema: SchemaDoc;
  hasDraft: boolean;
  saving: boolean;
  error: string;
}

export type ProjectSettingsSubTab =
  | "overview"
  | "endpoints"
  | "auth"
  | "params"
  | "globals"
  | "pipeline"
  | "protos";

export type FolderSettingsSubTab = "overview" | "endpoints" | "auth" | "params" | "pipeline";

export interface ProjectSettingsTab {
  kind: "project";
  id: "project:settings";
  settings: ProjectSettingsDoc;
  subTab: ProjectSettingsSubTab;
  showYaml: boolean;
  hasDraft: boolean;
  saving: boolean;
  error: string;
}

export interface FolderSettingsTab {
  kind: "folder";
  id: string; // `folder:${folderPath}`
  folderPath: string;
  folder: FolderDoc;
  subTab: FolderSettingsSubTab;
  showYaml: boolean;
  hasDraft: boolean;
  saving: boolean;
  error: string;
}

export type WorkbenchTab = OpenTab | SchemaTab | ProjectSettingsTab | FolderSettingsTab;

export function isRequest(tab: WorkbenchTab): tab is OpenTab {
  return "endpoint" in tab;
}

export function isSchemaTab(tab: WorkbenchTab): tab is SchemaTab {
  return "schema" in tab;
}

export function isProjectSettingsTab(tab: WorkbenchTab): tab is ProjectSettingsTab {
  return "kind" in tab && tab.kind === "project";
}

export function isFolderSettingsTab(tab: WorkbenchTab): tab is FolderSettingsTab {
  return "kind" in tab && tab.kind === "folder";
}

export interface InheritedKvRow {
  key: string;
  value: string;
  sourceKind: "project" | "folder";
  sourceLabel: string;
  folderPath?: string;
  overridden: boolean;
  onJump: () => void;
}

export interface StreamTabState {
  status: "idle" | "connecting" | "active" | "closed" | "error";
  error: string;
  frames: WireFrame[];
  aiTelemetry: AiTelemetry | null;
  mcpTools: McpToolSnapshot[];
  grpcStatus: number | null;
  grpcMessage: string | null;
  trailers: KvParam[];
}

export interface DiffModalState {
  open: boolean;
  title: string;
  oldLabel: string;
  newLabel: string;
  oldValue: string;
  newValue: string;
  language: string;
  confirmLabel?: string;
  onConfirm?: () => void;
}

export interface ToastNotice {
  id: number;
  title: string;
  kind: "info" | "success" | "warn" | "error";
}

// ---------------------------------------------------------------------------
// Global Reactive Signals
// ---------------------------------------------------------------------------

// A workspace owns its live requests as well as its UI state. Async operations
// capture this object before awaiting so they can finish in a background project.
function createWorkspace(key: string) {
  return {
    key,
    sessions: new Map<string, StreamSession>(),
    fingerprint: "",
    environmentVersion: 0,
    closed: false,
    project: signal<ProjectData | null>(null),
    activeEnvId: signal<string>("staging"),
    sidebar: {
      userExpandedIds: signal<string[] | null>(null),
      schemaFilter: signal<string>(""),
      runnerFolder: signal<string>(""),
      runnerConcurrency: signal<number>(1),
      runnerIncludeCases: signal<boolean>(false),
      runnerDatasetText: signal<string>(""),
      showDatasetInput: signal<boolean>(false),
      historyFilter: signal<string>(""),
    },
    sidebarSection: signal<SidebarSection>("collections"),
    sidebarFilter: signal<string>(""),
    openTabs: signal<WorkbenchTab[]>([]),
    activeTabId: signal<string>(""),
    splitRightTabId: signal<string | null>(null),
    unaryResults: signal<Record<string, UnaryResult>>({}),
    streamStates: signal<Record<string, StreamTabState>>({}),
    historyEntries: signal<HistoryEntry[]>([]),
    importHistoryEntries: signal<ImportHistoryEntry[]>([]),
    runnerReport: signal<CollectionRunReport | null>(null),
    runnerBusy: signal<boolean>(false),
    editingEndpoints: signal<boolean>(false),
    bottomDrawerOpen: signal<boolean>(false),
    bottomDrawerTab: signal<BottomDrawerTab>("console"),
    consoleLogs: signal<string[]>([
      "[wiredeck] Native Rust core initialized (HTTP / WS / AI SSE / MCP / gRPC ready)",
    ]),
    terminalLines: signal<string[]>([]),
    terminalResetVersion: signal<number>(0),
    newEndpointDefaultFolder: signal<string>("collections/order"),
  };
}

type Workspace = ReturnType<typeof createWorkspace>;
function requestTab(owner: Workspace, id: string) {
  const tab = owner.openTabs().find((t) => t.id === id);
  return tab && isRequest(tab) ? tab : undefined;
}

function requestByPath(owner: Workspace, path?: string) {
  return owner.openTabs().find((t): t is OpenTab => isRequest(t) && !t.isScratchpad && t.relPath === path);
}

const home = createWorkspace("home");
const scratchpads = createWorkspace("scratchpads");
const current = signal(home);
const workspaces = signal<Workspace[]>([]);

// Restarting closes every project, including inactive tabs and scratchpads.
export const hasWorkInProgress = computed(() =>
  [scratchpads, ...workspaces()].some((workspace) =>
    workspace.runnerBusy() || workspace.editingEndpoints() ||
    Object.values(workspace.streamStates()).some((stream) =>
      stream.status === "active" || stream.status === "connecting"
    ) ||
    workspace.openTabs().some((tab) =>
      tab.hasDraft || (isRequest(tab) ? tab.hasSpecEdits || tab.loading : tab.saving)
    )
  )
);

// Preserve the signal interface used by the editors, tracking both the active
// workspace and its individual fields (typing doesn't invalidate other projects).
function scoped<T>(pick: (workspace: Workspace) => Signal<T>): Signal<T> {
  const read = () => pick(current())();
  read.set = (value: T) => pick(current()).set(value);
  read.update = (mutate: (value: T) => T) => pick(current()).update(mutate);
  return read;
}

export const project = scoped((w) => w.project);
export const activeEnvId = scoped((w) => w.activeEnvId);

// The sidebar outlives a project switch. Resolve its inputs at read/write time.
export const sidebarState = {
  schemaFilter: scoped((w) => w.sidebar.schemaFilter),
  historyFilter: scoped((w) => w.sidebar.historyFilter),
  runnerFolder: scoped((w) => w.sidebar.runnerFolder),
  runnerConcurrency: scoped((w) => w.sidebar.runnerConcurrency),
  runnerIncludeCases: scoped((w) => w.sidebar.runnerIncludeCases),
  runnerDatasetText: scoped((w) => w.sidebar.runnerDatasetText),
  showDatasetInput: scoped((w) => w.sidebar.showDatasetInput),
};
export const sidebarSection = scoped((w) => w.sidebarSection);
export const sidebarFilter = scoped((w) => w.sidebarFilter);
export const workbenchTabs = scoped((w) => w.openTabs);
export const openTabs = computed(() => workbenchTabs().filter(isRequest));
export const activeTabId = scoped((w) => w.activeTabId);
export const splitRightTabId = scoped((w) => w.splitRightTabId);
export const unaryResults = scoped((w) => w.unaryResults);
export const streamStates = scoped((w) => w.streamStates);
export const historyEntries = scoped((w) => w.historyEntries);
export const importHistory = scoped((w) => w.importHistoryEntries);
export const runnerReport = scoped((w) => w.runnerReport);
export const runnerBusy = scoped((w) => w.runnerBusy);
export const editingEndpoints = scoped((w) => w.editingEndpoints);
export const bottomDrawerOpen = scoped((w) => w.bottomDrawerOpen);
export const bottomDrawerTab = scoped((w) => w.bottomDrawerTab);
export const consoleLogs = scoped((w) => w.consoleLogs);
export const terminalLines = scoped((w) => w.terminalLines);
export const terminalResetVersion = scoped((w) => w.terminalResetVersion);
export const newEndpointDefaultFolder = scoped((w) => w.newEndpointDefaultFolder);

export const recentProjects = signal<RecentProject[]>([]);
export const openProjects = computed(() => workspaces().map((w) => w.project()!));
export const unopenedRecentProjects = computed(() => {
  const opened = new Set(openProjects().map((p) => p.rootPath));
  return recentProjects().filter((p) => p.rootPath && !opened.has(p.rootPath));
});
export const workspaceKey = computed(() => current().key);
export const isHome = computed(() => current() === home);
export const hasScratchpads = computed(() => scratchpads.openTabs().length > 0);

export const commandOpen = signal<boolean>(false);
export const envModalOpen = signal<boolean>(false);
export const settingsModalOpen = signal<boolean>(false);
export const settingsModalSection = signal<SettingsSection>("proxy");
export const projectHubOpen = signal<boolean>(false);
export const projectHubTab = signal<"open" | "create">("open");
export type HomeImportFormat = "openapi" | "postman" | "mcp" | "curl";
export const projectHubImport = signal<HomeImportFormat | null>(null);
export const lastProjectRoot = signal("");
export const archiveModalTabId = signal<string | null>(null);
export const pendingCloseAfterArchiveTabId = signal<string | null>(null);
export const knownProjectProtocols = signal<Record<string, ProtocolKind[]>>({});
export const importModalOpen = signal<boolean>(false);
export const exportModalOpen = signal(false);
export const importModalTab = signal<HomeImportFormat | "history">("curl");
export const importTargetFolder = signal<string>("collections");
export const newEndpointModalOpen = signal<boolean>(false);
export const newFolderModalOpen = signal<boolean>(false);
export const newFolderParentPath = signal<string>("collections");
export const scratchpadModalOpen = signal<boolean>(false);
export const closeConfirmKind = signal<
  "project" | "app" | "schema" | "request" | "settings-tab" | null
>(null);
export const closingSchema = signal<SchemaTab | null>(null);
export const closingRequest = signal<OpenTab | null>(null);
export const closingSettingsTab = signal<ProjectSettingsTab | FolderSettingsTab | null>(null);
export const diffModal = signal<DiffModalState>({
  open: false,
  title: "",
  oldLabel: "Before",
  newLabel: "After",
  oldValue: "",
  newValue: "",
  language: "yaml",
});
export const toasts = signal<ToastNotice[]>([]);
export const appAppearance = signal<"dark" | "light">(colorScheme());

export function defaultGlobalSettings(): GlobalSettings {
  return {
    theme: "system",
    fontScale: 1.0,
    defaultWorkbenchMode: "blended",
    language: "zh-CN",
    checkUpdatesOnStartup: true,
    proxy: {
      mode: "direct",
      url: "http://127.0.0.1:7890",
      authEnabled: false,
      username: "",
      password: "",
      bypass: "localhost, 127.0.0.1, ::1, *.local",
    },
    request: {
      timeoutMs: 30000,
      followRedirects: true,
      maxRedirects: 5,
      verifySsl: true,
      sendUserAgent: true,
      defaultUserAgent: "Wiredeck/0.1.3",
      sendNoCache: false,
      historyLimit: 80,
    },
    certificates: {
      caCerts: [],
      clientCerts: [],
    },
    shortcuts: { ...DEFAULT_SHORTCUTS },
  };
}

export const globalSettings = signal<GlobalSettings>(defaultGlobalSettings());

let toastSeq = 1;
let navigationVersion = 0;
const closingWorkspace = signal<Workspace | null>(null);
const closingTabOwner = signal<Workspace | null>(null);
export const closingProject = computed(() => closingWorkspace()?.project());

// ---------------------------------------------------------------------------
// Derived Selectors
// ---------------------------------------------------------------------------

function selectedTab(owner: Workspace) {
  const id = owner.activeTabId();
  return owner.openTabs().find((tab) => tab.id === id) ?? owner.openTabs()[0] ?? null;
}

export const activeWorkbenchTab = computed(() => selectedTab(current()));

// A retained collection tree must only subscribe to the workspace it belongs to.
export function collectionTreeSource() {
  const owner = current();
  return {
    key: owner.key,
    project: owner.project,
    filter: owner.sidebarFilter,
    expanded: owner.sidebar.userExpandedIds,
    selectedTab: () => selectedTab(owner),
  };
}

// Request-only commands must never fall back to the first endpoint when a model is active.
export const activeTab = computed(() => {
  const tab = activeWorkbenchTab();
  return tab && isRequest(tab) ? tab : null;
});

export const splitRightTab = computed(() => {
  const id = splitRightTabId();
  if (!id || id === activeTabId()) return null;
  return workbenchTabs().find((t) => t.id === id) ?? null;
});

export function activateTab(id: string) {
  if (splitRightTabId() === id) splitRightTabId.set(activeTabId());
  activeTabId.set(id);
}

export const activeEnvironment = computed<EnvironmentDoc | null>(() => {
  const p = project();
  if (!p) return null;
  const envs = p.environments ?? [];
  return envs.find((e) => e.id === activeEnvId()) ?? envs[0] ?? null;
});

export interface HomeWorkspaceItem {
  rootPath: string;
  name: string;
  envId: string;
  envName: string;
  envColor: string;
  protocols: ProtocolKind[];
  activeStreams: number;
  endpointCount: number;
  schemaCount: number;
  tabCount: number;
}

const CANONICAL_PROTOCOLS: ProtocolKind[] = ["http", "ws", "aisse", "mcp", "grpc"];

function extractProjectProtocols(p: ProjectData | null): ProtocolKind[] {
  if (!p?.endpoints?.length) return [];
  const present = new Set((p.endpoints ?? []).map((e) => e.kind ?? "http"));
  return CANONICAL_PROTOCOLS.filter((k) => present.has(k));
}

export const openWorkspaceItems = computed<HomeWorkspaceItem[]>(() => {
  const list: HomeWorkspaceItem[] = [];
  for (const w of workspaces()) {
    const p = w.project();
    if (!p?.rootPath) continue;
    const envId = w.activeEnvId();
    const env =
      (p.environments ?? []).find((e) => e.id === envId) ??
      p.environments?.[0] ??
      null;
    let activeStreams = 0;
    const states = w.streamStates();
    for (const key of Object.keys(states)) {
      const st = states[key]?.status;
      if (st === "active" || st === "connecting") activeStreams += 1;
    }
    list.push({
      rootPath: p.rootPath,
      name: p.name || p.rootPath,
      envId,
      envName: env?.name || envId || "",
      envColor: env?.color || "#64748b",
      protocols: extractProjectProtocols(p),
      activeStreams,
      endpointCount: p.endpoints?.length ?? 0,
      schemaCount: p.schemas?.length ?? 0,
      tabCount: w.openTabs().length,
    });
  }
  return list;
});

export const scratchpadTabsSummary = computed(() => scratchpads.openTabs().filter(isRequest));

// Project scratchpads use their owner's environment. Keep the owner with each
// shortcut so selecting a tab never moves it into a different project.
export const homeScratchpads = computed(() =>
  [scratchpads, ...workspaces()].flatMap((owner) =>
    owner.openTabs().filter(isRequest).filter((t) => t.isScratchpad).map((tab) => ({
      tab,
      workspace: owner.key,
      projectName: owner.project()?.name,
    })),
  ).sort((a, b) => b.tab.id.localeCompare(a.tab.id)),
);

export const homeHistory = home.historyEntries;

function refreshHomeHistory() {
  if (!isHome()) return;
  try {
    // An empty project ID lists recent executions across projects and scratchpads.
    homeHistory.set(WorkspaceApi.listHistory("", 4));
  } catch {
    homeHistory.set([]);
  }
}

export const scratchpadStreamCount = computed<number>(() => {
  let count = 0;
  const states = scratchpads.streamStates();
  for (const key of Object.keys(states)) {
    const st = states[key]?.status;
    if (st === "active" || st === "connecting") count += 1;
  }
  return count;
});

export const activeStreamCount = computed<number>(() => {
  let count = 0;
  const states = streamStates();
  for (const key of Object.keys(states)) {
    if (states[key]?.status === "active" || states[key]?.status === "connecting") {
      count += 1;
    }
  }
  return count;
});

// ---------------------------------------------------------------------------
// Helpers & Notifications
// ---------------------------------------------------------------------------

export function notify(title: string, kind: ToastNotice["kind"] = "info", owner = current()) {
  if (owner.closed) return;
  appendConsole(`[${kind}] ${title}`, owner);
  if (owner !== current()) return;
  const id = toastSeq++;
  toasts.update((prev) => [...prev.slice(-3), { id, title, kind }]);
  setTimeout(() => {
    toasts.update((prev) => prev.filter((t) => t.id !== id));
  }, 3600);
}

export function appendConsole(line: string, owner = current()) {
  const ts = new Date().toTimeString().slice(0, 8);
  owner.consoleLogs.update((prev) => [...prev.slice(-250), `${ts} ${line}`]);
}

function mergeWithDefaultSettings(raw?: GlobalSettings | null): GlobalSettings {
  const base = defaultGlobalSettings();
  if (!raw) return base;
  return {
    theme: raw.theme || base.theme,
    fontScale: raw.fontScale && raw.fontScale > 0 ? raw.fontScale : base.fontScale,
    defaultWorkbenchMode: raw.defaultWorkbenchMode || base.defaultWorkbenchMode,
    language: raw.language || base.language,
    checkUpdatesOnStartup: raw.checkUpdatesOnStartup ?? base.checkUpdatesOnStartup,
    proxy: {
      ...base.proxy,
      ...(raw.proxy ?? {}),
    },
    request: {
      ...base.request,
      ...(raw.request ?? {}),
    },
    certificates: {
      caCerts: raw.certificates?.caCerts ?? [],
      clientCerts: raw.certificates?.clientCerts ?? [],
    },
    shortcuts: {
      ...DEFAULT_SHORTCUTS,
      ...(raw.shortcuts ?? {}),
    },
  };
}

export function applyVisualSettings(s: GlobalSettings) {
  const theme = s.theme === "light" || s.theme === "dark" ? s.theme : "system";
  setColorScheme(theme);
  appAppearance.set(colorScheme());
  const scale = s.fontScale && s.fontScale > 0 ? s.fontScale : 1;
  setFontScale(scale);
  const lang = s.language || "zh-CN";
  setAppLanguage(lang);
  setLocale(lang);
}

export function loadGlobalSettingsFromDb() {
  try {
    const loaded = WorkspaceApi.getGlobalSettings();
    const merged = mergeWithDefaultSettings(loaded);
    globalSettings.set(merged);
    applyVisualSettings(merged);
  } catch {
    applyVisualSettings(globalSettings());
  }
}

export function updateGlobalSettings(mutator: (prev: GlobalSettings) => GlobalSettings) {
  const draft = mutator(deepClone(globalSettings()));
  const merged = mergeWithDefaultSettings(draft);
  globalSettings.set(merged);
  applyVisualSettings(merged);
  try {
    const saved = WorkspaceApi.saveGlobalSettings(merged);
    const normalized = mergeWithDefaultSettings(saved);
    globalSettings.set(normalized);
    const lang = normalized.language || "zh-CN";
    setAppLanguage(lang);
    setLocale(lang);
  } catch (err) {
    notify(tr(`保存全局设置失败: ${String(err)}`, `Failed to save global settings: ${String(err)}`), "error");
  }
}

export function resetGlobalSettings() {
  const fresh = defaultGlobalSettings();
  globalSettings.set(fresh);
  applyVisualSettings(fresh);
  try {
    WorkspaceApi.saveGlobalSettings(fresh);
  } catch (err) {
    notify(tr(`重置全局设置失败: ${String(err)}`, `Failed to reset global settings: ${String(err)}`), "error");
  }
}

export function openGlobalSettings(section: SettingsSection = "proxy") {
  settingsModalSection.set(section);
  settingsModalOpen.set(true);
}

export function toggleTheme() {
  const next = colorScheme() === "dark" ? "light" : "dark";
  updateGlobalSettings((s) => ({ ...s, theme: next }));
}

function defaultStreamState(): StreamTabState {
  return {
    status: "idle",
    error: "",
    frames: [],
    aiTelemetry: null,
    mcpTools: [],
    grpcStatus: null,
    grpcMessage: null,
    trailers: [],
  };
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function computeResolvedUrl(ep: EndpointDoc, owner = current()): string {
  const p = owner.project();
  try {
    return WorkspaceApi.previewUrl(p?.rootPath ?? "", owner.activeEnvId(), ep);
  } catch {
    return ep.path ?? "";
  }
}

function computeBodyDiagnostics(ep: EndpointDoc, owner = current()): SchemaDiagnostic[] {
  const p = owner.project();
  const body = ep.body ?? "";
  if (!body.trim() || (ep.bodyType ?? "json") !== "json") return [];
  try {
    return WorkspaceApi.validateBodySchema(
      p?.rootPath ?? "",
      body,
      ep.bodySchemaJson ?? "",
    );
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Project & Environment Initialization
// ---------------------------------------------------------------------------

function selectWorkspace(next: Workspace) {
  navigationVersion++;
  if (next === current()) return;
  const pendingImport = projectHubOpen() && next.project() ? projectHubImport() : null;
  batch(() => {
    current.set(next);
    if (next.project()) lastProjectRoot.set(next.key);
    if (next === home) refreshHomeHistory();
    else homeHistory.set([]);
    toasts.set([]);
    commandOpen.set(false);
    archiveModalTabId.set(null);
    pendingCloseAfterArchiveTabId.set(null);
    projectHubOpen.set(false);
    projectHubImport.set(null);
    projectHubTab.set("open");
    envModalOpen.set(false);
    settingsModalOpen.set(false);
    importModalOpen.set(false);
    exportModalOpen.set(false);
    importTargetFolder.set("collections");
    newEndpointModalOpen.set(false);
    newFolderModalOpen.set(false);
    scratchpadModalOpen.set(false);
    diffModal.update((m) => ({ ...m, open: false, onConfirm: undefined }));
    if (pendingImport) openImportModal("collections", pendingImport);
  });
}

export function openProjectHub(tab: "open" | "create" = "open", format: HomeImportFormat | null = null) {
  projectHubImport.set(format);
  projectHubTab.set(tab);
  archiveModalTabId.set(null);
  projectHubOpen.set(true);
}

export function openHomeImport(format: HomeImportFormat, rootPath?: string) {
  const target = workspaces().find((w) => w.key === rootPath);
  if (target) selectWorkspace(target);
  else if (format !== "curl") return openProjectHub("open", format);
  openImportModal("collections", format);
}

export function showHome() {
  selectWorkspace(home);
}

export function showScratchpads() {
  selectWorkspace(scratchpads);
}

export function openScratchpadFromHome(tabId?: string, workspace = scratchpads.key, send = false) {
  const owner = workspace === scratchpads.key ? scratchpads : workspaces().find((w) => w.key === workspace);
  if (!owner) return;
  selectWorkspace(owner);
  if (!tabId) return;
  const tab = requestTab(owner, tabId);
  if (!tab) return;
  activateTab(tabId);
  // executeActiveAction toggles connections. Never disconnect a running stream here.
  const state = owner.streamStates()[tabId]?.status;
  if (send && !tab.loading && state !== "active" && state !== "connecting") {
    void executeActiveAction(tabId);
  }
}

function applyLoadedProject(owner: Workspace, p: ProjectData, keepFolderTabs = false) {
  if (owner.closed || owner.key !== p.rootPath) return;
  try {
    owner.fingerprint = WorkspaceApi.getProjectFingerprint(owner.key);
  } catch {
    owner.fingerprint = "";
  }
  batch(() => {
    owner.project.set(p);
    owner.activeEnvId.set(p.activeEnvironment || p.defaultEnvironment || p.environments?.[0]?.id || "local");
    if (p.rootPath) {
      const kinds = extractProjectProtocols(p);
      knownProjectProtocols.update((prev) => ({ ...prev, [p.rootPath!]: kinds }));
    }
    try {
      recentProjects.set(WorkspaceApi.listRecentProjects());
      const limit = globalSettings().request?.historyLimit || 80;
      owner.historyEntries.set(WorkspaceApi.listHistory(p.id ?? "", limit));
      owner.importHistoryEntries.set(InteropApi.listImportHistory(p.id ?? "", 50));
    } catch {
      // A project can still be opened without local history.
    }
    owner.openTabs.update((tabs) => {
      const next: WorkbenchTab[] = [];
      for (const t of tabs) {
        if (isSchemaTab(t)) {
          const saved = p.schemas?.find((schema) => schema.relPath === t.schema.relPath);
          next.push(
            saved
              ? !t.hasDraft
                ? { ...t, schema: deepClone(saved), originalSchema: deepClone(saved) }
                : { ...t, originalSchema: deepClone(saved) }
              : t,
          );
          continue;
        }
        if (isProjectSettingsTab(t)) {
          next.push(!t.hasDraft ? { ...t, settings: extractProjectSettingsDoc(p) } : t);
          continue;
        }
        if (isFolderSettingsTab(t)) {
          const saved = p.folders?.find((f) => f.relPath === t.folderPath);
          if (saved) {
            next.push(!t.hasDraft ? { ...t, folder: deepClone(saved) } : t);
          } else if (
            keepFolderTabs || t.hasDraft ||
            (p.endpoints ?? []).some((e) => e.folderPath === t.folderPath)
          ) {
            next.push(t);
          }
          continue;
        }
        const fresh = !t.isScratchpad
          ? p.endpoints?.find((e) => e.relPath === t.relPath)
          : undefined;
        let ep = t.endpoint;
        if (fresh && !t.hasDraft && !t.hasSpecEdits) {
          const chosen = fresh.cases?.find((c) => c.id === t.activeCaseId);
          ep = chosen ? applyCaseToEndpoint(fresh, chosen) : deepClone(fresh);
        } else if (fresh?.bodySchemaRef && fresh.bodySchemaRef === ep.bodySchemaRef) {
          ep = { ...ep, bodySchemaJson: fresh.bodySchemaJson };
        }
        if ((ep.kind ?? "http") === "http" || ep.kind === "ws") {
          ep = { ...ep, pathParams: ensurePathParams(ep.path ?? "", ep.pathParams) };
        }
        next.push({
          ...t,
          endpoint: ep,
          resolvedUrl: computeResolvedUrl(ep, owner),
          diagnostics: computeBodyDiagnostics(ep, owner),
        });
      }
      if (owner.activeTabId() && !next.some((t) => t.id === owner.activeTabId())) {
        owner.activeTabId.set(next[next.length - 1]?.id ?? "");
      }
      if (owner.splitRightTabId() && !next.some((t) => t.id === owner.splitRightTabId())) {
        owner.splitRightTabId.set(null);
      }
      return next;
    });
  });
}

async function openProject(
  load: () => Promise<ProjectData>,
  failure: string,
): Promise<boolean> {
  const version = ++navigationVersion;
  try {
    const p = await load();
    if (!p.rootPath) throw new Error(tr("项目目录为空", "Project directory is empty"));
    // The Rust loader returns a canonical path, including for symlinks.
    const existing = workspaces().find((w) => w.key === p.rootPath);
    const owner = existing ?? createWorkspace(p.rootPath);
    batch(() => {
      if (!existing) {
        applyLoadedProject(owner, p);
        workspaces.update((all) => [...all, owner]);
        const first = p.endpoints?.find((e) => e.kind === "http") ?? p.endpoints?.[0];
        if (first) openEndpointTab(first, "", owner);
      }
      // A slow load must never steal focus from a later selection.
      if (version === navigationVersion) selectWorkspace(owner);
    });
    return true;
  } catch (err) {
    notify(`${failure}: ${String(err)}`, "error");
    return false;
  }
}

export function bootstrapWorkspace() {
  loadGlobalSettingsFromDb();
  try {
    recentProjects.set(WorkspaceApi.listRecentProjects());
  } catch {
    // Recent projects can still be loaded after initDefaultProject succeeds.
  }
  return openProject(
    () => WorkspaceApi.initDefaultProject(),
    tr("加载工作区失败", "Failed to load workspace"),
  );
}

export async function switchProject(rootPath: string): Promise<boolean> {
  const target = rootPath.trim();
  if (!target) return false;
  const existing = workspaces().find((w) => w.key === target);
  if (existing) {
    selectWorkspace(existing);
    return true;
  }
  return openProject(
    () => WorkspaceApi.loadProject(target, null),
    tr("打开项目失败", "Failed to open project"),
  );
}

export function createNewProjectAt(rootPath: string, name: string): Promise<boolean> {
  return openProject(
    () => WorkspaceApi.createProject(rootPath, name),
    tr("创建项目失败", "Failed to create project"),
  );
}

export function requestCloseProject(rootPath: string) {
  const owner = workspaces().find((w) => w.key === rootPath);
  if (!owner) return;
  closingWorkspace.set(owner);
  closeConfirmKind.set("project");
}

export function dismissClose() {
  closeConfirmKind.set(null);
  closingWorkspace.set(null);
  closingSchema.set(null);
  closingRequest.set(null);
  closingSettingsTab.set(null);
  closingTabOwner.set(null);
}

export function confirmCloseProject() {
  const owner = closingWorkspace();
  if (!owner) return;
  const index = workspaces().indexOf(owner);
  const remaining = workspaces().filter((w) => w !== owner);
  owner.closed = true;
  for (const tabId of owner.sessions.keys()) stopStream(tabId, owner);
  batch(() => {
    dismissClose();
    workspaces.set(remaining);
    if (owner === current()) {
      selectWorkspace(remaining[index] ?? remaining[index - 1] ?? home);
    }
  });
}

export function handleProgressiveClose() {
  if (closeConfirmKind() !== null) return;
  const tab = activeWorkbenchTab();
  if (tab) closeTab(tab.id);
  else if (project()) requestCloseProject(current().key);
  else closeConfirmKind.set("app");
}

export async function switchEnvironment(envId: string) {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return;
  try {
    const version = ++owner.environmentVersion;
    const updated = await WorkspaceApi.switchEnvironment(p.rootPath, envId);
    if (version !== owner.environmentVersion) return;
    applyLoadedProject(owner, updated);
    const envName =
      (updated.environments ?? []).find((e) => e.id === envId)?.name ?? envId;
    notify(tr(`已切换环境 -> ${envName}`, `Switched environment -> ${envName}`), "info", owner);
  } catch (err) {
    notify(tr(`切换环境失败: ${String(err)}`, `Failed to switch environment: ${String(err)}`), "error", owner);
  }
}

export async function saveEnvironmentDoc(
  envDoc: EnvironmentDoc,
  activate = false,
): Promise<boolean> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return false;
  try {
    const targetActiveEnv = activate
      ? (envDoc.id || owner.activeEnvId())
      : owner.activeEnvId();
    const updated = await WorkspaceApi.saveEnvironment(
      p.rootPath,
      envDoc,
      targetActiveEnv,
    );
    if (activate && envDoc.id) {
      const version = ++owner.environmentVersion;
      const switched = await WorkspaceApi.switchEnvironment(p.rootPath, envDoc.id);
      if (version !== owner.environmentVersion) return true;
      applyLoadedProject(owner, switched);
      notify(
        tr(
          `已保存并切换环境 -> ${envDoc.name || envDoc.id}`,
          `Saved and switched environment -> ${envDoc.name || envDoc.id}`,
        ),
        "success",
        owner,
      );
    } else {
      applyLoadedProject(owner, updated);
      notify(
        tr(
          `已保存环境 YAML: ${envDoc.name || envDoc.id}`,
          `Saved environment YAML: ${envDoc.name || envDoc.id}`,
        ),
        "success",
        owner,
      );
    }
    return true;
  } catch (err) {
    notify(tr(`保存环境失败: ${String(err)}`, `Failed to save environment: ${String(err)}`), "error", owner);
    return false;
  }
}

export async function saveLocalSecretsMap(secrets: Record<string, string>) {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return;
  try {
    const updated = await WorkspaceApi.saveLocalSecrets(
      p.rootPath,
      owner.activeEnvId(),
      secrets,
    );
    applyLoadedProject(owner, updated);
    notify(
      tr(
        "已保存本地密钥 (.env.local，已加入 .gitignore)",
        "Saved local secrets (.env.local, added to .gitignore)",
      ),
      "success",
      owner,
    );
  } catch (err) {
    notify(tr(`保存密钥失败: ${String(err)}`, `Failed to save secrets: ${String(err)}`), "error", owner);
  }
}

export async function setRuntimeVariable(key: string, value: string) {
  const owner = current();
  const p = owner.project();
  if (!p?.id || !p.rootPath) return;
  WorkspaceApi.setRuntimeVar(p.id, owner.activeEnvId(), key, value);
  const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
  applyLoadedProject(owner, updated);
}

export async function deleteRuntimeVariable(key: string) {
  const owner = current();
  const p = owner.project();
  if (!p?.id || !p.rootPath) return;
  WorkspaceApi.deleteRuntimeVar(p.id, owner.activeEnvId(), key);
  const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
  applyLoadedProject(owner, updated);
}

// ---------------------------------------------------------------------------
// Tab Management, 4-Mode Workbench, Case Loading & Layer-1 SQLite Drafts
// ---------------------------------------------------------------------------

export function openEndpointTab(ep: EndpointDoc, caseId = "", owner = current()) {
  const { project, openTabs, activeTabId } = owner;
  const relPath = ep.relPath ?? "";
  const existing = requestByPath(owner, relPath);
  if (existing) {
    if (owner === current()) activateTab(existing.id);
    else activeTabId.set(existing.id);
    if (owner === current() && caseId && existing.activeCaseId !== caseId) {
      selectTabCase(existing.id, caseId);
    }
    return;
  }

  let effective = deepClone(ep);
  let hasDraft = false;

  if (caseId) {
    const chosen = (ep.cases ?? []).find((c) => c.id === caseId);
    if (chosen) {
      effective = applyCaseToEndpoint(effective, chosen);
    }
  }

  // Check Layer-1 SQLite draft (never touches Git YAML)
  const p = project();
  if (p?.id && relPath) {
    try {
      const savedDraft = WorkspaceApi.getWorkingDraft(p.id, relPath, caseId);
      if (savedDraft) {
        const parsed = JSON.parse(savedDraft) as Partial<EndpointDoc>;
        effective = { ...effective, ...parsed };
        hasDraft = true;
      }
    } catch {
      // ignore corrupted draft
    }
  }

  if ((effective.kind ?? "http") === "http" || effective.kind === "ws") {
    effective.pathParams = ensurePathParams(effective.path ?? "", effective.pathParams);
  }

  const rawMode = globalSettings().defaultWorkbenchMode;
  const initialMode: WorkbenchMode =
    rawMode === "split" || rawMode === "debug" || rawMode === "doc" ? rawMode : "blended";

  const tabId = `tab:${relPath || Date.now()}`;
  const tab: OpenTab = {
    id: tabId,
    relPath,
    isScratchpad: !relPath,
    mode: initialMode,
    activeCaseId: caseId,
    hasDraft,
    hasSpecEdits: false,
    endpoint: effective,
    loading: false,
    error: "",
    resolvedUrl: computeResolvedUrl(effective, owner),
    diagnostics: computeBodyDiagnostics(effective, owner),
    grpcServices: [],
  };

  batch(() => {
    openTabs.update((prev) => [...prev, tab]);
    activeTabId.set(tabId);
  });

  if (effective.kind === "grpc") {
    void discoverGrpcForTab(tabId, owner);
  }
}

export function createScratchpadTab(
  kind: ProtocolKind = "http",
  initialDoc?: EndpointDoc,
): string {
  if (isHome()) showScratchpads();
  const id = `scratch:${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  const ep: EndpointDoc = initialDoc
    ? { ...deepClone(initialDoc), relPath: "" }
    : {
        relPath: "",
        folderPath: "",
        kind,
        name: `Scratchpad ${kind.toUpperCase()}`,
        status: "developing",
        method: kind === "aisse" ? "POST" : kind === "http" ? "GET" : kind.toUpperCase(),
        service: kind === "grpc" ? "order_grpc" : "",
        path:
          kind === "ws"
            ? "wss://echo.websocket.events"
            : kind === "aisse"
              ? "https://api.openai.com/v1/chat/completions"
              : kind === "mcp"
                ? "http://127.0.0.1:3001/mcp"
                : kind === "grpc"
                  ? "order/v1/order.proto"
                  : "https://httpbin.org/get",
        bodyType: "json",
        body:
          kind === "aisse"
            ? JSON.stringify(
                {
                  model: "gpt-4.1",
                  stream: true,
                  messages: [{ role: "user", content: "Hello Wiredeck!" }],
                },
                null,
                2,
              )
            : kind === "ws"
              ? '{\n  "ping": "hello"\n}'
              : kind === "grpc"
                ? "{\n  \n}"
                : "",
        headers: [],
        pathParams: [],
        query: [],
        aiAdapter: "openai-chat",
        mcpTransportType: "streamable_http",
        grpcSchemaMode: "proto_file",
      };
  if ((ep.kind ?? "http") === "http" || ep.kind === "ws") {
    ep.pathParams = ensurePathParams(ep.path ?? "", ep.pathParams);
  }

  const tab: OpenTab = {
    id,
    relPath: "",
    isScratchpad: true,
    mode: "debug",
    activeCaseId: "",
    hasDraft: true,
    hasSpecEdits: false,
    endpoint: ep,
    loading: false,
    error: "",
    resolvedUrl: computeResolvedUrl(ep),
    diagnostics: computeBodyDiagnostics(ep),
    grpcServices: [],
  };

  batch(() => {
    workbenchTabs.update((prev) => [...prev, tab]);
    activeTabId.set(id);
  });
  return id;
}

export function closeTab(tabId: string, owner = current()) {
  const tab = owner.openTabs().find((t) => t.id === tabId);
  if (!tab) return;
  if (isSchemaTab(tab)) {
    if (tab.saving) return;
    if (tab.hasDraft) {
      closingTabOwner.set(owner);
      closingSchema.set(tab);
      closeConfirmKind.set("schema");
      return;
    }
  } else if (isProjectSettingsTab(tab) || isFolderSettingsTab(tab)) {
    if (tab.saving) return;
    if (tab.hasDraft) {
      closingTabOwner.set(owner);
      closingSettingsTab.set(tab);
      closeConfirmKind.set("settings-tab");
      return;
    }
  } else if (tab.hasDraft || tab.hasSpecEdits) {
    closingTabOwner.set(owner);
    closingRequest.set(tab);
    closeConfirmKind.set("request");
    return;
  }
  removeTab(tabId, owner);
}

export function discardSchemaTab() {
  const tab = closingSchema();
  const owner = closingTabOwner() ?? current();
  dismissClose();
  if (tab) removeTab(tab.id, owner);
}

export function discardSettingsTab() {
  const tab = closingSettingsTab();
  const owner = closingTabOwner() ?? current();
  dismissClose();
  if (tab) removeTab(tab.id, owner);
}

export async function saveAndCloseSettingsTab() {
  const tab = closingSettingsTab();
  const owner = closingTabOwner() ?? current();
  dismissClose();
  if (!tab) return;
  const saved = isProjectSettingsTab(tab)
    ? await saveProjectSettingsTab(owner)
    : await saveFolderSettingsTab(tab.id, owner);
  if (saved) removeTab(tab.id, owner);
}

export function discardRequestTab() {
  const tab = closingRequest();
  const owner = closingTabOwner() ?? current();
  dismissClose();
  if (!tab) return;
  if (!tab.isScratchpad && tab.relPath) {
    const pid = owner.project()?.id;
    if (pid) {
      try {
        WorkspaceApi.deleteWorkingDraft(pid, tab.relPath, tab.activeCaseId);
      } catch {
        // ignore draft deletion failure
      }
    }
  }
  removeTab(tab.id, owner);
}

export async function saveAndCloseRequestTab() {
  const tab = closingRequest();
  const owner = closingTabOwner() ?? current();
  dismissClose();
  if (!tab) return;
  if (tab.isScratchpad || !owner.project()?.rootPath) {
    if (owner !== current()) selectWorkspace(owner);
    pendingCloseAfterArchiveTabId.set(tab.id);
    openArchiveScratchpadModal(tab.id);
    return;
  }
  if (owner !== current()) selectWorkspace(owner);
  if (tab.hasSpecEdits) {
    await commitEndpointSpec(tab.id, tab.endpoint);
    if (!requestTab(owner, tab.id)?.hasSpecEdits) {
      removeTab(tab.id, owner);
    }
  } else {
    await saveCurrentCase(tab.id);
    if (!requestTab(owner, tab.id)?.hasDraft) {
      removeTab(tab.id, owner);
    }
  }
}

function removeTab(tabId: string, owner: Workspace) {
  const { openTabs, activeTabId, splitRightTabId } = owner;
  stopStream(tabId, owner);
  owner.unaryResults.update((prev) => {
    if (!(tabId in prev)) return prev;
    const next = { ...prev };
    delete next[tabId];
    return next;
  });
  owner.streamStates.update((prev) => {
    if (!(tabId in prev)) return prev;
    const next = { ...prev };
    delete next[tabId];
    return next;
  });
  openTabs.update((prev) => {
    const next = prev.filter((t) => t.id !== tabId);
    if (activeTabId() === tabId) {
      activeTabId.set(next[next.length - 1]?.id ?? "");
    }
    if (splitRightTabId() === tabId || splitRightTabId() === activeTabId()) {
      splitRightTabId.set(null);
    }
    return next;
  });
  if (owner === scratchpads && owner === current() && !openTabs().length) showHome();
}

export function toggleSplitRightTab() {
  if (splitRightTabId()) {
    splitRightTabId.set(null);
    return;
  }
  const tabs = workbenchTabs();
  const cur = activeTabId();
  const other = tabs.find((t) => t.id !== cur);
  if (other) {
    splitRightTabId.set(other.id);
  } else {
    notify(
      tr("再打开一个标签页即可左右分屏对照", "Open another tab to compare side-by-side"),
      "info",
    );
  }
}

export function setTabMode(tabId: string, mode: WorkbenchMode) {
  workbenchTabs.update((tabs) =>
    tabs.map((t) => (isRequest(t) && t.id === tabId ? { ...t, mode } : t)),
  );
}

function applyCaseToEndpoint(base: EndpointDoc, chosen: SavedCase): EndpointDoc {
  const next = deepClone(base);
  if (chosen.bodyType) next.bodyType = chosen.bodyType;
  if (chosen.bodyType || chosen.body) {
    next.body = chosen.body ?? "";
  }
  // Merge case overrides into pathParams, headers & query preserving spec docs
  for (const cp of chosen.pathParams ?? []) {
    const existing = (next.pathParams ?? []).find((p) => p.key === cp.key);
    if (existing) {
      existing.value = cp.value;
      existing.enabled = true;
    } else {
      next.pathParams = [...(next.pathParams ?? []), { ...cp, enabled: true, required: true }];
    }
  }
  for (const ch of chosen.headers ?? []) {
    const existing = (next.headers ?? []).find((h) => h.key === ch.key);
    if (existing) {
      existing.value = ch.value;
      existing.enabled = true;
    } else {
      next.headers = [...(next.headers ?? []), { ...ch, enabled: true }];
    }
  }
  for (const cq of chosen.query ?? []) {
    const existing = (next.query ?? []).find((q) => q.key === cq.key);
    if (existing) {
      existing.value = cq.value;
      existing.enabled = true;
    } else {
      next.query = [...(next.query ?? []), { ...cq, enabled: true }];
    }
  }
  for (const [k, v] of Object.entries(chosen.variables ?? {})) {
    const existingPath = (next.pathParams ?? []).find((p) => p.key === k);
    if (existingPath) {
      existingPath.value = v;
      existingPath.enabled = true;
    }
    const existing = (next.query ?? []).find((q) => q.key === k);
    if (existing) {
      existing.value = v;
      existing.enabled = true;
    }
  }
  if ((chosen.assertions ?? []).length > 0) {
    next.pipeline = {
      ...(next.pipeline ?? {}),
      assertions: deepClone(chosen.assertions ?? []),
    };
  }
  return next;
}

export function selectTabCase(tabId: string, caseId: string) {
  const p = project();
  workbenchTabs.update((tabs) =>
    tabs.map((t) => {
      if (!isRequest(t) || t.id !== tabId) return t;
      const diskEp = (p?.endpoints ?? []).find((e) => e.relPath === t.relPath) ?? t.endpoint;
      let nextEp = deepClone(diskEp);
      if (caseId) {
        const chosen = (diskEp.cases ?? []).find((c) => c.id === caseId);
        if (chosen) {
          nextEp = applyCaseToEndpoint(nextEp, chosen);
        }
      }
      let hasDraft = false;
      if (p?.id && t.relPath) {
        try {
          const saved = WorkspaceApi.getWorkingDraft(p.id, t.relPath, caseId);
          if (saved) {
            nextEp = { ...nextEp, ...(JSON.parse(saved) as Partial<EndpointDoc>) };
            hasDraft = true;
          }
        } catch {
          // ignore
        }
      }
      if ((nextEp.kind ?? "http") === "http" || nextEp.kind === "ws") {
        nextEp.pathParams = ensurePathParams(nextEp.path ?? "", nextEp.pathParams);
      }
      return {
        ...t,
        activeCaseId: caseId,
        bodyDrafts: undefined,
        hasDraft,
        endpoint: nextEp,
        resolvedUrl: computeResolvedUrl(nextEp),
        diagnostics: computeBodyDiagnostics(nextEp),
      };
    }),
  );
}

/** Mutates debug values in Layer 1 SQLite Working Draft (ZERO Git YAML writes). */
export function updateTabDraft(
  tabId: string,
  mutator: (ep: EndpointDoc) => EndpointDoc,
  marksSpecEdit = false,
  owner = current(),
) {
  const p = owner.project();
  owner.openTabs.update((tabs) =>
    tabs.map((t) => {
      if (!isRequest(t) || t.id !== tabId) return t;
      const nextEp = mutator(deepClone(t.endpoint));
      const oldType = bodyType(t.endpoint.bodyType);
      const nextType = bodyType(nextEp.bodyType);
      let bodyDrafts = t.bodyDrafts;
      if (nextType !== oldType) {
        bodyDrafts = { ...bodyDrafts, [oldType]: t.endpoint.body ?? "" };
        nextEp.body = bodyDrafts[nextType] ?? "";
      }
      if (p?.id && t.relPath && !marksSpecEdit) {
        try {
          const draftPayload = JSON.stringify({
            method: nextEp.method,
            service: nextEp.service,
            path: nextEp.path,
            pathParams: nextEp.pathParams,
            headers: nextEp.headers,
            query: nextEp.query,
            bodyType: nextEp.bodyType,
            body: nextEp.body,
            auth: nextEp.auth,
            aiAdapter: nextEp.aiAdapter,
            aiMcpMounts: nextEp.aiMcpMounts,
            mcpTransportType: nextEp.mcpTransportType,
            mcpCommand: nextEp.mcpCommand,
            mcpArgs: nextEp.mcpArgs,
            mcpUrl: nextEp.mcpUrl,
            grpcService: nextEp.grpcService,
            grpcMethod: nextEp.grpcMethod,
            grpcCallType: nextEp.grpcCallType,
            grpcSchemaMode: nextEp.grpcSchemaMode,
            grpcProtoFile: nextEp.grpcProtoFile,
            pipeline: nextEp.pipeline,
          });
          WorkspaceApi.saveWorkingDraft(p.id, t.relPath, t.activeCaseId, draftPayload);
        } catch {
          // ignore
        }
      }
      return {
        ...t,
        endpoint: nextEp,
        bodyDrafts,
        hasDraft: marksSpecEdit ? t.hasDraft : true,
        hasSpecEdits: marksSpecEdit ? true : t.hasSpecEdits,
        resolvedUrl: computeResolvedUrl(nextEp, owner),
        diagnostics: computeBodyDiagnostics(nextEp, owner),
      };
    }),
  );
}

/** Resets Layer-1 local SQLite draft back to disk YAML / Case state. */
export function resetTabDraft(tabId: string) {
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
  if (!tab || !p?.id || !tab.relPath) return;
  try {
    WorkspaceApi.deleteWorkingDraft(p.id, tab.relPath, tab.activeCaseId);
  } catch {
    // ignore
  }
  selectTabCase(tabId, tab.activeCaseId);
  notify(
    tr("已重置本地草稿，恢复磁盘 YAML 状态", "Reset local draft and restored disk YAML"),
    "info",
  );
}

/** Layer 2: Saves debug values to YAML `cases:` ONLY without altering `spec:`. */
export async function saveCurrentCase(tabId: string, customName?: string) {
  const owner = current();
  const p = owner.project();
  const tab = requestTab(owner, tabId);
  if (!tab) return;
  if (!p?.rootPath || tab.isScratchpad) {
    // Open archive dialog so user can pick target folder & slug in project
    openArchiveScratchpadModal(tabId);
    return;
  }

  const ep = tab.endpoint;
  const caseId =
    customName
      ? `case_${Date.now()}`
      : tab.activeCaseId || ep.cases?.[0]?.id || "default_case";
  const existingCase = (ep.cases ?? []).find((c) => c.id === caseId);
  const caseName =
    customName ||
    existingCase?.name ||
    `${tr("用例", "Case")} ${(ep.cases?.length ?? 0) + 1}`;

  const savedCase: SavedCase = {
    id: caseId,
    name: caseName,
    pathParams: (ep.pathParams ?? []).filter((p) => p.enabled && (p.key ?? "").trim()),
    headers: (ep.headers ?? []).filter((h) => h.enabled && (h.key ?? "").trim()),
    query: (ep.query ?? []).filter((q) => q.enabled && (q.key ?? "").trim()),
    body: ep.body ?? "",
    bodyType: ep.kind === "http" ? bodyType(ep.bodyType) : "",
    variables: {},
    assertions: ep.pipeline?.assertions ?? [],
  };

  try {
    const updated = await WorkspaceApi.saveEndpointCase(
      p.rootPath,
      tab.relPath,
      savedCase,
      owner.activeEnvId(),
    );
    if (p.id) {
      WorkspaceApi.deleteWorkingDraft(p.id, tab.relPath, tab.activeCaseId);
    }
    owner.openTabs.update((tabs) =>
      tabs.map((t) =>
        t.id === tabId ? { ...t, activeCaseId: caseId, hasDraft: false } : t,
      ),
    );
    applyLoadedProject(owner, updated);
    notify(
      tr(
        `已保存用例「${caseName}」至 YAML (未改动文档 Spec)`,
        `Saved case "${caseName}" to YAML (Spec unchanged)`,
      ),
      "success",
      owner,
    );
  } catch (err) {
    notify(tr(`保存用例失败: ${String(err)}`, `Failed to save case: ${String(err)}`), "error", owner);
  }
}

/** Layer 3: Previews YAML Diff in `<DiffView>` before syncing draft/response changes into `spec:`. */
export function openSpecSyncPreview(tabId: string, endpointOverride?: EndpointDoc) {
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
  if (!tab || !p?.rootPath) return;
  const targetEp = endpointOverride ?? tab.endpoint;

  if (tab.isScratchpad) {
    void archiveScratchpadToProject(tabId);
    return;
  }

  try {
    const preview = WorkspaceApi.previewSpecSync(p.rootPath, targetEp);
    diffModal.set({
      open: true,
      title: tr(
        `同步至接口文档 Spec · ${targetEp.name}`,
        `Sync to Endpoint Spec · ${targetEp.name}`,
      ),
      oldLabel: tr(
        `${tab.relPath} (当前磁盘 YAML)`,
        `${tab.relPath} (Current Disk YAML)`,
      ),
      newLabel: tr(
        `${tab.relPath} (同步后 YAML)`,
        `${tab.relPath} (Synced YAML)`,
      ),
      oldValue: preview.oldYaml ?? "",
      newValue: preview.newYaml ?? "",
      language: "yaml",
      confirmLabel: tr("确认写入 YAML 文档", "Write to YAML Spec"),
      onConfirm: () => {
        void commitEndpointSpec(tabId, targetEp);
      },
    });
  } catch (err) {
    notify(
      tr(`生成 YAML 预览失败: ${String(err)}`, `Failed to generate YAML preview: ${String(err)}`),
      "error",
    );
  }
}

export async function commitEndpointSpec(tabId: string, ep: EndpointDoc) {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return;
  try {
    const updated = await WorkspaceApi.saveEndpointSpec(p.rootPath, ep, owner.activeEnvId());
    const tab = requestTab(owner, tabId);
    if (tab && p.id && tab.relPath) {
      WorkspaceApi.deleteWorkingDraft(p.id, tab.relPath, tab.activeCaseId);
    }
    owner.openTabs.update((tabs) =>
      tabs.map((t) =>
        t.id === tabId ? { ...t, endpoint: ep, hasDraft: false, hasSpecEdits: false } : t,
      ),
    );
    if (owner === current()) diffModal.update((m) => ({ ...m, open: false }));
    applyLoadedProject(owner, updated);
    notify(
      tr(
        `已同步接口文档至 ${ep.relPath || ep.name}`,
        `Synced endpoint spec to ${ep.relPath || ep.name}`,
      ),
      "success",
      owner,
    );
  } catch (err) {
    notify(
      tr(`写入 YAML 文档失败: ${String(err)}`, `Failed to write YAML spec: ${String(err)}`),
      "error",
      owner,
    );
  }
}

export function openArchiveScratchpadModal(tabId: string) {
  if (!project() && !openProjects().length) {
    notify(
      tr(
        "请先打开项目，再从项目菜单回到速调请求进行归档。",
        "Open a project first, then return to Scratchpad from the project menu to archive.",
      ),
    );
    projectHubOpen.set(true);
    return;
  }
  archiveModalTabId.set(tabId);
  projectHubOpen.set(true);
}

export async function archiveScratchpadToProject(
  tabId: string,
  folderPath = "collections/general",
  slug = "",
  customName = "",
  targetRoot?: string,
) {
  const owner = current();
  const target = owner === scratchpads ? workspaces().find((w) => w.key === targetRoot) : owner;
  const p = target?.project();
  const tab = requestTab(owner, tabId);
  if (!target || !p?.rootPath || !tab) return;
  const ep = deepClone(tab.endpoint);
  if (customName.trim()) {
    ep.name = customName.trim();
  }
  const targetFolder = ep.kind === "mcp" ? "mcp" : folderPath || "collections/general";
  try {
    const updated = await WorkspaceApi.archiveScratchpad(
      p.rootPath,
      targetFolder,
      slug,
      ep,
      target.activeEnvId(),
    );
    const created =
      (updated.endpoints ?? []).find((e) => e.name === ep.name && e.folderPath === targetFolder) ??
      (updated.endpoints ?? []).find((e) => e.name === ep.name);
    const closeAfterArchive = pendingCloseAfterArchiveTabId() === tabId;
    if (closeAfterArchive) pendingCloseAfterArchiveTabId.set(null);

    // A standalone scratchpad stays independent of the saved copy (unless archiving from close prompt).
    if (owner !== target) {
      applyLoadedProject(target, updated);
      if (closeAfterArchive) {
        removeTab(tabId, owner);
      }
      if (owner === current() && !target.closed) {
        selectWorkspace(target);
        if (created) openEndpointTab(created);
        notify(tr(`已保存至「${p.name}」`, `Saved to "${p.name}"`), "success");
      }
      return;
    }
    owner.openTabs.update((tabs) =>
      tabs.map((t) =>
        isRequest(t) && t.id === tabId
          ? {
              ...t,
              isScratchpad: false,
              relPath: created?.relPath ?? t.relPath,
              endpoint: created ?? ep,
              hasDraft: false,
              hasSpecEdits: false,
            }
          : t,
      ),
    );
    if (owner === current()) {
      archiveModalTabId.set(null);
      projectHubOpen.set(false);
    }
    applyLoadedProject(owner, updated);
    if (closeAfterArchive) {
      removeTab(tabId, owner);
    }
    notify(
      tr(
        `已归档至项目: ${created?.relPath ?? ep.name}`,
        `Archived to project: ${created?.relPath ?? ep.name}`,
      ),
      "success",
      owner,
    );
  } catch (err) {
    notify(tr(`归档失败: ${String(err)}`, `Failed to archive: ${String(err)}`), "error", owner);
  }
}

export type EndpointBatchAction =
  | { action: "status"; value: EndpointStatus }
  | { action: "move"; value: string }
  | { action: "delete"; value: "" };

export function endpointsInFolder(endpoints: EndpointDoc[], folder: string) {
  const prefix = folder + "/";
  return endpoints.filter((ep) => ep.folderPath === folder || ep.folderPath?.startsWith(prefix));
}

// Tab IDs and transient results are keyed by the on-disk path. Keep them together on a move.
function moveEndpointTabs(owner: Workspace, paths: Set<string>, folder: string) {
  const moved = new Map<string, string>();
  owner.openTabs.update((tabs) => tabs.map((tab) => {
    if (!isRequest(tab) || !paths.has(tab.relPath)) return tab;
    const relPath = folder + tab.relPath.slice(tab.relPath.lastIndexOf("/"));
    const id = `tab:${relPath}`;
    moved.set(tab.id, id);
    return { ...tab, id, relPath, endpoint: { ...tab.endpoint, relPath, folderPath: folder } };
  }));
  owner.activeTabId.update((id) => moved.get(id) ?? id);
  owner.splitRightTabId.update((id) => id ? moved.get(id) ?? id : null);
  const rekey = <T>(values: Record<string, T>) => {
    const next = { ...values };
    for (const [from, to] of moved) {
      if (from === to || !(from in next)) continue;
      next[to] = next[from];
      delete next[from];
    }
    return next;
  };
  owner.unaryResults.update(rekey);
  owner.streamStates.update(rekey);
  expandFolderAncestorsInSidebar(owner, folder);
}

export function editEndpoints(paths: string[], change: EndpointBatchAction) {
  return applyBatch(paths, change);
}

async function applyBatch(
  paths: string[],
  change: EndpointBatchAction | { action: "deleteFolders"; roots: string[]; folders: Set<string> },
): Promise<boolean> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath || owner.editingEndpoints() || (!paths.length && change.action !== "deleteFolders")) return false;
  const selected = new Set(paths);
  for (const tab of owner.openTabs()) {
    if (change.action === "deleteFolders" && isFolderSettingsTab(tab) &&
        change.folders.has(tab.folderPath) && (tab.hasDraft || tab.saving)) {
      notify(tr(`请先保存或丢弃「${tab.folder.name}」的目录设置`, `Save or discard folder settings for “${tab.folder.name}” first`), "warn", owner);
      return false;
    }
    if (!isRequest(tab) || !selected.has(tab.relPath)) continue;
    if (tab.hasSpecEdits || tab.hasDraft) {
      notify(tr(`请先保存或丢弃「${tab.endpoint.name}」的修改`, `Save or discard changes to “${tab.endpoint.name}” first`), "warn", owner);
      return false;
    }
    const stream = owner.streamStates()[tab.id]?.status;
    if (tab.loading || stream === "active" || stream === "connecting") {
      notify(tr(`请先停止「${tab.endpoint.name}」的请求`, `Stop the request for “${tab.endpoint.name}” first`), "warn", owner);
      return false;
    }
  }

  owner.editingEndpoints.set(true);
  try {
    // A different editor or a Git checkout may have replaced files since the user selected them.
    if (owner.fingerprint && WorkspaceApi.getProjectFingerprint(p.rootPath) !== owner.fingerprint) {
      const refreshed = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
      applyLoadedProject(owner, refreshed);
      notify(tr(
        "项目文件已变更，已刷新列表。请重新选择。",
        "Project files changed. The list was refreshed. Review your selection again.",
      ), "warn", owner);
      return false;
    }
    const updated = change.action === "deleteFolders"
      ? await WorkspaceApi.deleteFolders(p.rootPath, change.roots, owner.activeEnvId())
      : await WorkspaceApi.batchEditEndpoints(p.rootPath, paths, change.action, change.value, owner.activeEnvId());
    if (owner.closed) return true;
    batch(() => {
      if (change.action === "delete" || change.action === "deleteFolders") {
        for (const tab of owner.openTabs()) {
          const removedFolder = change.action === "deleteFolders" && isFolderSettingsTab(tab) &&
            change.folders.has(tab.folderPath);
          if (removedFolder || (isRequest(tab) && selected.has(tab.relPath))) removeTab(tab.id, owner);
        }
        if (change.action === "deleteFolders") {
          owner.sidebar.userExpandedIds.update((ids) =>
            ids?.filter((id) => !id.startsWith("folder:") || !change.folders.has(id.slice(7))) ?? null);
          if (change.folders.has(owner.newEndpointDefaultFolder())) owner.newEndpointDefaultFolder.set("collections");
          if (change.folders.has(owner.sidebar.runnerFolder())) owner.sidebar.runnerFolder.set("");
        }
      } else if (change.action === "move") {
        moveEndpointTabs(owner, selected, change.value);
      }
      // Moving the last endpoint out leaves the folder in place, even without _folder.yaml.
      applyLoadedProject(owner, updated, true);
    });
    const count = paths.length;
    if (change.action === "deleteFolders") {
      const n = change.folders.size;
      notify(tr(`已删除 ${n} 个目录、${count} 个接口`, `Deleted ${n} folders and ${count} endpoints`), "success", owner);
      return true;
    }
    notify(change.action === "delete"
      ? tr(`已删除 ${count} 个接口`, `Deleted ${count} endpoints`)
      : change.action === "move"
        ? tr(`已移动 ${count} 个接口至 ${change.value}`, `Moved ${count} endpoints to ${change.value}`)
        : tr(`已更新 ${count} 个接口的状态`, `Updated status for ${count} endpoints`), "success", owner);
    return true;
  } catch (err) {
    notify(tr(`批量操作失败 · ${String(err)}`, `Bulk action failed · ${String(err)}`), "error", owner);
    return false;
  } finally {
    owner.editingEndpoints.set(false);
  }
}

export async function deleteEndpointFromProject(relPath: string) {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath || !relPath) return;
  try {
    const updated = await WorkspaceApi.deleteEndpoint(p.rootPath, relPath, owner.activeEnvId());
    const tabToClose = requestByPath(owner, relPath);
    if (tabToClose) {
      removeTab(tabToClose.id, owner);
    }
    applyLoadedProject(owner, updated);
    notify(tr(`已删除接口文件: ${relPath}`, `Deleted endpoint file: ${relPath}`), "info", owner);
  } catch (err) {
    notify(
      tr(`删除接口失败: ${String(err)}`, `Failed to delete endpoint: ${String(err)}`),
      "error",
      owner,
    );
  }
}

export async function checkExternalProjectChanges(forceReload = false) {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return;
  try {
    const fp = WorkspaceApi.getProjectFingerprint(p.rootPath);
    const changed = owner.fingerprint && fp !== owner.fingerprint;
    if (forceReload || changed) {
      const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
      applyLoadedProject(owner, updated);
      notify(
        changed
          ? tr(
              "检测到磁盘 YAML / .proto 变更，已自动热重载项目（本地草稿已保留）",
              "Detected disk YAML / .proto changes and reloaded project (local drafts preserved)",
            )
          : tr("已重新扫描磁盘 YAML 项目资产", "Rescanned disk YAML project assets"),
        "info",
        owner,
      );
    }
    owner.fingerprint = fp;
  } catch (err) {
    notify(
      tr(`扫描磁盘变更失败: ${String(err)}`, `Failed to scan disk changes: ${String(err)}`),
      "error",
      owner,
    );
  }
}

export async function createEndpointInProject(name: string, kind: ProtocolKind, folderPath: string) {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return;
  const ep: EndpointDoc = {
    relPath: "",
    folderPath: kind === "mcp" ? "mcp" : folderPath || "collections/order",
    kind,
    name: name.trim() || `New ${kind.toUpperCase()}`,
    status: "developing",
    service:
      kind === "aisse"
        ? "ai_gateway"
        : kind === "ws"
          ? "quote_ws"
          : kind === "grpc"
            ? "order_grpc"
            : "",
    method:
      kind === "http"
        ? "GET"
        : kind === "aisse"
          ? "POST"
          : kind.toUpperCase(),
    path:
      kind === "ws"
        ? "/ws"
        : kind === "aisse"
          ? "/v1/chat/completions"
          : kind === "grpc"
            ? "/order.v1.OrderService/GetOrder"
            : "/v1/example",
    description: tr(
      "在此补充接口业务说明与接入注意事项。",
      "Add endpoint documentation and integration notes here.",
    ),
    auth: { authType: "inherit" },
    bodyType: "json",
    body: kind === "aisse"
      ? '{\n  "model": "{{llm_model}}",\n  "stream": true,\n  "messages": [\n    { "role": "user", "content": "{{user_question}}" }\n  ]\n}'
      : "{}",
    aiAdapter: "openai-chat",
    mcpTransportType: "streamable_http",
    mcpUrl: "http://127.0.0.1:3001/mcp",
    grpcSchemaMode: "proto_file",
    grpcProtoFile: "order/v1/order.proto",
    grpcCallType: "unary",
  };
  try {
    const updated = await WorkspaceApi.saveEndpointSpec(p.rootPath, ep, owner.activeEnvId());
    applyLoadedProject(owner, updated);
    const created = (updated.endpoints ?? []).find((e) => e.name === ep.name);
    if (created && !owner.closed) openEndpointTab(created, "", owner);
    notify(
      tr(
        `已新建 ${kind.toUpperCase()} 接口: ${ep.name}`,
        `Created ${kind.toUpperCase()} endpoint: ${ep.name}`,
      ),
      "success",
      owner,
    );
  } catch (err) {
    notify(
      tr(`新建接口失败: ${String(err)}`, `Failed to create endpoint: ${String(err)}`),
      "error",
      owner,
    );
  }
}

let newSchemaSeq = 0;

export function isSameSchemaDoc(a: SchemaDoc, b: SchemaDoc): boolean {
  return (
    (a.name ?? "") === (b.name ?? "") &&
    (a.description ?? "") === (b.description ?? "") &&
    (a.schemaJson ?? "") === (b.schemaJson ?? "")
  );
}

export function canDiscardSchemaEdits(tab: SchemaTab): boolean {
  if (tab.saving) return false;
  if (!isSameSchemaDoc(tab.schema, tab.originalSchema)) return true;
  return Boolean(tab.originalSchema.relPath || tab.schema.relPath) && tab.hasDraft;
}

export function openSchemaTab(schema?: SchemaDoc) {
  const p = project();
  if (!p) return openProjectHub();
  const models = workbenchTabs().filter(isSchemaTab);
  if (schema?.relPath) {
    const existing = models.find(
      (t) => t.schema.relPath === schema.relPath || t.originalSchema.relPath === schema.relPath,
    );
    if (existing) return activateTab(existing.id);
  }
  const names = new Set([...(p.schemas ?? []), ...models.map((t) => t.schema)].map((s) => s.name));
  let number = (p.schemas?.length ?? 0) + 1;
  while (names.has(`Model${number}`)) number++;
  const initialSchema: SchemaDoc = schema
    ? deepClone(schema)
    : {
        relPath: "",
        name: `Model${number}`,
        description: "",
        schemaJson: JSON.stringify(
          {
            type: "object",
            required: ["id"],
            properties: {
              id: { type: "string", description: tr("唯一标识", "Unique identifier") },
            },
          },
          null,
          2,
        ),
      };
  const tab: SchemaTab = {
    id: schema?.relPath ? `schema:${schema.relPath}` : `new-schema:${++newSchemaSeq}`,
    schema: deepClone(initialSchema),
    originalSchema: deepClone(initialSchema),
    hasDraft: !schema,
    saving: false,
    error: "",
  };
  batch(() => {
    workbenchTabs.update((tabs) => [...tabs, tab]);
    activateTab(tab.id);
  });
}

export function editSchemaTab(id: string, patch: Partial<SchemaDoc>) {
  workbenchTabs.update((tabs) =>
    tabs.map((t) => {
      if (!isSchemaTab(t) || t.id !== id) return t;
      const nextSchema = { ...t.schema, ...patch };
      const isPersisted = Boolean(t.originalSchema.relPath || nextSchema.relPath);
      const hasDraft = isPersisted ? !isSameSchemaDoc(nextSchema, t.originalSchema) : true;
      return { ...t, schema: nextSchema, hasDraft, error: "" };
    }),
  );
}

export function resetSchemaTabDraft(id: string) {
  const owner = current();
  const tab = owner.openTabs().find((t): t is SchemaTab => isSchemaTab(t) && t.id === id);
  if (!tab || tab.saving) return;
  const relPath = tab.originalSchema.relPath || tab.schema.relPath || "";
  const diskSaved = relPath
    ? owner.project()?.schemas?.find((s) => s.relPath === relPath)
    : undefined;
  const base = deepClone(diskSaved ?? tab.originalSchema);
  const isPersisted = Boolean(base.relPath);
  owner.openTabs.update((tabs) =>
    tabs.map((t) =>
      isSchemaTab(t) && t.id === id
        ? {
            ...t,
            schema: deepClone(base),
            originalSchema: deepClone(base),
            hasDraft: !isPersisted,
            error: "",
          }
        : t,
    ),
  );
  notify(
    isPersisted
      ? tr("已放弃修改，恢复到原始模型定义", "Discarded changes and restored saved schema")
      : tr("已恢复到初始模型模板", "Reset to initial schema template"),
    "info",
    owner,
  );
}

export function saveActiveTab() {
  const tab = activeWorkbenchTab();
  if (!tab) return;
  if (isRequest(tab)) void saveCurrentCase(tab.id);
  else if (isSchemaTab(tab)) void saveSchemaTab(tab.id);
  else if (isProjectSettingsTab(tab)) void saveProjectSettingsTab();
  else if (isFolderSettingsTab(tab)) void saveFolderSettingsTab(tab.id);
}

export async function saveSchemaTab(id: string) {
  const owner = current();
  const p = owner.project();
  const tab = owner.openTabs().find((t): t is SchemaTab => isSchemaTab(t) && t.id === id);
  if (!p?.rootPath || !tab?.hasDraft || tab.saving) return;
  const patchTab = (update: (t: SchemaTab) => SchemaTab) =>
    owner.openTabs.update((tabs) => tabs.map((t) => t.id === id && isSchemaTab(t) ? update(t) : t));
  const name = tab.schema.name?.trim();
  try {
    if (!name) throw new Error(tr("请填写模型名称", "Please enter a schema name"));
    if (p.schemas?.some((s) => s.name === name && s.relPath !== tab.schema.relPath)) {
      throw new Error(
        tr("已有同名模型，请更换名称", "A schema with this name already exists"),
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(tab.schema.schemaJson || "");
    } catch (err) {
      throw new Error(
        tr(`JSON Schema 格式错误 · ${String(err)}`, `Invalid JSON Schema · ${String(err)}`),
      );
    }
    if (typeof parsed !== "boolean" && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) {
      throw new Error(
        tr(
          "JSON Schema 必须是对象或布尔值",
          "JSON Schema must be an object or boolean",
        ),
      );
    }
    patchTab((t) => ({ ...t, saving: true, error: "" }));
    const updated = await WorkspaceApi.saveSchema(p.rootPath, { ...tab.schema, name }, owner.activeEnvId());
    const saved = updated.schemas?.find((s) => tab.schema.relPath ? s.relPath === tab.schema.relPath : s.name === name);
    if (!saved) throw new Error(tr("未能重新加载模型文件", "Failed to reload saved schema file"));
    batch(() => {
      // Keep any keystrokes entered while the filesystem write was in flight.
      patchTab((t) =>
        t.schema === tab.schema
          ? {
              ...t,
              saving: false,
              schema: deepClone(saved),
              originalSchema: deepClone(saved),
              hasDraft: false,
            }
          : {
              ...t,
              saving: false,
              schema: { ...t.schema, relPath: saved.relPath },
              originalSchema: deepClone(saved),
            },
      );
      applyLoadedProject(owner, updated);
    });
    notify(tr(`已保存数据模型 ${name}`, `Saved data model ${name}`), "success", owner);
  } catch (err) {
    patchTab((t) => ({ ...t, saving: false, error: String(err) }));
  }
}

// ---------------------------------------------------------------------------
// Project Settings (`project.yaml`) & Folder Settings (`_folder.yaml`) Tabs
// ---------------------------------------------------------------------------

export function extractProjectSettingsDoc(p: ProjectData): ProjectSettingsDoc {
  return deepClone({
    name: p.name ?? "",
    version: p.version || "1.0.0",
    description: p.description ?? "",
    defaultEnvironment: p.defaultEnvironment || p.activeEnvironment || p.environments?.[0]?.id || "local",
    auth: p.auth ?? { authType: "none" },
    headers: p.headers ?? [],
    query: p.query ?? [],
    globals: p.globals ?? {},
    pipeline: {
      extract: p.pipeline?.extract ?? [],
      assertions: p.pipeline?.assertions ?? [],
      preScript: p.pipeline?.preScript ?? "",
      postScript: p.pipeline?.postScript ?? "",
    },
    protoDirs: (p.protoDirs && p.protoDirs.length > 0) ? p.protoDirs : ["./protos"],
  });
}

export function openProjectSettingsTab(subTab?: ProjectSettingsSubTab) {
  const owner = current();
  const p = owner.project();
  if (!p) return openProjectHub();
  const existing = owner.openTabs().find(isProjectSettingsTab);
  if (existing) {
    batch(() => {
      if (subTab && existing.subTab !== subTab) {
        owner.openTabs.update((tabs) =>
          tabs.map((t) => (isProjectSettingsTab(t) ? { ...t, subTab } : t)),
        );
      }
      activateTab(existing.id);
    });
    return;
  }
  const tab: ProjectSettingsTab = {
    kind: "project",
    id: "project:settings",
    settings: extractProjectSettingsDoc(p),
    subTab: subTab ?? "overview",
    showYaml: false,
    hasDraft: false,
    saving: false,
    error: "",
  };
  batch(() => {
    owner.openTabs.update((tabs) => [...tabs, tab]);
    activateTab(tab.id);
  });
}

export function editProjectSettingsTab(mutator: (prev: ProjectSettingsDoc) => ProjectSettingsDoc) {
  workbenchTabs.update((tabs) =>
    tabs.map((t) =>
      isProjectSettingsTab(t)
        ? { ...t, settings: mutator(deepClone(t.settings)), hasDraft: true, error: "" }
        : t,
    ),
  );
}

export function setProjectSettingsSubTab(subTab: ProjectSettingsSubTab) {
  workbenchTabs.update((tabs) =>
    tabs.map((t) => (isProjectSettingsTab(t) ? { ...t, subTab } : t)),
  );
}

export function toggleProjectSettingsYaml() {
  workbenchTabs.update((tabs) =>
    tabs.map((t) => (isProjectSettingsTab(t) ? { ...t, showYaml: !t.showYaml } : t)),
  );
}

export function resetProjectSettingsDraft() {
  const p = project();
  if (!p) return;
  workbenchTabs.update((tabs) =>
    tabs.map((t) =>
      isProjectSettingsTab(t)
        ? { ...t, settings: extractProjectSettingsDoc(p), hasDraft: false, error: "" }
        : t,
    ),
  );
}

export async function saveProjectSettingsTab(owner = current()): Promise<boolean> {
  const p = owner.project();
  const tab = owner.openTabs().find(isProjectSettingsTab);
  if (!p?.rootPath || !tab || tab.saving) return false;
  if (!tab.hasDraft) return true;
  const patchTab = (update: (t: ProjectSettingsTab) => ProjectSettingsTab) =>
    owner.openTabs.update((tabs) => tabs.map((t) => (isProjectSettingsTab(t) ? update(t) : t)));
  const name = tab.settings.name?.trim() ?? "";
  if (!name) {
    patchTab((t) => ({
      ...t,
      error: tr("项目名称不能为空", "Project name cannot be empty"),
    }));
    return false;
  }
  const snapshot = tab.settings;
  const prevDefaultEnv = (p.defaultEnvironment || "").trim();
  const nextDefaultEnv = (snapshot.defaultEnvironment || "").trim();
  const shouldSwitchEnv = Boolean(
    nextDefaultEnv &&
      nextDefaultEnv !== prevDefaultEnv &&
      (p.environments ?? []).some((e) => e.id === nextDefaultEnv),
  );
  patchTab((t) => ({ ...t, saving: true, error: "" }));
  try {
    let updated = await WorkspaceApi.saveProjectSettings(
      p.rootPath,
      { ...snapshot, name },
      shouldSwitchEnv ? nextDefaultEnv : owner.activeEnvId(),
    );
    if (shouldSwitchEnv) {
      const version = ++owner.environmentVersion;
      const switched = await WorkspaceApi.switchEnvironment(p.rootPath, nextDefaultEnv);
      if (version === owner.environmentVersion) {
        updated = switched;
      }
    }
    batch(() => {
      patchTab((t) =>
        t.settings === snapshot
          ? { ...t, saving: false, hasDraft: false, settings: extractProjectSettingsDoc(updated) }
          : { ...t, saving: false },
      );
      applyLoadedProject(owner, updated);
    });
    if (shouldSwitchEnv) {
      const envName =
        (updated.environments ?? []).find((e) => e.id === nextDefaultEnv)?.name ?? nextDefaultEnv;
      notify(
        tr(
          `已保存项目设置并切换环境 -> ${envName}`,
          `Saved project settings and switched environment -> ${envName}`,
        ),
        "success",
        owner,
      );
    } else {
      notify(
        tr("已保存项目设置 (project.yaml)", "Saved project settings (project.yaml)"),
        "success",
        owner,
      );
    }
    return true;
  } catch (err) {
    patchTab((t) => ({ ...t, saving: false, error: String(err) }));
    notify(
      tr(`保存项目设置失败: ${String(err)}`, `Failed to save project settings: ${String(err)}`),
      "error",
      owner,
    );
    return false;
  }
}

function defaultFolderDoc(folderPath: string): FolderDoc {
  const clean = folderPath.replace(/^\/+|\/+$/g, "");
  const fallbackName = clean === "mcp" ? "MCP Servers" : clean.split("/").pop() || clean;
  return {
    relPath: clean,
    name: fallbackName,
    description: "",
    order: 0,
    service: "",
    pathPrefix: "",
    auth: { authType: "inherit" },
    headers: [],
    query: [],
    pipeline: { extract: [], assertions: [], preScript: "", postScript: "" },
  };
}

export function openFolderSettingsTab(folderPath: string, subTab?: FolderSettingsSubTab) {
  const owner = current();
  const p = owner.project();
  if (!p) return openProjectHub();
  const clean = folderPath.replace(/^\/+|\/+$/g, "");
  if (!clean) return;
  const tabId = `folder:${clean}`;
  const existing = owner.openTabs().find((t): t is FolderSettingsTab => isFolderSettingsTab(t) && t.id === tabId);
  if (existing) {
    batch(() => {
      if (subTab && existing.subTab !== subTab) {
        owner.openTabs.update((tabs) =>
          tabs.map((t) => (isFolderSettingsTab(t) && t.id === tabId ? { ...t, subTab } : t)),
        );
      }
      activateTab(existing.id);
    });
    return;
  }
  const disk = (p.folders ?? []).find((f) => (f.relPath ?? "").replace(/^\/+|\/+$/g, "") === clean);
  const folderDoc: FolderDoc = disk
    ? deepClone({
        ...defaultFolderDoc(clean),
        ...disk,
        auth: disk.auth?.authType ? disk.auth : { authType: "inherit" },
        headers: disk.headers ?? [],
        query: disk.query ?? [],
        pipeline: {
          extract: disk.pipeline?.extract ?? [],
          assertions: disk.pipeline?.assertions ?? [],
          preScript: disk.pipeline?.preScript ?? "",
          postScript: disk.pipeline?.postScript ?? "",
        },
      })
    : defaultFolderDoc(clean);

  const tab: FolderSettingsTab = {
    kind: "folder",
    id: tabId,
    folderPath: clean,
    folder: folderDoc,
    subTab: subTab ?? "overview",
    showYaml: false,
    hasDraft: false,
    saving: false,
    error: "",
  };
  batch(() => {
    owner.openTabs.update((tabs) => [...tabs, tab]);
    activateTab(tab.id);
  });
}

export function editFolderSettingsTab(tabId: string, mutator: (prev: FolderDoc) => FolderDoc) {
  workbenchTabs.update((tabs) =>
    tabs.map((t) =>
      isFolderSettingsTab(t) && t.id === tabId
        ? { ...t, folder: mutator(deepClone(t.folder)), hasDraft: true, error: "" }
        : t,
    ),
  );
}

export function setFolderSettingsSubTab(tabId: string, subTab: FolderSettingsSubTab) {
  workbenchTabs.update((tabs) =>
    tabs.map((t) => (isFolderSettingsTab(t) && t.id === tabId ? { ...t, subTab } : t)),
  );
}

export function toggleFolderSettingsYaml(tabId: string) {
  workbenchTabs.update((tabs) =>
    tabs.map((t) =>
      isFolderSettingsTab(t) && t.id === tabId ? { ...t, showYaml: !t.showYaml } : t,
    ),
  );
}

export function resetFolderSettingsDraft(tabId: string) {
  const p = project();
  if (!p) return;
  workbenchTabs.update((tabs) =>
    tabs.map((t) => {
      if (!isFolderSettingsTab(t) || t.id !== tabId) return t;
      const disk = (p.folders ?? []).find((f) => f.relPath === t.folderPath);
      return {
        ...t,
        folder: disk ? deepClone({ ...defaultFolderDoc(t.folderPath), ...disk }) : defaultFolderDoc(t.folderPath),
        hasDraft: false,
        error: "",
      };
    }),
  );
}

export async function saveFolderSettingsTab(tabId: string, owner = current()): Promise<boolean> {
  const p = owner.project();
  const tab = owner.openTabs().find((t): t is FolderSettingsTab => isFolderSettingsTab(t) && t.id === tabId);
  if (!p?.rootPath || !tab || tab.saving) return false;
  if (!tab.hasDraft) return true;
  const patchTab = (update: (t: FolderSettingsTab) => FolderSettingsTab) =>
    owner.openTabs.update((tabs) =>
      tabs.map((t) => (isFolderSettingsTab(t) && t.id === tabId ? update(t) : t)),
    );
  const name = tab.folder.name?.trim() || tab.folderPath.split("/").pop() || tab.folderPath;
  const snapshot = tab.folder;
  patchTab((t) => ({ ...t, saving: true, error: "" }));
  try {
    const updated = await WorkspaceApi.saveFolder(
      p.rootPath,
      { ...snapshot, relPath: tab.folderPath, name },
      owner.activeEnvId(),
    );
    const saved = updated.folders?.find((f) => f.relPath === tab.folderPath);
    batch(() => {
      patchTab((t) =>
        t.folder === snapshot && saved
          ? { ...t, saving: false, hasDraft: false, folder: deepClone({ ...defaultFolderDoc(tab.folderPath), ...saved }) }
          : { ...t, saving: false },
      );
      applyLoadedProject(owner, updated);
    });
    notify(
      tr(
        `已保存目录设置: ${tab.folderPath}/_folder.yaml`,
        `Saved folder settings: ${tab.folderPath}/_folder.yaml`,
      ),
      "success",
      owner,
    );
    return true;
  } catch (err) {
    patchTab((t) => ({ ...t, saving: false, error: String(err) }));
    notify(
      tr(`保存目录设置失败: ${String(err)}`, `Failed to save folder settings: ${String(err)}`),
      "error",
      owner,
    );
    return false;
  }
}

export function openNewFolderModal(parentFolder = "collections") {
  if (!project()) return openProjectHub();
  newFolderParentPath.set(parentFolder || "collections");
  newFolderModalOpen.set(true);
}

export async function createFolderInProject(
  parentFolder: string,
  name: string,
  slug: string,
): Promise<string | null> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return null;
  const beforePaths = new Set((p.folders ?? []).map((f) => f.relPath ?? ""));
  try {
    const updated = await WorkspaceApi.createFolder(
      p.rootPath,
      parentFolder || "collections",
      name.trim() || slug.trim() || "New Folder",
      slug.trim(),
      owner.activeEnvId(),
    );
    const created = (updated.folders ?? []).find((f) => f.relPath && !beforePaths.has(f.relPath));
    batch(() => {
      applyLoadedProject(owner, updated);
      const expanded = owner.sidebar.userExpandedIds();
      if (expanded !== null) {
        const extraIds: string[] = [];
        if (parentFolder && parentFolder !== "collections") extraIds.push(`folder:${parentFolder}`);
        if (created?.relPath) extraIds.push(`folder:${created.relPath}`);
        const merged = Array.from(new Set([...expanded, ...extraIds]));
        owner.sidebar.userExpandedIds.set(merged);
      }
      if (created?.relPath && !owner.closed) {
        openFolderSettingsTab(created.relPath);
      }
    });
    notify(
      tr(`已创建目录: ${created?.relPath ?? name}`, `Created folder: ${created?.relPath ?? name}`),
      "success",
      owner,
    );
    return created?.relPath ?? null;
  } catch (err) {
    notify(
      tr(`创建目录失败: ${String(err)}`, `Failed to create folder: ${String(err)}`),
      "error",
      owner,
    );
    return null;
  }
}

// A project switch or reload must invalidate a pending confirmation.
export const folderDeletion = linkedSignal<{
  roots: string[];
  folders: Set<string>;
  endpoints: string[];
} | null>(() => {
  project();
  return null;
});

export function requestFolderDeletion(paths: string[]) {
  const p = project();
  if (!p || editingEndpoints()) return;
  const selected = new Set(paths.filter((path) => path.startsWith("collections/")));
  const roots = [...selected].filter((path) => !hasSelectedAncestor(path, selected));
  if (!roots.length) return;
  const folders = new Set<string>(roots);
  for (const folder of p.folders ?? []) {
    if (folder.relPath && hasSelectedAncestor(folder.relPath, selected)) folders.add(folder.relPath);
  }
  const endpoints = (p.endpoints ?? [])
    .filter((ep) => ep.relPath && hasSelectedAncestor(ep.relPath, selected))
    .map((ep) => ep.relPath!);
  folderDeletion.set({ roots, folders, endpoints });
}

export async function confirmFolderDeletion() {
  const plan = folderDeletion();
  if (!plan || editingEndpoints()) return;
  folderDeletion.set(null);
  await applyBatch(plan.endpoints, { action: "deleteFolders", roots: plan.roots, folders: plan.folders });
}

// ---------------------------------------------------------------------------
// 3-Tier Inheritance Provenance Helpers (Project -> Ancestor Folders -> Endpoint)
// ---------------------------------------------------------------------------

/** Returns matching ancestor folders from outermost to innermost (e.g. `collections/order`, `collections/order/refund`). */
export function getAncestorFolders(folderPath: string, folders: FolderDoc[]): FolderDoc[] {
  const out: FolderDoc[] = [];
  let cur = folderPath.replace(/^\/+|\/+$/g, "");
  while (cur) {
    const match = folders.find((f) => (f.relPath ?? "").replace(/^\/+|\/+$/g, "") === cur);
    if (match) out.push(match);
    const idx = cur.lastIndexOf("/");
    if (idx < 0) break;
    cur = cur.slice(0, idx);
  }
  out.reverse();
  return out;
}

export function resolveInheritedAuthInfo(
  folderPath: string,
  p: ProjectData | null,
  includeSelfFolder: boolean,
): {
  sourceKind: "project" | "folder" | "none";
  sourceLabel: string;
  folderPath?: string;
  auth: AuthConfig;
} {
  if (!p) {
    return { sourceKind: "none", sourceLabel: tr("无", "None"), auth: { authType: "none" } };
  }
  const targetPath = includeSelfFolder ? folderPath : parentFolderPathOf(folderPath);
  const ancestors = getAncestorFolders(targetPath, p.folders ?? []);
  // Walk innermost -> outermost
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const f = ancestors[i];
    const t = f.auth?.authType || "inherit";
    if (t !== "inherit" && t !== "") {
      return {
        sourceKind: "folder",
        sourceLabel: f.name || f.relPath || tr("目录", "Folder"),
        folderPath: f.relPath,
        auth: f.auth ?? { authType: "none" },
      };
    }
  }
  const pAuth = p.auth ?? { authType: "none" };
  return {
    sourceKind: "project",
    sourceLabel: p.name || "Project",
    auth: pAuth.authType ? pAuth : { authType: "none" },
  };
}

export function resolveEffectiveEnvService(
  services: Record<string, string> | undefined,
  requestedKey: string,
): { key: string; url: string; fallback: boolean } {
  const map = services ?? {};
  const req = requestedKey.trim();
  if (req) {
    const exact = map[req];
    if (exact && exact.trim()) {
      return { key: req, url: exact, fallback: false };
    }
    const reqLower = req.toLowerCase();
    for (const [k, v] of Object.entries(map)) {
      if (k.toLowerCase() === reqLower && v && v.trim()) {
        return { key: k, url: v, fallback: false };
      }
    }
  }
  const def = map["default"];
  if (def && def.trim()) {
    return {
      key: "default",
      url: def,
      fallback: Boolean(req && req.toLowerCase() !== "default"),
    };
  }
  for (const [k, v] of Object.entries(map)) {
    if (v && v.trim()) {
      return {
        key: k,
        url: v,
        fallback: Boolean(req && k.toLowerCase() !== req.toLowerCase()),
      };
    }
  }
  return { key: req || "default", url: "", fallback: false };
}

export function resolveInheritedServiceInfo(
  folderPath: string,
  p: ProjectData | null,
  includeSelfFolder: boolean,
): {
  serviceKey: string;
  sourceKind: "folder" | "default";
  sourceLabel: string;
  folderPath?: string;
} {
  if (p) {
    const targetPath = includeSelfFolder ? folderPath : parentFolderPathOf(folderPath);
    const ancestors = getAncestorFolders(targetPath, p.folders ?? []);
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const f = ancestors[i];
      if (f.service && f.service.trim()) {
        return {
          serviceKey: f.service.trim(),
          sourceKind: "folder",
          sourceLabel: f.name || f.relPath || tr("目录", "Folder"),
          folderPath: f.relPath,
        };
      }
    }
  }
  return {
    serviceKey: "default",
    sourceKind: "default",
    sourceLabel: tr("默认服务", "Default Service"),
  };
}

export function resolveInheritedKvRows(
  folderPath: string,
  p: ProjectData | null,
  field: "headers" | "query",
  localRows: KvParam[],
  includeSelfFolder: boolean,
): InheritedKvRow[] {
  if (!p) return [];
  const norm = (k: string) => (field === "headers" ? k.trim().toLowerCase() : k.trim());
  const localKeys = new Set(
    localRows.map((r) => norm(r.key ?? "")).filter(Boolean),
  );

  // Collect layers from outermost -> innermost (Project -> Ancestor folders)
  const layers: {
    sourceKind: "project" | "folder";
    sourceLabel: string;
    folderPath?: string;
    rows: KvParam[];
  }[] = [
    {
      sourceKind: "project",
      sourceLabel: "Project",
      rows: (field === "headers" ? p.headers : p.query) ?? [],
    },
  ];
  const targetPath = includeSelfFolder ? folderPath : parentFolderPathOf(folderPath);
  for (const f of getAncestorFolders(targetPath, p.folders ?? [])) {
    layers.push({
      sourceKind: "folder",
      sourceLabel: f.name || f.relPath || tr("目录", "Folder"),
      folderPath: f.relPath,
      rows: (field === "headers" ? f.headers : f.query) ?? [],
    });
  }

  // Deduplicate across inherited layers (innermost inherited layer wins)
  const map = new Map<string, InheritedKvRow>();
  for (const layer of layers) {
    for (const row of layer.rows) {
      const k = (row.key ?? "").trim();
      if (!k || row.enabled === false) continue;
      const nk = norm(k);
      const fp = layer.folderPath;
      map.set(nk, {
        key: k,
        value: row.value ?? "",
        sourceKind: layer.sourceKind,
        sourceLabel: layer.sourceLabel,
        folderPath: fp,
        overridden: localKeys.has(nk),
        onJump: () => {
          if (layer.sourceKind === "project") {
            openProjectSettingsTab("params");
          } else if (fp) {
            openFolderSettingsTab(fp, "params");
          }
        },
      });
    }
  }
  return Array.from(map.values());
}

// ---------------------------------------------------------------------------
// Protocol Execution: HTTP, gRPC Unary, WebSocket, AI SSE, MCP, gRPC Stream
// ---------------------------------------------------------------------------

function buildFlatVars(): Record<string, string> {
  const p = project();
  const out: Record<string, string> = {};
  for (const rv of p?.resolvedVariables ?? []) {
    if (rv.key) out[rv.key] = rv.value ?? "";
  }
  return out;
}

export async function executeActiveAction(tabId: string) {
  const tab = openTabs().find((t) => t.id === tabId);
  if (!tab) return;
  const kind = tab.endpoint.kind ?? "http";
  if (kind === "http") {
    await sendHttpForTab(tabId);
  } else if (kind === "grpc" && (tab.endpoint.grpcCallType ?? "unary") === "unary") {
    await sendGrpcUnaryForTab(tabId);
  } else {
    const curStream = streamStates()[tabId];
    if (curStream?.status === "active" || curStream?.status === "connecting") {
      stopStream(tabId);
    } else {
      await startStreamForTab(tabId);
    }
  }
}

export async function sendHttpForTab(tabId: string) {
  const owner = current();
  const p = owner.project();
  const tab = requestTab(owner, tabId);
  if (!tab) return;

  owner.openTabs.update((tabs) =>
    tabs.map((t) => (t.id === tabId ? { ...t, loading: true, error: "" } : t)),
  );

  const envId = owner.activeEnvId();
  const flatVars = buildFlatVars();

  // 3-tier Pre-Script Cascade: Project -> Ancestor Folders (outer -> inner) -> Endpoint
  const ancestors =
    p && !tab.isScratchpad
      ? getAncestorFolders(tab.endpoint.folderPath ?? "", p.folders ?? [])
      : [];
  const preChain: { label: string; script: string }[] = [];
  if (p && !tab.isScratchpad && p.pipeline?.preScript?.trim()) {
    preChain.push({ label: "Project", script: p.pipeline.preScript });
  }
  for (const f of ancestors) {
    if (f.pipeline?.preScript?.trim()) {
      preChain.push({ label: f.name || f.relPath || "Folder", script: f.pipeline.preScript });
    }
  }
  if (tab.endpoint.pipeline?.preScript?.trim()) {
    preChain.push({ label: "Endpoint", script: tab.endpoint.pipeline.preScript });
  }

  const preUpdatedVars: Record<string, string> = {};
  for (const step of preChain) {
    const res = runUserScript(
      step.script,
      "pre",
      { ...flatVars, ...preUpdatedVars },
      tab.endpoint,
    );
    Object.assign(preUpdatedVars, res.updatedVars);
    for (const line of res.logs) appendConsole(`[${step.label}] ${line}`, owner);
  }

  try {
    const result = await EngineApi.sendHttp({
      projectRoot: p?.rootPath ?? "",
      projectId: p?.id ?? "",
      envId,
      endpoint: tab.endpoint,
      extraVars: preUpdatedVars,
    });

    if (owner.closed) return;

    // 3-tier Post-Script Cascade: Project -> Ancestor Folders (outer -> inner) -> Endpoint
    const postChain: { label: string; script: string }[] = [];
    if (p && !tab.isScratchpad && p.pipeline?.postScript?.trim()) {
      postChain.push({ label: "Project", script: p.pipeline.postScript });
    }
    for (const f of ancestors) {
      if (f.pipeline?.postScript?.trim()) {
        postChain.push({ label: f.name || f.relPath || "Folder", script: f.pipeline.postScript });
      }
    }
    if (tab.endpoint.pipeline?.postScript?.trim()) {
      postChain.push({ label: "Endpoint", script: tab.endpoint.pipeline.postScript });
    }

    const postUpdatedVars: Record<string, string> = {};
    const postAssertions: NonNullable<UnaryResult["assertions"]> = [];
    for (const step of postChain) {
      const res = runUserScript(
        step.script,
        "post",
        { ...flatVars, ...preUpdatedVars, ...(result.extractedVars ?? {}), ...postUpdatedVars },
        tab.endpoint,
        result,
      );
      Object.assign(postUpdatedVars, res.updatedVars);
      postAssertions.push(...res.assertions);
      for (const line of res.logs) appendConsole(`[${step.label}] ${line}`, owner);
    }

    if (p?.id) {
      for (const [k, v] of Object.entries({ ...preUpdatedVars, ...postUpdatedVars })) {
        WorkspaceApi.setRuntimeVar(p.id, envId, k, v);
      }
    }

    const mergedResult: UnaryResult = {
      ...result,
      assertions: [...(result.assertions ?? []), ...postAssertions],
    };

    owner.unaryResults.update((prev) => ({ ...prev, [tabId]: mergedResult }));
    refreshHomeHistory();
    owner.openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: "" } : t)),
    );

    if (p?.rootPath) {
      try {
        owner.historyEntries.set(WorkspaceApi.listHistory(p.id ?? "", 80));
        if (
          Object.keys(result.extractedVars ?? {}).length > 0 ||
          Object.keys(preUpdatedVars).length > 0 ||
          Object.keys(postUpdatedVars).length > 0
        ) {
          const refreshed = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
          applyLoadedProject(owner, refreshed);
        }
      } catch {
        // ignore
      }
    }
  } catch (err) {
    const msg = String(err);
    owner.openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: msg } : t)),
    );
    notify(tr(`HTTP 请求失败: ${msg}`, `HTTP request failed: ${msg}`), "error", owner);
  }
}

export async function sendGrpcUnaryForTab(tabId: string) {
  const owner = current();
  const p = owner.project();
  const tab = requestTab(owner, tabId);
  if (!tab) return;
  owner.openTabs.update((tabs) =>
    tabs.map((t) => (t.id === tabId ? { ...t, loading: true, error: "" } : t)),
  );
  try {
    const result = await EngineApi.invokeGrpcUnary({
      projectRoot: p?.rootPath ?? "",
      projectId: p?.id ?? "",
      envId: owner.activeEnvId(),
      endpoint: tab.endpoint,
    });
    owner.unaryResults.update((prev) => ({ ...prev, [tabId]: result }));
    refreshHomeHistory();
    owner.openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: "" } : t)),
    );
    if (p?.id) {
      owner.historyEntries.set(WorkspaceApi.listHistory(p.id, 80));
    }
  } catch (err) {
    const msg = String(err);
    owner.openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: msg } : t)),
    );
    notify(tr(`gRPC 调用失败: ${msg}`, `gRPC call failed: ${msg}`), "error", owner);
  }
}

export async function discoverGrpcForTab(tabId: string, owner = current()) {
  const p = owner.project();
  const tab = requestTab(owner, tabId);
  if (!tab) return;
  try {
    const services = await EngineApi.discoverGrpc(
      p?.rootPath ?? "",
      owner.activeEnvId(),
      tab.endpoint,
    );
    owner.openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, grpcServices: services } : t)),
    );
    appendConsole(
      `[grpc] Discovered ${services.length} service(s) for ${tab.endpoint.name}`,
      owner,
    );
  } catch (err) {
    appendConsole(`[grpc:warn] ${String(err)}`, owner);
  }
}

/** Collects tools from mounted MCP servers (live session if connected, else offline YAML snapshot). */
function collectMountedMcpTools(ep: EndpointDoc, owner: Workspace): McpToolSnapshot[] {
  const p = owner.project();
  if (!p) return [];
  const mounts = ep.aiMcpMounts ?? [];
  const tools: McpToolSnapshot[] = [];
  for (const mount of mounts) {
    const rel = mount.mcpRelPath ?? "";
    const mcpTab = requestByPath(owner, rel);
    const liveTools = mcpTab ? owner.streamStates()[mcpTab.id]?.mcpTools ?? [] : [];
    const diskMcp = (p.endpoints ?? []).find((e) => e.relPath === rel);
    const sourceTools = liveTools.length > 0 ? liveTools : (diskMcp?.mcpToolsSnapshot ?? []);
    const allowed = mount.allowedTools ?? [];
    for (const tool of sourceTools) {
      if (allowed.length === 0 || allowed.includes(tool.name ?? "")) {
        tools.push(tool);
      }
    }
  }
  return tools;
}

export async function startStreamForTab(tabId: string, bodyOverride?: string, owner = current()) {
  stopStream(tabId, owner);
  const p = owner.project();
  const tab = requestTab(owner, tabId);
  if (!tab) return;

  const ep = deepClone(tab.endpoint);
  if (bodyOverride !== undefined) {
    ep.body = bodyOverride;
  }

  const injectedMcpTools =
    ep.kind === "aisse" ? collectMountedMcpTools(ep, owner) : [];

  owner.streamStates.update((prev) => ({
    ...prev,
    [tabId]: { ...defaultStreamState(), status: "connecting" },
  }));

  let session: StreamSession;
  try {
    session = EngineApi.startStream({
      projectRoot: p?.rootPath ?? "",
      projectId: p?.id ?? "",
      envId: owner.activeEnvId(),
      endpoint: ep,
      injectedMcpTools,
    });
  } catch (err) {
    owner.streamStates.update((prev) => ({
      ...prev,
      [tabId]: { ...defaultStreamState(), status: "error", error: String(err) },
    }));
    notify(
      tr(`启动流会话失败: ${String(err)}`, `Failed to start stream session: ${String(err)}`),
      "error",
      owner,
    );
    return;
  }

  owner.sessions.set(tabId, session);

  // Consume 16ms-coalesced batches until stream closes
  void (async () => {
    try {
      while (owner.sessions.get(tabId) === session) {
        const nextBatch = await session.nextBatch();
        if (!nextBatch || owner.sessions.get(tabId) !== session) break;

        const newStderr: string[] = [];
        for (const f of nextBatch.frames ?? []) {
          if (f.channel === "mcp.stderr" && f.payload) {
            newStderr.push(f.payload);
          }
        }
        if (newStderr.length > 0) {
          owner.terminalLines.update((prev) => [...prev.slice(-400), ...newStderr]);
        }

        owner.streamStates.update((prev) => {
          const cur = prev[tabId] ?? defaultStreamState();
          const mergedFrames =
            (nextBatch.frames ?? []).length > 0
              ? [...cur.frames, ...(nextBatch.frames ?? [])].slice(-2000)
              : cur.frames;
          const nextState = (nextBatch.state || cur.status) as StreamTabState["status"];
          return {
            ...prev,
            [tabId]: {
              status: nextState,
              error: nextBatch.error || cur.error,
              frames: mergedFrames,
              aiTelemetry: nextBatch.aiTelemetry ?? cur.aiTelemetry,
              mcpTools:
                (nextBatch.mcpTools ?? []).length > 0
                  ? nextBatch.mcpTools ?? []
                  : cur.mcpTools,
              grpcStatus: nextBatch.grpcStatus ?? cur.grpcStatus,
              grpcMessage: nextBatch.grpcMessage ?? cur.grpcMessage,
              trailers:
                (nextBatch.trailers ?? []).length > 0
                  ? nextBatch.trailers ?? []
                  : cur.trailers,
            },
          };
        });

        if (nextBatch.state === "closed" || nextBatch.state === "error") {
          break;
        }
      }
    } catch (err) {
      if (owner.sessions.get(tabId) !== session) return;
      owner.streamStates.update((prev) => ({
        ...prev,
        [tabId]: {
          ...(prev[tabId] ?? defaultStreamState()),
          status: "error",
          error: String(err),
        },
      }));
    } finally {
      if (owner.sessions.get(tabId) === session) {
        owner.sessions.delete(tabId);
      }
      refreshHomeHistory();
      if (p?.id && !owner.closed) {
        try {
          owner.historyEntries.set(WorkspaceApi.listHistory(p.id, 80));
        } catch {
          // ignore
        }
      }
    }
  })();
}

export async function sendStreamMessage(tabId: string, payload: string) {
  const owner = current();
  const session = owner.sessions.get(tabId);
  if (!session) {
    notify(tr("当前连接未处于活跃状态", "Connection is not active"), "warn", owner);
    return;
  }
  try {
    await session.send(payload);
  } catch (err) {
    notify(tr(`发送消息失败: ${String(err)}`, `Failed to send message: ${String(err)}`), "error", owner);
  }
}

export async function halfCloseGrpcStream(tabId: string) {
  const owner = current();
  const session = owner.sessions.get(tabId);
  if (!session) return;
  try {
    await session.halfClose();
    notify(
      tr("已发送 Half-Close 结束客户端发送流", "Sent Half-Close to finish client send stream"),
      "info",
      owner,
    );
  } catch (err) {
    notify(tr(`Half-Close 失败: ${String(err)}`, `Half-Close failed: ${String(err)}`), "error", owner);
  }
}

export async function invokeMcpToolOnTab(
  tabId: string,
  toolName: string,
  argumentsJson: string,
): Promise<string> {
  const owner = current();
  const session = owner.sessions.get(tabId);
  if (!session) {
    throw new Error(tr("MCP Server 未连接，请先点击 Connect", "MCP Server is not connected; click Connect first"));
  }
  return await session.callMcpTool(toolName, argumentsJson);
}

/**
 * AI SSE × MCP Closed-Loop Bridge:
 * Executes a tool call returned by an LLM via a connected mounted MCP server (or manual mock)
 * and immediately appends assistant + tool messages to continue the next streaming turn!
 */
export async function executeAiToolCallAndContinue(
  aiTabId: string,
  toolCallId: string,
  toolName: string,
  argumentsJson: string,
  manualMockResult?: string,
) {
  const owner = current();
  const tab = requestTab(owner, aiTabId);
  if (!tab) return;

  let toolOutput = manualMockResult;
  if (toolOutput === undefined) {
    // Find a connected mounted MCP server exposing this tool
    let foundMcpTabId: string | null = null;
    for (const mount of tab.endpoint.aiMcpMounts ?? []) {
      const candidateTab = requestByPath(owner, mount.mcpRelPath);
      if (candidateTab && owner.sessions.has(candidateTab.id)) {
        foundMcpTabId = candidateTab.id;
        break;
      }
    }
    if (!foundMcpTabId) {
      notify(
        tr(
          `请先连接挂载的 MCP Server（或在下方填写模拟返回结果）再执行 ${toolName}`,
          `Connect a mounted MCP Server (or enter a mock result below) before running ${toolName}`,
        ),
        "warn",
      );
      return;
    }
    try {
      toolOutput = await invokeMcpToolOnTab(foundMcpTabId, toolName, argumentsJson);
      appendConsole(`[ai×mcp] ${toolName} -> ${toolOutput.slice(0, 160)}`, owner);
    } catch (err) {
      notify(
        tr(
          `MCP 执行工具 ${toolName} 失败: ${String(err)}`,
          `Failed to execute MCP tool ${toolName}: ${String(err)}`,
        ),
        "error",
        owner,
      );
      return;
    }
  }

  // Append assistant tool_call + tool result to messages array and stream next turn
  try {
    const bodyObj = JSON.parse(tab.endpoint.body || "{}");
    const messages = Array.isArray(bodyObj.messages) ? [...bodyObj.messages] : [];
    messages.push({
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: toolCallId || `call_${Date.now()}`,
          type: "function",
          function: { name: toolName, arguments: argumentsJson },
        },
      ],
    });
    messages.push({
      role: "tool",
      tool_call_id: toolCallId || `call_${Date.now()}`,
      name: toolName,
      content: toolOutput,
    });
    bodyObj.messages = messages;
    const nextBody = JSON.stringify(bodyObj, null, 2);
    if (owner.closed || requestTab(owner, aiTabId)?.endpoint !== tab.endpoint) return;
    updateTabDraft(aiTabId, (ep) => ({ ...ep, body: nextBody }), false, owner);
    await startStreamForTab(aiTabId, nextBody, owner);
    notify(
      tr(
        `已携带 ${toolName} 结果发起下一轮 AI SSE 流式续写`,
        `Started next AI SSE streaming turn with ${toolName} result`,
      ),
      "success",
      owner,
    );
  } catch (err) {
    notify(
      tr(
        `组装多轮对话 JSON 失败: ${String(err)}`,
        `Failed to build multi-turn message JSON: ${String(err)}`,
      ),
      "error",
      owner,
    );
  }
}

export function stopStream(tabId: string, owner = current()) {
  const session = owner.sessions.get(tabId);
  if (session) {
    owner.sessions.delete(tabId);
    try {
      session.close();
      session.dispose();
    } catch {
      // ignore
    }
  }
  owner.streamStates.update((prev) => {
    const cur = prev[tabId];
    if (!cur || cur.status === "idle" || cur.status === "closed") return prev;
    return { ...prev, [tabId]: { ...cur, status: "closed" } };
  });
}

// ---------------------------------------------------------------------------
// Collection Runner (M7) & Interop (M9)
// ---------------------------------------------------------------------------

export async function runCollectionSuite(folderFilter = "") {
  await runCollectionAdvancedSuite({ folderFilter, concurrency: 1, datasetText: "", runSavedCases: false });
}

export async function runCollectionAdvancedSuite(opts: {
  folderFilter?: string;
  concurrency?: number;
  datasetText?: string;
  runSavedCases?: boolean;
}) {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return;
  owner.runnerBusy.set(true);
  try {
    const report = await EngineApi.runCollectionAdvanced({
      rootPath: p.rootPath,
      envId: owner.activeEnvId(),
      folderFilter: opts.folderFilter ?? "",
      concurrency: opts.concurrency ?? 1,
      datasetText: opts.datasetText ?? "",
      runSavedCases: opts.runSavedCases ?? false,
    });
    owner.runnerReport.set(report);
    notify(
      tr(
        `集合运行完成: ${report.passed ?? 0}/${report.total ?? 0} 通过 (P50 ${report.p50Ms ?? 0}ms · P95 ${report.p95Ms ?? 0}ms)`,
        `Collection run finished: ${report.passed ?? 0}/${report.total ?? 0} passed (P50 ${report.p50Ms ?? 0}ms · P95 ${report.p95Ms ?? 0}ms)`,
      ),
      (report.failed ?? 0) === 0 ? "success" : "warn",
      owner,
    );
  } catch (err) {
    notify(
      tr(`集合测试失败: ${String(err)}`, `Collection run failed: ${String(err)}`),
      "error",
      owner,
    );
  } finally {
    owner.runnerBusy.set(false);
  }
}

export function openImportModal(
  targetFolder = "collections",
  tab: HomeImportFormat | "history" = "curl",
) {
  const clean = targetFolder.trim().replace(/^\/+|\/+$/g, "") || "collections";
  exportModalOpen.set(false);
  importTargetFolder.set(clean);
  importModalTab.set(tab);
  importModalOpen.set(true);
}

export function openExportModal() {
  if (!project()?.rootPath) return;
  importModalOpen.set(false);
  exportModalOpen.set(true);
}

export function refreshImportHistory(owner = current()) {
  const pid = owner.project()?.id;
  if (!pid) return;
  try {
    owner.importHistoryEntries.set(InteropApi.listImportHistory(pid, 50));
  } catch {
    // ignore
  }
}

export function deleteImportHistoryRecord(historyId: string) {
  const owner = current();
  try {
    InteropApi.deleteImportHistoryItem(historyId);
    refreshImportHistory(owner);
  } catch (err) {
    notify(
      tr(`删除导入历史失败: ${String(err)}`, `Failed to delete import history: ${String(err)}`),
      "error",
      owner,
    );
  }
}

export function clearProjectImportHistory() {
  const owner = current();
  const pid = owner.project()?.id;
  if (!pid) return;
  try {
    InteropApi.clearImportHistory(pid);
    owner.importHistoryEntries.set([]);
    notify(
      tr("已清空当前项目的导入历史", "Cleared import history for current project"),
      "info",
      owner,
    );
  } catch (err) {
    notify(
      tr(`清空导入历史失败: ${String(err)}`, `Failed to clear import history: ${String(err)}`),
      "error",
      owner,
    );
  }
}

export async function commitStagedImport(req: ImportCommitRequest): Promise<boolean> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return false;
  try {
    const written = await InteropApi.commitImportPreview({
      ...req,
      rootPath: p.rootPath,
    });
    const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
    expandFolderAncestorsInSidebar(owner, req.targetFolder || "collections");
    applyLoadedProject(owner, updated);

    const schemaCount = written.filter((item) => item.startsWith("schemas/")).length;
    const endpointFiles = written.filter(
      (item) =>
        !item.startsWith("schemas/") &&
        !item.endsWith("/_folder.yaml") &&
        !item.startsWith("environments/") &&
        item !== "project.yaml",
    );
    if (req.format === "curl" && endpointFiles.length === 1 && !owner.closed) {
      const createdEp = (updated.endpoints ?? []).find((e) => e.relPath === endpointFiles[0]);
      if (createdEp) openEndpointTab(createdEp, "", owner);
    }
    notify(
      schemaCount > 0
        ? tr(
            `已导入至 ${req.targetFolder || "collections"}/（接口 ${endpointFiles.length} 个，数据模型 ${schemaCount} 个 · 可在左侧「模型」栏查看）`,
            `Imported to ${req.targetFolder || "collections"}/ (${endpointFiles.length} endpoints, ${schemaCount} models · view in Models sidebar)`,
          )
        : tr(
            `已成功导入 ${written.length} 个文件至 ${req.targetFolder || "collections"}/`,
            `Imported ${written.length} file(s) to ${req.targetFolder || "collections"}/`,
          ),
      "success",
      owner,
    );
    return true;
  } catch (err) {
    notify(
      tr(`提交导入失败: ${String(err)}`, `Failed to commit import: ${String(err)}`),
      "error",
      owner,
    );
    return false;
  }
}

function expandFolderAncestorsInSidebar(owner: Workspace, folderPath: string) {
  const expanded = owner.sidebar.userExpandedIds();
  if (expanded === null) return;
  const clean = folderPath.trim().replace(/^\/+|\/+$/g, "");
  if (!clean || clean === "collections") return;
  const extraIds: string[] = [];
  let cur = clean;
  while (cur && cur !== "collections") {
    extraIds.push(`folder:${cur}`);
    const idx = cur.lastIndexOf("/");
    if (idx < 0) break;
    cur = cur.slice(0, idx);
  }
  if (extraIds.length > 0) {
    owner.sidebar.userExpandedIds.set(Array.from(new Set([...expanded, ...extraIds])));
  }
}

export async function importPostmanOrApifoxJson(
  rawJson: string,
  targetFolder = "collections",
): Promise<boolean> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return false;
  try {
    const created = await InteropApi.importPostmanOrApifox(p.rootPath, rawJson, targetFolder);
    const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
    expandFolderAncestorsInSidebar(owner, targetFolder);
    applyLoadedProject(owner, updated);
    const schemaCount = created.filter((item) => item.startsWith("schemas/")).length;
    const assetCount = created.length - schemaCount;
    notify(
      schemaCount > 0
        ? tr(
            `已导入 Postman / Apifox 资产至 ${targetFolder || "collections"}（接口/环境 ${assetCount} 个，数据模型 ${schemaCount} 个 · 可在左侧「模型」栏查看）`,
            `Imported Postman / Apifox assets to ${targetFolder || "collections"} (${assetCount} endpoints/envs, ${schemaCount} models · view in Models sidebar)`,
          )
        : tr(
            `已导入 Postman / Apifox 资产至 ${targetFolder || "collections"}（共 ${created.length} 个文件，已有用例已保留）`,
            `Imported Postman / Apifox assets to ${targetFolder || "collections"} (${created.length} files, existing cases preserved)`,
          ),
      "success",
      owner,
    );
    return true;
  } catch (err) {
    notify(
      tr(
        `导入 Postman / Apifox 失败: ${String(err)}`,
        `Failed to import Postman / Apifox: ${String(err)}`,
      ),
      "error",
      owner,
    );
    return false;
  }
}

function serializeEndpointDraft(ep: EndpointDoc): string {
  return JSON.stringify({
    method: ep.method,
    service: ep.service,
    path: ep.path,
    pathParams: ep.pathParams,
    headers: ep.headers,
    query: ep.query,
    bodyType: ep.bodyType,
    body: ep.body,
    auth: ep.auth,
    aiAdapter: ep.aiAdapter,
    aiMcpMounts: ep.aiMcpMounts,
    mcpTransportType: ep.mcpTransportType,
    mcpCommand: ep.mcpCommand,
    mcpArgs: ep.mcpArgs,
    mcpUrl: ep.mcpUrl,
    grpcService: ep.grpcService,
    grpcMethod: ep.grpcMethod,
    grpcCallType: ep.grpcCallType,
    grpcSchemaMode: ep.grpcSchemaMode,
    grpcProtoFile: ep.grpcProtoFile,
    pipeline: ep.pipeline,
  });
}

export async function replayFromHome(entry: HistoryEntry, send = false) {
  try {
    if (entry.projectId) {
      const target = openProjects().find((p) => p.id === entry.projectId)
        ?? recentProjects().find((p) => p.id === entry.projectId);
      if (!target?.rootPath) {
        notify(tr("请先打开这条记录所属的项目", "Open the original project to replay this request"), "warn");
        return;
      }
      if (!await switchProject(target.rootPath) || project()?.id !== entry.projectId) return;
    } else {
      showScratchpads();
    }
    // Isolate the snapshot from any in-progress edits to the original endpoint.
    const changedEnv = entry.projectId && entry.envName && entry.envName !== activeEnvId();
    const id = replayHistoryEntry(entry, current(), send && !changedEnv ? "resend" : "preview");
    if (!send) return;
    if (changedEnv) {
      notify(tr("已还原请求，当前环境与记录不同，请确认后发送", "Request restored. Check the changed environment before sending."), "warn");
      return;
    }
    await executeActiveAction(id);
  } catch (err) {
    notify(tr(`回放失败：${String(err)}`, `Replay failed: ${String(err)}`), "error");
  }
}

export function replayHistoryEntry(
  h: HistoryEntry,
  owner = current(),
  mode: "restore" | "preview" | "resend" = "restore",
) {
  const p = owner.project();
  const replay = WorkspaceApi.reconstructHistoryReplay(
    p?.rootPath ?? "",
    owner.activeEnvId(),
    h,
  );
  const match = (p?.endpoints ?? []).find(
    (e) => Boolean(e.relPath) && e.relPath === h.assetRelPath,
  );

  if (match && mode === "restore") {
    const tabId = `tab:${match.relPath}`;
    stopStream(tabId, owner);

    const nextEp: EndpointDoc = deepClone(replay.endpoint ?? match);
    if ((nextEp.kind ?? "http") === "http" || nextEp.kind === "ws") {
      nextEp.pathParams = ensurePathParams(nextEp.path ?? "", nextEp.pathParams);
    }
    const baseEp = deepClone(match);
    if ((baseEp.kind ?? "http") === "http" || baseEp.kind === "ws") {
      baseEp.pathParams = ensurePathParams(baseEp.path ?? "", baseEp.pathParams);
    }

    const nextDraftPayload = serializeEndpointDraft(nextEp);
    const baseDraftPayload = serializeEndpointDraft(baseEp);
    const hasDraft = nextDraftPayload !== baseDraftPayload;
    if (p?.id && match.relPath) {
      try {
        if (hasDraft) {
          WorkspaceApi.saveWorkingDraft(p.id, match.relPath, "", nextDraftPayload);
        } else {
          WorkspaceApi.deleteWorkingDraft(p.id, match.relPath, "");
        }
      } catch {
        // ignore draft persistence error during replay
      }
    }

    const rawMode = globalSettings().defaultWorkbenchMode;
    const initialMode: WorkbenchMode =
      rawMode === "split" || rawMode === "debug" ? rawMode : "blended";
    const resolvedUrl = computeResolvedUrl(nextEp, owner);
    const diagnostics = computeBodyDiagnostics(nextEp, owner);

    batch(() => {
      const existing = requestByPath(owner, match.relPath ?? "");
      if (existing) {
        owner.openTabs.update((tabs) =>
          tabs.map((t) =>
            isRequest(t) && t.id === existing.id
              ? {
                  ...t,
                  activeCaseId: "",
                  bodyDrafts: undefined,
                  hasDraft,
                  loading: false,
                  error: "",
                  mode: t.mode === "doc" ? "blended" : t.mode,
                  endpoint: nextEp,
                  resolvedUrl,
                  diagnostics,
                }
              : t,
          ),
        );
      } else {
        const tab: OpenTab = {
          id: tabId,
          relPath: match.relPath ?? "",
          isScratchpad: false,
          mode: initialMode,
          activeCaseId: "",
          hasDraft,
          hasSpecEdits: false,
          endpoint: nextEp,
          loading: false,
          error: "",
          resolvedUrl,
          diagnostics,
          grpcServices: [],
        };
        owner.openTabs.update((prev) => [...prev, tab]);
      }

      if (owner === current()) activateTab(tabId);
      else owner.activeTabId.set(tabId);

      if (replay.unaryResult) {
        owner.unaryResults.update((prev) => ({
          ...prev,
          [tabId]: replay.unaryResult!,
        }));
      } else {
        owner.unaryResults.update((prev) => {
          if (!(tabId in prev)) return prev;
          const next = { ...prev };
          delete next[tabId];
          return next;
        });
      }

      if (replay.aiTelemetry) {
        owner.streamStates.update((prev) => ({
          ...prev,
          [tabId]: {
            ...defaultStreamState(),
            status: "closed",
            aiTelemetry: replay.aiTelemetry!,
          },
        }));
      }
    });

    if (nextEp.kind === "grpc") {
      void discoverGrpcForTab(tabId, owner);
    }
    return tabId;
  }

  const scratchEp: EndpointDoc = deepClone(
    replay.endpoint ?? {
      kind: h.protocol ?? "http",
      name: `${h.methodOrRpc} History`,
      method: h.methodOrRpc ?? "GET",
      path: h.targetUrl ?? "",
    },
  );
  const scratchId = createScratchpadTab(scratchEp.kind ?? h.protocol ?? "http", scratchEp);
  // A fresh send must never display the previous response if the new request fails.
  if (mode === "resend") return scratchId;
  const targetOwner = current();
  if (replay.unaryResult) {
    targetOwner.unaryResults.update((prev) => ({
      ...prev,
      [scratchId]: replay.unaryResult!,
    }));
  }
  if (replay.aiTelemetry) {
    targetOwner.streamStates.update((prev) => ({
      ...prev,
      [scratchId]: {
        ...defaultStreamState(),
        status: "closed",
        aiTelemetry: replay.aiTelemetry!,
      },
    }));
  }
  return scratchId;
}

export function openResponseDiffWithHistory(targetHistory?: HistoryEntry) {
  const curTab = activeTab();
  const curUnary = curTab ? unaryResults()[curTab.id] : undefined;
  const curBody = curUnary?.body ?? curTab?.endpoint.body ?? "";

  if (targetHistory) {
    let histBody = targetHistory.responseJson ?? "";
    try {
      const parsed = JSON.parse(histBody);
      if (parsed && typeof parsed === "object" && typeof parsed.body === "string") {
        histBody = parsed.body;
      } else {
        histBody = JSON.stringify(parsed, null, 2);
      }
    } catch {
      // keep raw
    }
    diffModal.set({
      open: true,
      title: tr(
        `响应回归 / 跨环境 Diff · ${targetHistory.methodOrRpc} ${targetHistory.targetUrl}`,
        `Response Regression / Cross-Env Diff · ${targetHistory.methodOrRpc} ${targetHistory.targetUrl}`,
      ),
      oldLabel: tr(
        `历史记录 (${targetHistory.envName || "env"} · ${targetHistory.statusCode})`,
        `History (${targetHistory.envName || "env"} · ${targetHistory.statusCode})`,
      ),
      newLabel: curTab
        ? tr(
            `当前工作台 (${activeEnvId()} · ${curUnary?.statusCode ?? "-"})`,
            `Current Workbench (${activeEnvId()} · ${curUnary?.statusCode ?? "-"})`,
          )
        : tr("当前内容", "Current Content"),
      oldValue: histBody,
      newValue: curBody,
      language: "json",
    });
    return;
  }

  if (!curTab) {
    notify(tr("当前没有打开的工作台标签页可供对比", "No open workbench tab to compare"), "warn");
    return;
  }

  const matchingHistory = historyEntries().find(
    (h) => h.assetRelPath && h.assetRelPath === curTab.relPath,
  );
  if (matchingHistory) {
    openResponseDiffWithHistory(matchingHistory);
    return;
  }

  const expectedDoc =
    curTab.endpoint.responseSchemas?.["200"] ??
    curTab.endpoint.aiBenchmarkOutput ??
    "{}";
  diffModal.set({
    open: true,
    title: tr(
      `期望规范 vs 当前响应 Diff · ${curTab.endpoint.name}`,
      `Expected Spec vs Current Response Diff · ${curTab.endpoint.name}`,
    ),
    oldLabel: tr("文档期望 Schema / 标杆示例", "Documented Schema / Benchmark"),
    newLabel: tr("当前最新响应", "Latest Response"),
    oldValue: expectedDoc,
    newValue: curBody || tr("(尚无执行响应)", "(No response yet)"),
    language: "json",
  });
}

export function importCurlCommand(rawCurl: string): boolean {
  try {
    const parsed = InteropApi.parseCurl(rawCurl);
    createScratchpadTab(parsed.kind ?? "http", parsed);
    notify(
      tr(
        `已解析 cURL -> ${(parsed.kind ?? "http").toUpperCase()} ${parsed.method} ${parsed.path}`,
        `Parsed cURL -> ${(parsed.kind ?? "http").toUpperCase()} ${parsed.method} ${parsed.path}`,
      ),
      "success",
    );
    return true;
  } catch (err) {
    notify(tr(`解析 cURL 失败: ${String(err)}`, `Failed to parse cURL: ${String(err)}`), "error");
    return false;
  }
}

export async function importCurlToFolder(
  rawCurl: string,
  targetFolder = "collections",
): Promise<boolean> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath || targetFolder === "__scratchpad__") {
    return importCurlCommand(rawCurl);
  }
  const cleanFolder = targetFolder.trim().replace(/^\/+|\/+$/g, "") || "collections";
  try {
    const relPath = await InteropApi.importCurl(p.rootPath, rawCurl, cleanFolder);
    const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
    expandFolderAncestorsInSidebar(owner, cleanFolder);
    applyLoadedProject(owner, updated);
    const created = (updated.endpoints ?? []).find((e) => e.relPath === relPath);
    if (created && !owner.closed) {
      openEndpointTab(created, "", owner);
    }
    notify(
      tr(`已导入 cURL 接口至 ${relPath}`, `Imported cURL endpoint to ${relPath}`),
      "success",
      owner,
    );
    return true;
  } catch (err) {
    notify(
      tr(`导入 cURL 失败: ${String(err)}`, `Failed to import cURL: ${String(err)}`),
      "error",
      owner,
    );
    return false;
  }
}

export async function importOpenApiSpec(
  specText: string,
  targetFolder = "collections",
): Promise<boolean> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return false;
  try {
    const created = await InteropApi.importOpenapi(p.rootPath, specText, targetFolder);
    const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
    expandFolderAncestorsInSidebar(owner, targetFolder);
    applyLoadedProject(owner, updated);
    const schemaCount = created.filter((item) => item.startsWith("schemas/")).length;
    const endpointCount = created.length - schemaCount;
    notify(
      schemaCount > 0
        ? tr(
            `已同步 OpenAPI / Swagger 至 ${targetFolder || "collections"}（接口 ${endpointCount} 个，数据模型 ${schemaCount} 个 · 可在左侧「模型」栏查看）`,
            `Synced OpenAPI / Swagger to ${targetFolder || "collections"} (${endpointCount} endpoints, ${schemaCount} models · view in Models sidebar)`,
          )
        : tr(
            `已增量同步 OpenAPI / Swagger 至 ${targetFolder || "collections"}（导入/更新 ${created.length} 个文件，已有用例已保留）`,
            `Incrementally synced OpenAPI / Swagger to ${targetFolder || "collections"} (${created.length} files imported/updated, existing cases preserved)`,
          ),
      "success",
      owner,
    );
    return true;
  } catch (err) {
    notify(
      tr(`导入 OpenAPI 失败: ${String(err)}`, `Failed to import OpenAPI: ${String(err)}`),
      "error",
      owner,
    );
    return false;
  }
}

export async function importMcpServersJson(
  rawJson: string,
  targetFolder = "mcp",
): Promise<boolean> {
  const owner = current();
  const p = owner.project();
  if (!p?.rootPath) return false;
  try {
    const created = await InteropApi.importMcpServers(p.rootPath, rawJson, targetFolder);
    const updated = await WorkspaceApi.loadProject(p.rootPath, owner.activeEnvId());
    expandFolderAncestorsInSidebar(owner, targetFolder);
    applyLoadedProject(owner, updated);
    notify(
      tr(
        `已导入 ${created.length} 个 MCP Server 配置至 ${targetFolder || "mcp"}`,
        `Imported ${created.length} MCP Server config(s) to ${targetFolder || "mcp"}`,
      ),
      "success",
      owner,
    );
    return true;
  } catch (err) {
    notify(
      tr(
        `导入 mcpServers JSON 失败: ${String(err)}`,
        `Failed to import mcpServers JSON: ${String(err)}`,
      ),
      "error",
      owner,
    );
    return false;
  }
}

export function clearProjectHistory() {
  const p = project();
  try {
    WorkspaceApi.clearHistory(p?.id ?? "");
    historyEntries.set([]);
    notify(tr("已清空本地执行历史", "Cleared local execution history"), "info");
  } catch (err) {
    notify(tr(`清空历史失败: ${String(err)}`, `Failed to clear history: ${String(err)}`), "error");
  }
}
