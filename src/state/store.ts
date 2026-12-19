//! Central reactive store for Wiredeck Desktop Workbench.
//! Manages Project YAML state, Multi-Service Environments, Open Tabs + Split Tab,
//! 4-Mode Spec×Debug state, 3-layer SQLite Working Drafts, Unary results,
//! 16ms-coalesced StreamSessions, AI SSE × MCP tool bridge, and Modals.

import { batch, computed, setColorScheme, signal } from "nsh";
import {
  EngineApi,
  InteropApi,
  WorkspaceApi,
  type AiTelemetry,
  type CollectionRunReport,
  type EndpointDoc,
  type EnvironmentDoc,
  type GrpcServiceInfo,
  type HistoryEntry,
  type KvParam,
  type McpToolSnapshot,
  type ProjectData,
  type ProtocolKind,
  type RecentProject,
  type SavedCase,
  type SchemaDiagnostic,
  type SchemaDoc,
  type StreamSession,
  type UnaryResult,
  type WireFrame,
} from "wiredeck-native";
import { runUserScript } from "../pipeline/scriptRunner";

export type WorkbenchMode = "blended" | "split" | "debug" | "doc";
export type SidebarSection = "collections" | "schemas" | "runner" | "history";
export type BottomDrawerTab = "console" | "terminal" | "wire";

export interface OpenTab {
  id: string;
  relPath: string; // "" for Scratchpad
  isScratchpad: boolean;
  mode: WorkbenchMode;
  activeCaseId: string; // "" means default / base endpoint
  hasDraft: boolean; // Layer 1 SQLite draft dirty marker (blue dot)
  hasSpecEdits: boolean; // Unsaved spec metadata edits
  endpoint: EndpointDoc;
  loading: boolean;
  error: string;
  resolvedUrl: string;
  diagnostics: SchemaDiagnostic[];
  grpcServices: GrpcServiceInfo[];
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

export const project = signal<ProjectData | null>(null);
export const recentProjects = signal<RecentProject[]>([]);
export const activeEnvId = signal<string>("staging");
export const sidebarSection = signal<SidebarSection>("collections");
export const sidebarFilter = signal<string>("");
export const openTabs = signal<OpenTab[]>([]);
export const activeTabId = signal<string>("");
export const splitRightTabId = signal<string | null>(null);

export const unaryResults = signal<Record<string, UnaryResult>>({});
export const streamStates = signal<Record<string, StreamTabState>>({});
export const historyEntries = signal<HistoryEntry[]>([]);
export const runnerReport = signal<CollectionRunReport | null>(null);
export const runnerBusy = signal<boolean>(false);

export const bottomDrawerOpen = signal<boolean>(false);
export const bottomDrawerTab = signal<BottomDrawerTab>("console");
export const consoleLogs = signal<string[]>([
  "[wiredeck] Native Rust core initialized (HTTP / WS / AI SSE / MCP / gRPC ready)",
]);
export const terminalLines = signal<string[]>([]);
export const terminalResetVersion = signal<number>(0);

export const commandOpen = signal<boolean>(false);
export const envModalOpen = signal<boolean>(false);
export const projectHubOpen = signal<boolean>(false);
export const archiveModalTabId = signal<string | null>(null);
export const importModalOpen = signal<boolean>(false);
export const importModalTab = signal<
  "curl" | "openapi" | "postman" | "mcp" | "export" | "markdown" | "codegen"
>("curl");
export const newEndpointModalOpen = signal<boolean>(false);
export const newEndpointDefaultFolder = signal<string>("collections/order");
export const scratchpadModalOpen = signal<boolean>(false);
export const closeConfirmKind = signal<"project" | "app" | null>(null);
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
export const appAppearance = signal<"dark" | "light">("dark");

// Non-reactive handle registry for active native Rust `StreamSession` instances
const activeNativeSessions = new Map<string, StreamSession>();
let toastSeq = 1;
let lastProjectFingerprint = "";

// ---------------------------------------------------------------------------
// Derived Selectors
// ---------------------------------------------------------------------------

export const activeTab = computed<OpenTab | null>(() => {
  const id = activeTabId();
  return openTabs().find((t) => t.id === id) ?? openTabs()[0] ?? null;
});

export const splitRightTab = computed<OpenTab | null>(() => {
  const id = splitRightTabId();
  if (!id) return null;
  return openTabs().find((t) => t.id === id) ?? null;
});

export const activeEnvironment = computed<EnvironmentDoc | null>(() => {
  const p = project();
  if (!p) return null;
  const envs = p.environments ?? [];
  return envs.find((e) => e.id === activeEnvId()) ?? envs[0] ?? null;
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

export function notify(title: string, kind: ToastNotice["kind"] = "info") {
  const id = toastSeq++;
  toasts.update((prev) => [...prev.slice(-3), { id, title, kind }]);
  appendConsole(`[${kind}] ${title}`);
  setTimeout(() => {
    toasts.update((prev) => prev.filter((t) => t.id !== id));
  }, 3600);
}

export function appendConsole(line: string) {
  const ts = new Date().toTimeString().slice(0, 8);
  consoleLogs.update((prev) => [...prev.slice(-250), `${ts} ${line}`]);
}

export function toggleTheme() {
  const next = appAppearance() === "dark" ? "light" : "dark";
  appAppearance.set(next);
  setColorScheme(next);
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

function computeResolvedUrl(ep: EndpointDoc): string {
  const p = project();
  try {
    return WorkspaceApi.previewUrl(p?.rootPath ?? "", activeEnvId(), ep);
  } catch {
    return ep.path ?? "";
  }
}

function computeBodyDiagnostics(ep: EndpointDoc): SchemaDiagnostic[] {
  const p = project();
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

export async function bootstrapWorkspace() {
  try {
    const p = await WorkspaceApi.initDefaultProject();
    applyLoadedProject(p, true);
  } catch (err) {
    notify(`加载工作区失败: ${String(err)}`, "error");
  }
}

export function applyLoadedProject(p: ProjectData, openFirstEndpoint: boolean) {
  if (p.rootPath) {
    try {
      lastProjectFingerprint = WorkspaceApi.getProjectFingerprint(p.rootPath);
    } catch {
      // ignore
    }
  }
  batch(() => {
    project.set(p);
    activeEnvId.set(p.activeEnvironment || p.defaultEnvironment || p.environments?.[0]?.id || "local");
    try {
      recentProjects.set(WorkspaceApi.listRecentProjects());
      historyEntries.set(WorkspaceApi.listHistory(p.id ?? "", 80));
    } catch {
      // ignore if empty
    }
  });

  // Refresh resolved URLs for already open tabs
  openTabs.update((tabs) =>
    tabs.map((t) => {
      const fresh = !t.isScratchpad
        ? (p.endpoints ?? []).find((e) => e.relPath === t.relPath)
        : undefined;
      const ep = fresh && !t.hasDraft && !t.hasSpecEdits ? deepClone(fresh) : t.endpoint;
      return {
        ...t,
        endpoint: ep,
        resolvedUrl: computeResolvedUrl(ep),
        diagnostics: computeBodyDiagnostics(ep),
      };
    }),
  );

  if (openFirstEndpoint && openTabs().length === 0) {
    const first = (p.endpoints ?? []).find((e) => e.kind === "http") ?? p.endpoints?.[0];
    if (first) {
      openEndpointTab(first);
    }
  }
}

export async function switchProject(rootPath: string) {
  try {
    closeAllStreams();
    openTabs.set([]);
    splitRightTabId.set(null);
    const p = await WorkspaceApi.loadProject(rootPath, null);
    applyLoadedProject(p, true);
    notify(`已切换项目: ${p.name}`, "success");
  } catch (err) {
    notify(`打开项目失败: ${String(err)}`, "error");
  }
}

export async function createNewProjectAt(rootPath: string, name: string) {
  try {
    closeAllStreams();
    openTabs.set([]);
    splitRightTabId.set(null);
    const p = await WorkspaceApi.createProject(rootPath, name);
    applyLoadedProject(p, true);
    notify(`已创建项目: ${p.name}`, "success");
  } catch (err) {
    notify(`创建项目失败: ${String(err)}`, "error");
  }
}

export function closeCurrentProject() {
  closeAllStreams();
  batch(() => {
    openTabs.set([]);
    activeTabId.set("");
    splitRightTabId.set(null);
    project.set(null);
    historyEntries.set([]);
    runnerReport.set(null);
    closeConfirmKind.set(null);
  });
  notify("已关闭当前项目", "info");
}

export function handleProgressiveClose() {
  if (closeConfirmKind() !== null) return;
  const tabs = openTabs();
  if (tabs.length > 0) {
    const cur = activeTab() ?? tabs[tabs.length - 1];
    if (cur) closeTab(cur.id);
    return;
  }
  if (project() !== null) {
    closeConfirmKind.set("project");
    return;
  }
  closeConfirmKind.set("app");
}

export async function switchEnvironment(envId: string) {
  const p = project();
  activeEnvId.set(envId);
  if (!p?.rootPath) return;
  try {
    const updated = await WorkspaceApi.switchEnvironment(p.rootPath, envId);
    applyLoadedProject(updated, false);
    const envName =
      (updated.environments ?? []).find((e) => e.id === envId)?.name ?? envId;
    notify(`已切换环境 -> ${envName}`, "info");
  } catch (err) {
    notify(`切换环境失败: ${String(err)}`, "error");
  }
}

export async function saveEnvironmentDoc(envDoc: EnvironmentDoc) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const updated = await WorkspaceApi.saveEnvironment(p.rootPath, envDoc);
    applyLoadedProject(updated, false);
    notify(`已保存环境 YAML: ${envDoc.name}`, "success");
  } catch (err) {
    notify(`保存环境失败: ${String(err)}`, "error");
  }
}

export async function saveLocalSecretsMap(secrets: Record<string, string>) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const updated = await WorkspaceApi.saveLocalSecrets(
      p.rootPath,
      activeEnvId(),
      secrets,
    );
    applyLoadedProject(updated, false);
    notify("已保存本地密钥 (.env.local，已加入 .gitignore)", "success");
  } catch (err) {
    notify(`保存密钥失败: ${String(err)}`, "error");
  }
}

export async function setRuntimeVariable(key: string, value: string) {
  const p = project();
  if (!p?.id || !p.rootPath) return;
  WorkspaceApi.setRuntimeVar(p.id, activeEnvId(), key, value);
  const updated = await WorkspaceApi.loadProject(p.rootPath, activeEnvId());
  applyLoadedProject(updated, false);
}

export async function deleteRuntimeVariable(key: string) {
  const p = project();
  if (!p?.id || !p.rootPath) return;
  WorkspaceApi.deleteRuntimeVar(p.id, activeEnvId(), key);
  const updated = await WorkspaceApi.loadProject(p.rootPath, activeEnvId());
  applyLoadedProject(updated, false);
}

// ---------------------------------------------------------------------------
// Tab Management, 4-Mode Workbench, Case Loading & Layer-1 SQLite Drafts
// ---------------------------------------------------------------------------

export function openEndpointTab(ep: EndpointDoc, caseId = "") {
  const relPath = ep.relPath ?? "";
  const existing = openTabs().find((t) => !t.isScratchpad && t.relPath === relPath);
  if (existing) {
    activeTabId.set(existing.id);
    if (caseId && existing.activeCaseId !== caseId) {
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

  const tabId = `tab:${relPath || Date.now()}`;
  const tab: OpenTab = {
    id: tabId,
    relPath,
    isScratchpad: !relPath,
    mode: "blended",
    activeCaseId: caseId,
    hasDraft,
    hasSpecEdits: false,
    endpoint: effective,
    loading: false,
    error: "",
    resolvedUrl: computeResolvedUrl(effective),
    diagnostics: computeBodyDiagnostics(effective),
    grpcServices: [],
  };

  batch(() => {
    openTabs.update((prev) => [...prev, tab]);
    activeTabId.set(tabId);
  });

  if (effective.kind === "grpc") {
    void discoverGrpcForTab(tabId);
  }
}

export function createScratchpadTab(kind: ProtocolKind = "http", initialDoc?: EndpointDoc) {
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
        query: [],
        aiAdapter: "openai-chat",
        mcpTransportType: "streamable_http",
        grpcSchemaMode: "proto_file",
      };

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
    openTabs.update((prev) => [...prev, tab]);
    activeTabId.set(id);
  });
}

export function closeTab(tabId: string) {
  stopStream(tabId);
  openTabs.update((prev) => {
    const next = prev.filter((t) => t.id !== tabId);
    if (activeTabId() === tabId) {
      activeTabId.set(next[next.length - 1]?.id ?? "");
    }
    if (splitRightTabId() === tabId) {
      splitRightTabId.set(null);
    }
    return next;
  });
}

export function toggleSplitRightTab() {
  if (splitRightTabId()) {
    splitRightTabId.set(null);
    return;
  }
  const tabs = openTabs();
  const cur = activeTabId();
  const other = tabs.find((t) => t.id !== cur);
  if (other) {
    splitRightTabId.set(other.id);
  } else {
    notify("再打开一个标签页即可左右分屏对照", "info");
  }
}

export function setTabMode(tabId: string, mode: WorkbenchMode) {
  openTabs.update((tabs) =>
    tabs.map((t) => (t.id === tabId ? { ...t, mode } : t)),
  );
}

function applyCaseToEndpoint(base: EndpointDoc, chosen: SavedCase): EndpointDoc {
  const next = deepClone(base);
  if (chosen.body) {
    next.body = chosen.body;
  }
  // Merge case overrides into headers & query preserving spec docs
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
  openTabs.update((tabs) =>
    tabs.map((t) => {
      if (t.id !== tabId) return t;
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
      return {
        ...t,
        activeCaseId: caseId,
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
) {
  const p = project();
  openTabs.update((tabs) =>
    tabs.map((t) => {
      if (t.id !== tabId) return t;
      const nextEp = mutator(deepClone(t.endpoint));
      if (p?.id && t.relPath && !marksSpecEdit) {
        try {
          const draftPayload = JSON.stringify({
            method: nextEp.method,
            service: nextEp.service,
            path: nextEp.path,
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
        hasDraft: marksSpecEdit ? t.hasDraft : true,
        hasSpecEdits: marksSpecEdit ? true : t.hasSpecEdits,
        resolvedUrl: computeResolvedUrl(nextEp),
        diagnostics: computeBodyDiagnostics(nextEp),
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
  notify("已重置本地草稿，恢复磁盘 YAML 状态", "info");
}

/** Layer 2: Saves debug values to YAML `cases:` ONLY without altering `spec:`. */
export async function saveCurrentCase(tabId: string, customName?: string) {
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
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
    `用例 ${(ep.cases?.length ?? 0) + 1}`;

  const savedCase: SavedCase = {
    id: caseId,
    name: caseName,
    headers: (ep.headers ?? []).filter((h) => h.enabled && (h.key ?? "").trim()),
    query: (ep.query ?? []).filter((q) => q.enabled && (q.key ?? "").trim()),
    body: ep.body ?? "",
    variables: {},
    assertions: ep.pipeline?.assertions ?? [],
  };

  try {
    const updated = await WorkspaceApi.saveEndpointCase(
      p.rootPath,
      tab.relPath,
      savedCase,
      activeEnvId(),
    );
    if (p.id) {
      WorkspaceApi.deleteWorkingDraft(p.id, tab.relPath, tab.activeCaseId);
    }
    openTabs.update((tabs) =>
      tabs.map((t) =>
        t.id === tabId ? { ...t, activeCaseId: caseId, hasDraft: false } : t,
      ),
    );
    applyLoadedProject(updated, false);
    notify(`已保存用例「${caseName}」至 YAML (未改动文档 Spec)`, "success");
  } catch (err) {
    notify(`保存用例失败: ${String(err)}`, "error");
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
      title: `同步至接口文档 Spec · ${targetEp.name}`,
      oldLabel: `${tab.relPath} (当前磁盘 YAML)`,
      newLabel: `${tab.relPath} (同步后 YAML)`,
      oldValue: preview.oldYaml ?? "",
      newValue: preview.newYaml ?? "",
      language: "yaml",
      confirmLabel: "确认写入 YAML 文档",
      onConfirm: () => {
        void commitEndpointSpec(tabId, targetEp);
      },
    });
  } catch (err) {
    notify(`生成 YAML 预览失败: ${String(err)}`, "error");
  }
}

export async function commitEndpointSpec(tabId: string, ep: EndpointDoc) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const updated = await WorkspaceApi.saveEndpointSpec(p.rootPath, ep, activeEnvId());
    const tab = openTabs().find((t) => t.id === tabId);
    if (tab && p.id && tab.relPath) {
      WorkspaceApi.deleteWorkingDraft(p.id, tab.relPath, tab.activeCaseId);
    }
    openTabs.update((tabs) =>
      tabs.map((t) =>
        t.id === tabId ? { ...t, endpoint: ep, hasDraft: false, hasSpecEdits: false } : t,
      ),
    );
    diffModal.update((m) => ({ ...m, open: false }));
    applyLoadedProject(updated, false);
    notify(`已同步接口文档至 ${ep.relPath || ep.name}`, "success");
  } catch (err) {
    notify(`写入 YAML 文档失败: ${String(err)}`, "error");
  }
}

export function openArchiveScratchpadModal(tabId: string) {
  archiveModalTabId.set(tabId);
  projectHubOpen.set(true);
}

export async function archiveScratchpadToProject(
  tabId: string,
  folderPath = "collections/general",
  slug = "",
  customName = "",
) {
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
  if (!p?.rootPath || !tab) return;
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
      activeEnvId(),
    );
    const created =
      (updated.endpoints ?? []).find((e) => e.name === ep.name && e.folderPath === targetFolder) ??
      (updated.endpoints ?? []).find((e) => e.name === ep.name);
    openTabs.update((tabs) =>
      tabs.map((t) =>
        t.id === tabId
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
    archiveModalTabId.set(null);
    projectHubOpen.set(false);
    applyLoadedProject(updated, false);
    notify(`已归档至项目: ${created?.relPath ?? ep.name}`, "success");
  } catch (err) {
    notify(`归档失败: ${String(err)}`, "error");
  }
}

export async function deleteEndpointFromProject(relPath: string) {
  const p = project();
  if (!p?.rootPath || !relPath) return;
  try {
    const updated = await WorkspaceApi.deleteEndpoint(p.rootPath, relPath, activeEnvId());
    const tabToClose = openTabs().find((t) => t.relPath === relPath);
    if (tabToClose) {
      closeTab(tabToClose.id);
    }
    applyLoadedProject(updated, false);
    notify(`已删除接口文件: ${relPath}`, "info");
  } catch (err) {
    notify(`删除接口失败: ${String(err)}`, "error");
  }
}

export async function checkExternalProjectChanges(forceReload = false) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const fp = WorkspaceApi.getProjectFingerprint(p.rootPath);
    if (forceReload || (lastProjectFingerprint && fp !== lastProjectFingerprint)) {
      const updated = await WorkspaceApi.loadProject(p.rootPath, activeEnvId());
      applyLoadedProject(updated, false);
      notify(
        fp !== lastProjectFingerprint
          ? "检测到磁盘 YAML / .proto 变更，已自动热重载项目（本地草稿已保留）"
          : "已重新扫描磁盘 YAML 项目资产",
        "info",
      );
    }
    lastProjectFingerprint = fp;
  } catch (err) {
    notify(`扫描磁盘变更失败: ${String(err)}`, "error");
  }
}

export async function createEndpointInProject(name: string, kind: ProtocolKind, folderPath: string) {
  const p = project();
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
            : "default",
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
    description: "在此补充接口业务说明与接入注意事项。",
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
    const updated = await WorkspaceApi.saveEndpointSpec(p.rootPath, ep, activeEnvId());
    applyLoadedProject(updated, false);
    const created = (updated.endpoints ?? []).find((e) => e.name === ep.name);
    if (created) openEndpointTab(created);
    notify(`已新建 ${kind.toUpperCase()} 接口: ${ep.name}`, "success");
  } catch (err) {
    notify(`新建接口失败: ${String(err)}`, "error");
  }
}

export async function saveSchemaModel(schemaDoc: SchemaDoc) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const updated = await WorkspaceApi.saveSchema(p.rootPath, schemaDoc, activeEnvId());
    applyLoadedProject(updated, false);
    notify(`已保存数据模型 ${schemaDoc.name}`, "success");
  } catch (err) {
    notify(`保存模型失败: ${String(err)}`, "error");
  }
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
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
  if (!tab) return;

  openTabs.update((tabs) =>
    tabs.map((t) => (t.id === tabId ? { ...t, loading: true, error: "" } : t)),
  );

  const flatVars = buildFlatVars();
  const preRes = runUserScript(
    tab.endpoint.pipeline?.preScript ?? "",
    "pre",
    flatVars,
    tab.endpoint,
  );
  for (const line of preRes.logs) appendConsole(line);

  try {
    const result = await EngineApi.sendHttp({
      projectRoot: p?.rootPath ?? "",
      projectId: p?.id ?? "",
      envId: activeEnvId(),
      endpoint: tab.endpoint,
      extraVars: preRes.updatedVars,
    });

    const postRes = runUserScript(
      tab.endpoint.pipeline?.postScript ?? "",
      "post",
      { ...flatVars, ...preRes.updatedVars, ...(result.extractedVars ?? {}) },
      tab.endpoint,
      result,
    );
    for (const line of postRes.logs) appendConsole(line);

    if (p?.id) {
      for (const [k, v] of Object.entries({ ...preRes.updatedVars, ...postRes.updatedVars })) {
        WorkspaceApi.setRuntimeVar(p.id, activeEnvId(), k, v);
      }
    }

    const mergedResult: UnaryResult = {
      ...result,
      assertions: [...(result.assertions ?? []), ...postRes.assertions],
    };

    unaryResults.update((prev) => ({ ...prev, [tabId]: mergedResult }));
    openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: "" } : t)),
    );

    if (p?.rootPath) {
      try {
        historyEntries.set(WorkspaceApi.listHistory(p.id ?? "", 80));
        if (Object.keys(result.extractedVars ?? {}).length > 0 || Object.keys(postRes.updatedVars).length > 0) {
          const refreshed = await WorkspaceApi.loadProject(p.rootPath, activeEnvId());
          applyLoadedProject(refreshed, false);
        }
      } catch {
        // ignore
      }
    }
  } catch (err) {
    const msg = String(err);
    openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: msg } : t)),
    );
    notify(`HTTP 请求失败: ${msg}`, "error");
  }
}

export async function sendGrpcUnaryForTab(tabId: string) {
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
  if (!tab) return;
  openTabs.update((tabs) =>
    tabs.map((t) => (t.id === tabId ? { ...t, loading: true, error: "" } : t)),
  );
  try {
    const result = await EngineApi.invokeGrpcUnary({
      projectRoot: p?.rootPath ?? "",
      projectId: p?.id ?? "",
      envId: activeEnvId(),
      endpoint: tab.endpoint,
    });
    unaryResults.update((prev) => ({ ...prev, [tabId]: result }));
    openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: "" } : t)),
    );
    if (p?.id) {
      historyEntries.set(WorkspaceApi.listHistory(p.id, 80));
    }
  } catch (err) {
    const msg = String(err);
    openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, loading: false, error: msg } : t)),
    );
    notify(`gRPC 调用失败: ${msg}`, "error");
  }
}

export async function discoverGrpcForTab(tabId: string) {
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
  if (!tab) return;
  try {
    const services = await EngineApi.discoverGrpc(
      p?.rootPath ?? "",
      activeEnvId(),
      tab.endpoint,
    );
    openTabs.update((tabs) =>
      tabs.map((t) => (t.id === tabId ? { ...t, grpcServices: services } : t)),
    );
    appendConsole(
      `[grpc] Discovered ${services.length} service(s) for ${tab.endpoint.name}`,
    );
  } catch (err) {
    appendConsole(`[grpc:warn] ${String(err)}`);
  }
}

/** Collects tools from mounted MCP servers (live session if connected, else offline YAML snapshot). */
function collectMountedMcpTools(ep: EndpointDoc): McpToolSnapshot[] {
  const p = project();
  if (!p) return [];
  const mounts = ep.aiMcpMounts ?? [];
  const tools: McpToolSnapshot[] = [];
  for (const mount of mounts) {
    const rel = mount.mcpRelPath ?? "";
    const mcpTab = openTabs().find((t) => t.relPath === rel);
    const liveTools = mcpTab ? streamStates()[mcpTab.id]?.mcpTools ?? [] : [];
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

export async function startStreamForTab(tabId: string, bodyOverride?: string) {
  stopStream(tabId);
  const p = project();
  const tab = openTabs().find((t) => t.id === tabId);
  if (!tab) return;

  const ep = deepClone(tab.endpoint);
  if (bodyOverride !== undefined) {
    ep.body = bodyOverride;
  }

  const injectedMcpTools =
    ep.kind === "aisse" ? collectMountedMcpTools(ep) : [];

  streamStates.update((prev) => ({
    ...prev,
    [tabId]: { ...defaultStreamState(), status: "connecting" },
  }));

  let session: StreamSession;
  try {
    session = EngineApi.startStream({
      projectRoot: p?.rootPath ?? "",
      projectId: p?.id ?? "",
      envId: activeEnvId(),
      endpoint: ep,
      injectedMcpTools,
    });
  } catch (err) {
    streamStates.update((prev) => ({
      ...prev,
      [tabId]: { ...defaultStreamState(), status: "error", error: String(err) },
    }));
    notify(`启动流会话失败: ${String(err)}`, "error");
    return;
  }

  activeNativeSessions.set(tabId, session);

  // Consume 16ms-coalesced batches until stream closes
  void (async () => {
    try {
      while (activeNativeSessions.get(tabId) === session) {
        const nextBatch = await session.nextBatch();
        if (!nextBatch) break;

        const newStderr: string[] = [];
        for (const f of nextBatch.frames ?? []) {
          if (f.channel === "mcp.stderr" && f.payload) {
            newStderr.push(f.payload);
          }
        }
        if (newStderr.length > 0) {
          terminalLines.update((prev) => [...prev.slice(-400), ...newStderr]);
        }

        streamStates.update((prev) => {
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
      streamStates.update((prev) => ({
        ...prev,
        [tabId]: {
          ...(prev[tabId] ?? defaultStreamState()),
          status: "error",
          error: String(err),
        },
      }));
    } finally {
      if (activeNativeSessions.get(tabId) === session) {
        activeNativeSessions.delete(tabId);
      }
      if (p?.id) {
        try {
          historyEntries.set(WorkspaceApi.listHistory(p.id, 80));
        } catch {
          // ignore
        }
      }
    }
  })();
}

export async function sendStreamMessage(tabId: string, payload: string) {
  const session = activeNativeSessions.get(tabId);
  if (!session) {
    notify("当前连接未处于活跃状态", "warn");
    return;
  }
  try {
    await session.send(payload);
  } catch (err) {
    notify(`发送消息失败: ${String(err)}`, "error");
  }
}

export async function halfCloseGrpcStream(tabId: string) {
  const session = activeNativeSessions.get(tabId);
  if (!session) return;
  try {
    await session.halfClose();
    notify("已发送 Half-Close 结束客户端发送流", "info");
  } catch (err) {
    notify(`Half-Close 失败: ${String(err)}`, "error");
  }
}

export async function invokeMcpToolOnTab(
  tabId: string,
  toolName: string,
  argumentsJson: string,
): Promise<string> {
  const session = activeNativeSessions.get(tabId);
  if (!session) {
    throw new Error("MCP Server 未连接，请先点击 Connect");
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
  const tab = openTabs().find((t) => t.id === aiTabId);
  if (!tab) return;

  let toolOutput = manualMockResult;
  if (toolOutput === undefined) {
    // Find a connected mounted MCP server exposing this tool
    let foundMcpTabId: string | null = null;
    for (const mount of tab.endpoint.aiMcpMounts ?? []) {
      const candidateTab = openTabs().find((t) => t.relPath === mount.mcpRelPath);
      if (candidateTab && activeNativeSessions.has(candidateTab.id)) {
        foundMcpTabId = candidateTab.id;
        break;
      }
    }
    if (!foundMcpTabId) {
      notify(
        `请先连接挂载的 MCP Server（或在下方填写模拟返回结果）再执行 ${toolName}`,
        "warn",
      );
      return;
    }
    try {
      toolOutput = await invokeMcpToolOnTab(foundMcpTabId, toolName, argumentsJson);
      appendConsole(`[ai×mcp] ${toolName} -> ${toolOutput.slice(0, 160)}`);
    } catch (err) {
      notify(`MCP 执行工具 ${toolName} 失败: ${String(err)}`, "error");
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
    updateTabDraft(aiTabId, (ep) => ({ ...ep, body: nextBody }));
    await startStreamForTab(aiTabId, nextBody);
    notify(`已携带 ${toolName} 结果发起下一轮 AI SSE 流式续写`, "success");
  } catch (err) {
    notify(`组装多轮对话 JSON 失败: ${String(err)}`, "error");
  }
}

export function stopStream(tabId: string) {
  const session = activeNativeSessions.get(tabId);
  if (session) {
    activeNativeSessions.delete(tabId);
    try {
      session.close();
      session.dispose();
    } catch {
      // ignore
    }
  }
  streamStates.update((prev) => {
    const cur = prev[tabId];
    if (!cur || cur.status === "idle" || cur.status === "closed") return prev;
    return { ...prev, [tabId]: { ...cur, status: "closed" } };
  });
}

export function closeAllStreams() {
  for (const [id, sess] of activeNativeSessions.entries()) {
    try {
      sess.close();
      sess.dispose();
    } catch {
      // ignore
    }
    activeNativeSessions.delete(id);
  }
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
  const p = project();
  if (!p?.rootPath) return;
  runnerBusy.set(true);
  try {
    const report = await EngineApi.runCollectionAdvanced({
      rootPath: p.rootPath,
      envId: activeEnvId(),
      folderFilter: opts.folderFilter ?? "",
      concurrency: opts.concurrency ?? 1,
      datasetText: opts.datasetText ?? "",
      runSavedCases: opts.runSavedCases ?? false,
    });
    runnerReport.set(report);
    notify(
      `集合运行完成: ${report.passed ?? 0}/${report.total ?? 0} 通过 (P50 ${report.p50Ms ?? 0}ms · P95 ${report.p95Ms ?? 0}ms)`,
      (report.failed ?? 0) === 0 ? "success" : "warn",
    );
  } catch (err) {
    notify(`集合测试失败: ${String(err)}`, "error");
  } finally {
    runnerBusy.set(false);
  }
}

export async function importPostmanOrApifoxJson(rawJson: string) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const created = await InteropApi.importPostmanOrApifox(p.rootPath, rawJson);
    const updated = await WorkspaceApi.loadProject(p.rootPath, activeEnvId());
    applyLoadedProject(updated, false);
    notify(`已导入 Postman / Apifox 资产（共 ${created.length} 个文件，已有用例已保留）`, "success");
  } catch (err) {
    notify(`导入 Postman / Apifox 失败: ${String(err)}`, "error");
  }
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
      title: `响应回归 / 跨环境 Diff · ${targetHistory.methodOrRpc} ${targetHistory.targetUrl}`,
      oldLabel: `历史记录 (${targetHistory.envName || "env"} · ${targetHistory.statusCode})`,
      newLabel: curTab ? `当前工作台 (${activeEnvId()} · ${curUnary?.statusCode ?? "-"})` : "当前内容",
      oldValue: histBody,
      newValue: curBody,
      language: "json",
    });
    return;
  }

  if (!curTab) {
    notify("当前没有打开的工作台标签页可供对比", "warn");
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
    title: `期望规范 vs 当前响应 Diff · ${curTab.endpoint.name}`,
    oldLabel: "文档期望 Schema / 标杆示例",
    newLabel: "当前最新响应",
    oldValue: expectedDoc,
    newValue: curBody || "(尚无执行响应)",
    language: "json",
  });
}

export function importCurlCommand(rawCurl: string): boolean {
  try {
    const parsed = InteropApi.parseCurl(rawCurl);
    createScratchpadTab(parsed.kind ?? "http", parsed);
    notify(
      `已解析 cURL -> ${(parsed.kind ?? "http").toUpperCase()} ${parsed.method} ${parsed.path}`,
      "success",
    );
    return true;
  } catch (err) {
    notify(`解析 cURL 失败: ${String(err)}`, "error");
    return false;
  }
}

export async function importOpenApiSpec(specText: string) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const created = await InteropApi.importOpenapi(p.rootPath, specText);
    const updated = await WorkspaceApi.loadProject(p.rootPath, activeEnvId());
    applyLoadedProject(updated, false);
    notify(`已增量同步 OpenAPI（导入/更新 ${created.length} 个文件，已有用例已保留）`, "success");
  } catch (err) {
    notify(`导入 OpenAPI 失败: ${String(err)}`, "error");
  }
}

export async function importMcpServersJson(rawJson: string) {
  const p = project();
  if (!p?.rootPath) return;
  try {
    const created = await InteropApi.importMcpServers(p.rootPath, rawJson);
    const updated = await WorkspaceApi.loadProject(p.rootPath, activeEnvId());
    applyLoadedProject(updated, false);
    notify(`已导入 ${created.length} 个 MCP Server 配置`, "success");
  } catch (err) {
    notify(`导入 mcpServers JSON 失败: ${String(err)}`, "error");
  }
}

export function clearProjectHistory() {
  const p = project();
  try {
    WorkspaceApi.clearHistory(p?.id ?? "");
    historyEntries.set([]);
    notify("已清空本地执行历史", "info");
  } catch (err) {
    notify(`清空历史失败: ${String(err)}`, "error");
  }
}
