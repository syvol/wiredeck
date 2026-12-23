//! Environment, Multi-Service Base URLs, Network Policy (Proxy/TLS),
//! Private `.env.local` Secrets, and SQLite Runtime Variables Manager Modal.

import { computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
import { Button, Checkbox, Dialog, Input, Tab, Tabs } from "nsh/base";
import type { EnvironmentDoc } from "wiredeck-native";
import { AppSelect, type AppSelectOption } from "../editors/AppSelect";
import { tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import {
  activeEnvId,
  activeEnvironment,
  deleteRuntimeVariable,
  envModalOpen,
  globalSettings,
  openGlobalSettings,
  project,
  saveEnvironmentDoc,
  saveLocalSecretsMap,
  setRuntimeVariable,
  switchEnvironment,
} from "../state/store";

type EnvProxyMode = "global" | "direct" | "system" | "http" | "socks5";

interface EnvDraft {
  name: string;
  proxy: string;
  insecureTls: boolean;
  services: [string, string][];
  variables: [string, string][];
}

function detectEnvProxyMode(raw: string): EnvProxyMode {
  const v = raw.trim().toLowerCase();
  if (!v || v === "global" || v === "inherit") return "global";
  if (v === "direct") return "direct";
  if (v === "system") return "system";
  if (v.startsWith("socks5://") || v.startsWith("socks5h://")) return "socks5";
  return "http";
}

function normalizeProxyForSave(mode: EnvProxyMode, raw: string): string {
  if (mode === "global") return "global";
  if (mode === "direct") return "direct";
  if (mode === "system") return "system";
  const trimmed = raw.trim();
  if (!trimmed) {
    return mode === "socks5" ? "socks5://127.0.0.1:1080" : "http://127.0.0.1:7890";
  }
  if (trimmed.includes("://")) return trimmed;
  return mode === "socks5" ? `socks5://${trimmed}` : `http://${trimmed}`;
}

function sortServiceEntries(services?: Record<string, string>): [string, string][] {
  return Object.entries(services ?? {}).sort(([a], [b]) => {
    if (a === "default" && b !== "default") return -1;
    if (b === "default" && a !== "default") return 1;
    return a.localeCompare(b);
  });
}

function draftFromEnv(env?: EnvironmentDoc): EnvDraft {
  return {
    name: env?.name ?? env?.id ?? "",
    proxy: env?.network?.proxy ?? "direct",
    insecureTls: env?.network?.insecureTls ?? true,
    services: sortServiceEntries(env?.services),
    variables: Object.entries(env?.variables ?? {}),
  };
}

function buildEnvDocFromDraft(
  envId: string,
  draft: EnvDraft,
  saved?: EnvironmentDoc,
): EnvironmentDoc {
  const services: Record<string, string> = {};
  for (const [k, v] of draft.services) {
    if (k.trim()) services[k.trim()] = v;
  }
  const variables: Record<string, string> = {};
  for (const [k, v] of draft.variables) {
    if (k.trim()) variables[k.trim()] = v;
  }
  return {
    id: envId,
    name: draft.name.trim() || envId,
    color: saved?.color || "#3b82f6",
    network: {
      proxy: normalizeProxyForSave(detectEnvProxyMode(draft.proxy), draft.proxy),
      insecureTls: draft.insecureTls,
      timeoutMs: saved?.network?.timeoutMs ?? 0,
    },
    services,
    variables,
  };
}

function normalizeRecordMap(entries: [string, string][]): Map<string, string> {
  const map = new Map<string, string>();
  for (const [k, v] of entries) {
    const trimmed = k.trim();
    if (trimmed) map.set(trimmed, v);
  }
  return map;
}

function isSameRecord(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (!b.has(k) || b.get(k) !== v) return false;
  }
  return true;
}

function isDraftDirty(draft: EnvDraft | undefined, saved?: EnvironmentDoc): boolean {
  if (!draft || !saved) return false;
  const savedDraft = draftFromEnv(saved);
  const normDraftName = draft.name.trim() || saved.id || "";
  const normSavedName = savedDraft.name.trim() || saved.id || "";
  if (normDraftName !== normSavedName) return true;
  const normDraftProxy = normalizeProxyForSave(detectEnvProxyMode(draft.proxy), draft.proxy);
  const normSavedProxy = normalizeProxyForSave(detectEnvProxyMode(savedDraft.proxy), savedDraft.proxy);
  if (normDraftProxy !== normSavedProxy) return true;
  if (draft.insecureTls !== savedDraft.insecureTls) return true;
  if (!isSameRecord(normalizeRecordMap(draft.services), normalizeRecordMap(savedDraft.services))) {
    return true;
  }
  if (!isSameRecord(normalizeRecordMap(draft.variables), normalizeRecordMap(savedDraft.variables))) {
    return true;
  }
  return false;
}

export function EnvManagerModal() {
  const modalTab = signal<"services" | "secrets" | "runtime">("services");
  const selectedEnvId = linkedSignal<string>(() => activeEnvId());
  const creatingEnv = signal(false);
  const newEnvName = signal("");
  const revealAllSecrets = signal(false);
  const revealedRows = signal<Record<number, boolean>>({});
  const envDrafts = signal<Record<string, EnvDraft>>({});
  const confirmClose = signal(false);

  const selectedEnv = computed(() => {
    const p = project();
    return (
      (p?.environments ?? []).find((e) => e.id === selectedEnvId()) ??
      p?.environments?.[0]
    );
  });

  const effectiveEnvId = computed(() => selectedEnv()?.id ?? selectedEnvId());
  const draftKeyFor = (envId: string) => `${project()?.rootPath ?? ""}::${envId}`;

  const currentDraft = computed<EnvDraft>(() => {
    const env = selectedEnv();
    const id = env?.id ?? selectedEnvId();
    if (!id) return draftFromEnv(undefined);
    return envDrafts()[draftKeyFor(id)] ?? draftFromEnv(env);
  });

  const updateCurrentDraft = (mutator: (prev: EnvDraft) => EnvDraft) => {
    const env = selectedEnv();
    const id = env?.id ?? selectedEnvId();
    if (!id) return;
    const key = draftKeyFor(id);
    envDrafts.update((prev) => {
      const base = prev[key] ?? draftFromEnv(env);
      return { ...prev, [key]: mutator(base) };
    });
  };

  const clearEnvDraft = (envId: string) => {
    const key = draftKeyFor(envId);
    envDrafts.update((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const isEnvDirty = (envId: string) => {
    const p = project();
    if (!p || !envId) return false;
    const saved = (p.environments ?? []).find((e) => e.id === envId);
    return isDraftDirty(envDrafts()[draftKeyFor(envId)], saved);
  };

  const dirtyEnvIds = computed(() => {
    const p = project();
    if (!p) return [];
    const out: string[] = [];
    for (const env of p.environments ?? []) {
      const id = env.id ?? "";
      if (id && isDraftDirty(envDrafts()[draftKeyFor(id)], env)) {
        out.push(id);
      }
    }
    return out;
  });

  // Per-environment editable fields backed by `envDrafts` (survives tab switches, `.env.local` saves, and env selection)
  const editName = () => currentDraft().name;
  const editProxy = () => currentDraft().proxy;
  const editInsecureTls = () => currentDraft().insecureTls;
  const editServices = () => currentDraft().services;
  const editVars = () => currentDraft().variables;

  const lastHttpProxy = signal("http://127.0.0.1:7890");
  const lastSocksProxy = signal("socks5://127.0.0.1:1080");
  const proxyMode = computed<EnvProxyMode>(() => detectEnvProxyMode(editProxy()));
  const globalProxySummary = computed(() => {
    const gp = globalSettings().proxy;
    const m = gp?.mode || "direct";
    if (m === "system") return tr("当前全局: 跟随系统代理", "Global: System Proxy");
    if (m === "http" || m === "socks5") {
      return `${tr("当前全局", "Global")}: ${gp?.url || m}`;
    }
    return tr("当前全局: 直连", "Global: Direct");
  });
  const proxyOptions = computed<AppSelectOption[]>(() => [
    {
      value: "global",
      title: tr("跟随全局代理设置", "Follow Global Proxy"),
      subtitle: globalProxySummary(),
      dotColor: "#3b82f6",
    },
    {
      value: "direct",
      title: tr("直连 (不使用代理)", "Direct (No Proxy)"),
      subtitle: "direct",
      dotColor: "#22c55e",
    },
    {
      value: "system",
      title: tr("跟随系统代理", "System Proxy"),
      subtitle: "system",
      dotColor: "#0ea5e9",
    },
    {
      value: "http",
      title: tr("自定义 HTTP 代理", "Custom HTTP Proxy"),
      subtitle: "http://host:port",
      dotColor: "#f59e0b",
    },
    {
      value: "socks5",
      title: tr("自定义 SOCKS5 代理", "Custom SOCKS5 Proxy"),
      subtitle: "socks5://host:port",
      dotColor: "#a855f7",
    },
  ]);
  const currentProxyOption = computed(
    () => proxyOptions().find((o) => o.value === proxyMode()) ?? proxyOptions()[1],
  );

  // Editable buffer for `.env.local` private secrets
  const editSecrets = linkedSignal<[string, string][]>(() =>
    Object.entries(project()?.localSecrets ?? {}),
  );
  const newRtKey = signal("");
  const newRtVal = signal("");

  const saveSelectedEnv = async () => {
    const id = effectiveEnvId();
    if (!id) return;
    const doc = buildEnvDocFromDraft(id, currentDraft(), selectedEnv());
    const ok = await saveEnvironmentDoc(doc, false);
    if (ok) clearEnvDraft(id);
  };

  const activateSelectedEnv = async () => {
    const id = effectiveEnvId();
    if (!id) return;
    if (isEnvDirty(id)) {
      const doc = buildEnvDocFromDraft(id, currentDraft(), selectedEnv());
      const ok = await saveEnvironmentDoc(doc, true);
      if (ok) clearEnvDraft(id);
      return;
    }
    await switchEnvironment(id);
  };

  const createNewEnvironment = async () => {
    const label = newEnvName().trim();
    if (!label) return;
    let slug =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "") || `env_${Date.now()}`;
    const existingIds = new Set((project()?.environments ?? []).map((e) => e.id ?? ""));
    if (existingIds.has(slug)) {
      let suffix = 2;
      while (existingIds.has(`${slug}_${suffix}`)) suffix += 1;
      slug = `${slug}_${suffix}`;
    }
    const templateServices = selectedEnv()?.services ?? activeEnvironment()?.services ?? {};
    const serviceKeys = Object.keys(templateServices).filter((k) => k.trim());
    const initialServices: Record<string, string> = {};
    if (serviceKeys.length > 0) {
      for (const k of serviceKeys) {
        initialServices[k] = "http://127.0.0.1:8080";
      }
    } else {
      initialServices["default"] = "http://127.0.0.1:8080";
    }
    const doc: EnvironmentDoc = {
      id: slug,
      name: label,
      color: "#06b6d4",
      network: {
        proxy: "global",
        insecureTls: true,
        timeoutMs: 0,
      },
      services: initialServices,
      variables: {},
    };
    const ok = await saveEnvironmentDoc(doc, false);
    if (!ok) return;
    selectedEnvId.set(slug);
    newEnvName.set("");
    creatingEnv.set(false);
  };

  const requestCloseModal = () => {
    if (dirtyEnvIds().length === 0) {
      confirmClose.set(false);
      envModalOpen.set(false);
      return;
    }
    confirmClose.set(true);
  };

  const discardAndCloseModal = () => {
    confirmClose.set(false);
    envDrafts.set({});
    envModalOpen.set(false);
  };

  const saveAndCloseModal = async () => {
    const p = project();
    if (!p) {
      discardAndCloseModal();
      return;
    }
    const ids = dirtyEnvIds();
    for (const id of ids) {
      const saved = (p.environments ?? []).find((e) => e.id === id);
      const draft = envDrafts()[draftKeyFor(id)];
      if (!draft) continue;
      const doc = buildEnvDocFromDraft(id, draft, saved);
      const ok = await saveEnvironmentDoc(doc, false);
      if (!ok) return;
      clearEnvDraft(id);
    }
    confirmClose.set(false);
    envModalOpen.set(false);
  };

  const saveSecrets = async () => {
    const map: Record<string, string> = {};
    for (const [k, v] of editSecrets()) {
      if (k.trim()) map[k.trim()] = v;
    }
    await saveLocalSecretsMap(map);
  };

  return (
    <Dialog
      open={envModalOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) requestCloseModal();
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="env-manager-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[840px] max-w-[92%] h-[580px] max-h-[82%] bg-card border border-border rounded-xl shadow-2xl flex-col overflow-hidden"
      >
      {/* Header */}
      <View class="px-4 py-3 border-b border-border bg-sidebar flex-row items-center justify-between gap-3">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm font-bold text-foreground">
            {tr("环境、多前置服务与四层变量管理", "Environments, Services & 4-Layer Variables")}
          </Text>
          <Text class="text-[11px] text-muted-foreground line-clamp-1">
            {tr(
              "优先级：Runtime (SQLite) > .env.local 密钥 (Git 忽略) > 当前环境 YAML > 全局变量",
              "Precedence: Runtime (SQLite) > .env.local Secrets (Git-ignored) > Active Env YAML > Globals",
            )}
          </Text>
        </View>
        <Button
          testID="env-close-btn"
          onPress={requestCloseModal}
          class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
        >
          <Text class="text-xs text-secondary-foreground">{tr("关闭", "Close")}</Text>
        </Button>
      </View>

      {/* Unsaved Edits Close Confirmation Bar */}
      <If when={confirmClose()}>
        <View
          testID="env-unsaved-confirm-bar"
          class="px-4 py-2 border-b border-amber-500/40 bg-amber-500/10 flex-row items-center justify-between gap-3"
        >
          <Text class="text-xs font-medium text-amber-700 dark:text-amber-300 flex-1 min-w-0">
            {tr(
              `检测到 ${dirtyEnvIds().length} 个环境有未保存的 YAML 修改，是否先保存再关闭？`,
              `${dirtyEnvIds().length} environment(s) have unsaved YAML changes. Save before closing?`,
            )}
          </Text>
          <View class="flex-row items-center gap-2 shrink-0">
            <Button
              testID="env-save-and-close-btn"
              onPress={() => void saveAndCloseModal()}
              class="h-7 px-3 rounded bg-primary items-center justify-center"
            >
              <Text class="text-xs font-semibold text-primary-foreground">{tr("保存并关闭", "Save & Close")}</Text>
            </Button>
            <Button
              testID="env-discard-and-close-btn"
              onPress={discardAndCloseModal}
              class="h-7 px-2.5 rounded bg-destructive/15 hover:bg-destructive/25 border border-destructive/40 items-center justify-center"
            >
              <Text class="text-xs font-medium text-destructive">{tr("放弃修改", "Discard")}</Text>
            </Button>
            <Button
              testID="env-cancel-close-btn"
              onPress={() => confirmClose.set(false)}
              class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("继续编辑", "Keep Editing")}</Text>
            </Button>
          </View>
        </View>
      </If>

      {/* Top Tabs */}
      <View class="px-4 py-2 border-b border-border bg-muted/30 flex-row items-center justify-between">
        <Tabs orientation="horizontal" class="flex-row gap-1">
          <Tab
            testID="env-tab-services"
            selected={modalTab() === "services"}
            onPress={() => modalTab.set("services")}
            class="px-3 py-1 rounded-md hover:bg-accent/60 selected:bg-primary/15 selected:border selected:border-primary/40"
          >
            <Text
              class={
                modalTab() === "services"
                  ? "text-xs font-semibold text-primary"
                  : "text-xs font-medium text-muted-foreground"
              }
            >
              {tr("环境与多服务 (YAML)", "Environments & Services (YAML)")}{dirtyEnvIds().length > 0 ? " ●" : ""}
            </Text>
          </Tab>
          <Tab
            testID="env-tab-secrets"
            selected={modalTab() === "secrets"}
            onPress={() => modalTab.set("secrets")}
            class="px-3 py-1 rounded-md hover:bg-accent/60 selected:bg-primary/15 selected:border selected:border-primary/40"
          >
            <Text
              class={
                modalTab() === "secrets"
                  ? "text-xs font-semibold text-primary"
                  : "text-xs font-medium text-muted-foreground"
              }
            >
              {tr("🔒 本地私有密钥 (.env.local)", "🔒 Local Secrets (.env.local)")}
            </Text>
          </Tab>
          <Tab
            selected={modalTab() === "runtime"}
            onPress={() => modalTab.set("runtime")}
            class="px-3 py-1 rounded-md hover:bg-accent/60 selected:bg-primary/15 selected:border selected:border-primary/40"
          >
            <Text
              class={
                modalTab() === "runtime"
                  ? "text-xs font-semibold text-primary"
                  : "text-xs font-medium text-muted-foreground"
              }
            >
              {tr("⚡ Runtime 运行态变量 (SQLite)", "⚡ Runtime Variables (SQLite)")}
            </Text>
          </Tab>
        </Tabs>
      </View>

      {/* Tab 1: Multi-Service Environments */}
      <If when={modalTab() === "services"}>
        <View class="flex-1 flex-row min-h-0 overflow-hidden">
          <View class="w-52 bg-sidebar border-r border-border p-2.5 flex-col gap-1.5 min-h-0 overflow-hidden">
            <Scroll class="flex-1">
              <View class="gap-1.5">
                <Each of={project()?.environments ?? []} key={(e) => e.id ?? ""}>
                  {(env) => (
                    <Button
                      testID={`env-item-${env().id}`}
                      onPress={() => selectedEnvId.set(env().id ?? "")}
                      class={
                        selectedEnvId() === env().id
                          ? "p-2 rounded-md bg-primary/15 border border-primary/50 flex-row items-center gap-2"
                          : "p-2 rounded-md bg-card border border-border hover:bg-accent flex-row items-center gap-2"
                      }
                    >
                      <View
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          backgroundColor: env().color || "#3b82f6",
                        }}
                        class="shrink-0"
                      />
                      <Text class="text-xs font-medium text-foreground flex-1 min-w-0 line-clamp-1">
                        {env().name}
                        {isEnvDirty(env().id ?? "") ? " ●" : ""}
                      </Text>
                      <If when={activeEnvId() === env().id}>
                        <View class="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 shrink-0">
                          <Text class="text-[9px] font-semibold text-emerald-600 dark:text-emerald-400">
                            {tr("生效中", "Active")}
                          </Text>
                        </View>
                      </If>
                    </Button>
                  )}
                </Each>
              </View>
            </Scroll>

            <If
              when={creatingEnv()}
              else={
                <Button
                  testID="env-new-btn"
                  onPress={() => creatingEnv.set(true)}
                  class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                >
                  <Text class="text-[11px] font-medium text-secondary-foreground">{tr("+ 新建环境", "+ New Environment")}</Text>
                </Button>
              }
            >
              <View class="p-2 rounded bg-card border border-primary/40 gap-1.5">
                <Input
                  testID="env-new-name-input"
                  value={newEnvName()}
                  placeholder={tr("环境名称 (如 QA)", "Environment name (e.g. QA)")}
                  onChange={(e) => newEnvName.set(e.value)}
                  class="h-7 px-2 text-xs bg-background text-foreground border border-input rounded"
                />
                <View class="flex-row gap-1">
                  <Button
                    testID="env-new-create-btn"
                    onPress={() => void createNewEnvironment()}
                    class="flex-1 h-6 rounded bg-primary items-center justify-center"
                  >
                    <Text class="text-[10px] font-semibold text-primary-foreground">{tr("创建", "Create")}</Text>
                  </Button>
                  <Button
                    onPress={() => {
                      creatingEnv.set(false);
                      newEnvName.set("");
                    }}
                    class="h-6 px-2 rounded bg-secondary border border-border items-center justify-center"
                  >
                    <Text class="text-[10px] text-secondary-foreground">{tr("取消", "Cancel")}</Text>
                  </Button>
                </View>
              </View>
            </If>
          </View>

          <Scroll class="flex-1 p-4">
            <View class="gap-3.5">
              <View class="flex-row items-center justify-between gap-2">
                <Input
                  testID="env-name-input"
                  value={editName()}
                  onChange={(e) => updateCurrentDraft((d) => ({ ...d, name: e.value }))}
                  class="w-56 h-8 px-2.5 text-xs font-semibold bg-background text-foreground border border-input rounded"
                />
                <View class="flex-row gap-2 shrink-0">
                  <If when={isEnvDirty(effectiveEnvId())}>
                    <Button
                      testID="env-discard-btn"
                      onPress={() => clearEnvDraft(effectiveEnvId())}
                      class="h-8 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                    >
                      <Text class="text-xs text-muted-foreground">{tr("放弃修改", "Discard")}</Text>
                    </Button>
                  </If>
                  <Button
                    testID="env-activate-btn"
                    onPress={() => void activateSelectedEnv()}
                    class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                  >
                    <Text class="text-xs text-secondary-foreground">{tr("设为激活环境", "Set Active")}</Text>
                  </Button>
                  <Button
                    testID="env-save-btn"
                    onPress={() => void saveSelectedEnv()}
                    class="h-8 px-3 rounded bg-primary items-center justify-center"
                  >
                    <Text class="text-xs font-semibold text-primary-foreground">
                      {tr("保存环境 YAML", "Save Env YAML")}{isEnvDirty(effectiveEnvId()) ? " ●" : ""}
                    </Text>
                  </Button>
                </View>
              </View>

              {/* Network Policy */}
              <View class="p-2.5 rounded-md bg-muted/40 border border-border gap-2">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs font-semibold text-foreground">
                    {tr("网络代理与 TLS 策略", "Network Proxy & TLS Policy")}
                  </Text>
                  <If when={proxyMode() === "global"}>
                    <Button
                      testID="env-open-global-proxy-btn"
                      onPress={() => {
                        confirmClose.set(false);
                        envDrafts.set({});
                        envModalOpen.set(false);
                        openGlobalSettings("proxy");
                      }}
                      class="px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
                    >
                      <Text class="text-[11px] font-medium text-primary">
                        {tr("配置全局代理…", "Configure Global Proxy…")}
                      </Text>
                    </Button>
                  </If>
                </View>
                <View class="flex-row items-center gap-3">
                  <Text class="text-xs text-muted-foreground shrink-0">{tr("代理:", "Proxy:")}</Text>
                  <View class="flex-1 min-w-0">
                    <AppSelect
                      testID="env-proxy-select"
                      value={proxyMode()}
                      options={proxyOptions()}
                      subtitleBelow={true}
                      popupClass="w-72"
                      onChange={(val) => {
                        const next = (val || "direct") as EnvProxyMode;
                        if (next === "global" || next === "direct" || next === "system") {
                          updateCurrentDraft((d) => ({ ...d, proxy: next }));
                        } else if (next === "http") {
                          updateCurrentDraft((d) => ({ ...d, proxy: lastHttpProxy() }));
                        } else if (next === "socks5") {
                          updateCurrentDraft((d) => ({ ...d, proxy: lastSocksProxy() }));
                        }
                      }}
                      trigger={
                        <View class="h-8 px-2.5 rounded border border-input bg-background hover:border-primary/50 flex-row items-center justify-between gap-2">
                          <View class="flex-row items-center gap-2 min-w-0 flex-1">
                            <View
                              style={{
                                width: 7,
                                height: 7,
                                borderRadius: 4,
                                backgroundColor: currentProxyOption().dotColor || "#22c55e",
                              }}
                              class="shrink-0"
                            />
                            <Text class="text-xs font-medium text-foreground line-clamp-1 min-w-0 shrink">
                              {currentProxyOption().title}
                            </Text>
                          </View>
                          <TitleIcon name="chevron" size={13} />
                        </View>
                      }
                    />
                  </View>
                  <Checkbox
                    testID="env-insecure-tls-checkbox"
                    checked={editInsecureTls()}
                    onChange={(e) => updateCurrentDraft((d) => ({ ...d, insecureTls: e.checked }))}
                    class="flex-row items-center gap-1.5 shrink-0"
                    indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary items-center justify-center"
                    indicator={
                      <If when={editInsecureTls()}>
                        <Text class="text-[10px] text-primary-foreground">✓</Text>
                      </If>
                    }
                  >
                    <Text class="text-xs text-foreground">
                      {tr("跳过自签名证书校验", "Skip SSL Cert Verification")}
                    </Text>
                  </Checkbox>
                </View>

                <If when={proxyMode() === "http" || proxyMode() === "socks5"}>
                  <View class="flex-row items-center gap-3 pt-0.5">
                    <Text class="text-xs text-muted-foreground shrink-0">{tr("地址:", "URL:")}</Text>
                    <Input
                      testID="env-proxy-url-input"
                      value={editProxy()}
                      placeholder={
                        proxyMode() === "socks5"
                          ? "socks5://127.0.0.1:1080"
                          : "http://127.0.0.1:7890"
                      }
                      onChange={(e) => {
                        updateCurrentDraft((d) => ({ ...d, proxy: e.value }));
                        if (proxyMode() === "socks5") lastSocksProxy.set(e.value);
                        else lastHttpProxy.set(e.value);
                      }}
                      class="flex-1 h-7 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                    />
                  </View>
                </If>
              </View>

              {/* Multi-Service Base URLs */}
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between">
                  <Text class="text-xs font-semibold text-foreground">
                    {tr(
                      "多前置服务地址 (Services — HTTP / AI SSE / WS / gRPC 一键联动)",
                      "Multi-Service Base URLs (Services — HTTP / AI SSE / WS / gRPC)",
                    )}
                  </Text>
                  <Button
                    testID="env-add-service-btn"
                    onPress={() =>
                      updateCurrentDraft((d) => ({
                        ...d,
                        services: [
                          ...d.services,
                          [`service_${d.services.length + 1}`, "http://127.0.0.1:8080"],
                        ],
                      }))
                    }
                    class="px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
                  >
                    <Text class="text-[10px] text-secondary-foreground">{tr("+ 添加服务", "+ Add Service")}</Text>
                  </Button>
                </View>
                <Text class="text-[11px] text-muted-foreground">
                  {tr(
                    "各环境使用相同服务名（如 default）配置不同地址，切换环境后接口会自动切换至对应地址。",
                    "Use matching service names (e.g. default) across environments so endpoints switch base URLs automatically.",
                  )}
                </Text>
                <Each of={editServices()} key="index">
                  {(pair, idx) => (
                    <View class="flex-row items-center gap-2">
                      <Input
                        testID={`env-service-key-${idx()}`}
                        value={pair()[0]}
                        placeholder="service_key"
                        onChange={(e) =>
                          updateCurrentDraft((d) => ({
                            ...d,
                            services: d.services.map((row, i) =>
                              i === idx() ? [e.value, row[1]] : row,
                            ),
                          }))
                        }
                        class="w-36 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                      />
                      <Input
                        testID={`env-service-val-${idx()}`}
                        value={pair()[1]}
                        placeholder="https://api.example.com"
                        onChange={(e) =>
                          updateCurrentDraft((d) => ({
                            ...d,
                            services: d.services.map((row, i) =>
                              i === idx() ? [row[0], e.value] : row,
                            ),
                          }))
                        }
                        class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                      />
                      <Button
                        onPress={() =>
                          updateCurrentDraft((d) => ({
                            ...d,
                            services: d.services.filter((_, i) => i !== idx()),
                          }))
                        }
                        class="size-7 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                      >
                        <Text class="text-xs text-muted-foreground">×</Text>
                      </Button>
                    </View>
                  )}
                </Each>
              </View>

              {/* Shared Variables */}
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between">
                  <Text class="text-xs font-semibold text-foreground">
                    {tr("团队共享变量 (Git 跟踪)", "Shared Team Variables (Git-Tracked)")}
                  </Text>
                  <Button
                    onPress={() =>
                      updateCurrentDraft((d) => ({
                        ...d,
                        variables: [...d.variables, ["new_var", ""]],
                      }))
                    }
                    class="px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
                  >
                    <Text class="text-[10px] text-secondary-foreground">{tr("+ 添加变量", "+ Add Variable")}</Text>
                  </Button>
                </View>
                <Each of={editVars()} key="index">
                  {(pair, idx) => (
                    <View class="flex-row items-center gap-2">
                      <Input
                        value={pair()[0]}
                        placeholder="var_name"
                        onChange={(e) =>
                          updateCurrentDraft((d) => ({
                            ...d,
                            variables: d.variables.map((row, i) =>
                              i === idx() ? [e.value, row[1]] : row,
                            ),
                          }))
                        }
                        class="w-40 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                      />
                      <Input
                        value={pair()[1]}
                        placeholder="value"
                        onChange={(e) =>
                          updateCurrentDraft((d) => ({
                            ...d,
                            variables: d.variables.map((row, i) =>
                              i === idx() ? [row[0], e.value] : row,
                            ),
                          }))
                        }
                        class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                      />
                      <Button
                        onPress={() =>
                          updateCurrentDraft((d) => ({
                            ...d,
                            variables: d.variables.filter((_, i) => i !== idx()),
                          }))
                        }
                        class="size-7 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                      >
                        <Text class="text-xs text-muted-foreground">×</Text>
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Tab 2: Private Local Secrets (.env.local) */}
      <If when={modalTab() === "secrets"}>
        <View class="flex-1 p-4 gap-3 min-h-0 overflow-hidden">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-xs text-muted-foreground flex-1 min-w-0">
              {tr(
                "存放个人 API Key / 数据库密码等机密，落盘于 environments/.env.local 并自动写入 .gitignore。",
                "Store personal API keys and passwords in environments/.env.local (auto-added to .gitignore).",
              )}
            </Text>
            <View class="flex-row gap-2 shrink-0">
              <Button
                testID="secrets-reveal-all-btn"
                onPress={() => revealAllSecrets.update((v) => !v)}
                class={
                  revealAllSecrets()
                    ? "h-7 px-2.5 rounded bg-primary/15 border border-primary/40 items-center justify-center"
                    : "h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                }
              >
                <Text
                  class={
                    revealAllSecrets()
                      ? "text-xs font-medium text-primary"
                      : "text-xs text-secondary-foreground"
                  }
                >
                  {revealAllSecrets() ? tr("隐藏全部原值", "Hide All Values") : tr("显示全部原值", "Reveal All Values")}
                </Text>
              </Button>
              <Button
                onPress={() => editSecrets.update((prev) => [...prev, ["NEW_SECRET", ""]])}
                class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
              >
                <Text class="text-xs text-secondary-foreground">{tr("+ 密钥", "+ Secret")}</Text>
              </Button>
              <Button
                onPress={() => void saveSecrets()}
                class="h-7 px-3 rounded bg-primary items-center justify-center"
              >
                <Text class="text-xs font-semibold text-primary-foreground">
                  {tr("保存 .env.local", "Save .env.local")}
                </Text>
              </Button>
            </View>
          </View>
          <Scroll class="flex-1">
            <If
              when={editSecrets().length > 0}
              else={
                <View class="py-10 items-center justify-center">
                  <Text class="text-xs text-muted-foreground">
                    {tr(
                      "尚无本地私有密钥，点击右上角「+ 密钥」添加（绝不会提交至 Git）",
                      'No local secrets yet — click "+ Secret" above to add one (never committed to Git)',
                    )}
                  </Text>
                </View>
              }
            >
              <View class="gap-1.5">
                <Each of={editSecrets()} key="index">
                  {(pair, idx) => {
                    const isRevealed = () =>
                      revealAllSecrets() || Boolean(revealedRows()[idx()]);
                    return (
                      <View class="flex-row items-center gap-2">
                        <Input
                          value={pair()[0]}
                          placeholder="SECRET_KEY"
                          onChange={(e) =>
                            editSecrets.update((prev) =>
                              prev.map((row, i) => (i === idx() ? [e.value, row[1]] : row)),
                            )
                          }
                          class="w-48 h-8 px-2 text-xs font-mono bg-background text-foreground border border-input rounded shrink-0"
                        />
                        <If
                          when={isRevealed()}
                          else={
                            <Input
                              testID={`secret-value-input-${idx()}`}
                              value={pair()[1]}
                              masked={true}
                              placeholder="secret value"
                              onChange={(e) =>
                                editSecrets.update((prev) =>
                                  prev.map((row, i) => (i === idx() ? [row[0], e.value] : row)),
                                )
                              }
                              class="flex-1 h-8 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                            />
                          }
                        >
                          <Input
                            testID={`secret-value-input-${idx()}`}
                            value={pair()[1]}
                            masked={false}
                            placeholder="secret value"
                            onChange={(e) =>
                              editSecrets.update((prev) =>
                                prev.map((row, i) => (i === idx() ? [row[0], e.value] : row)),
                              )
                            }
                            class="flex-1 h-8 px-2 text-xs font-mono bg-background text-foreground border border-primary/50 rounded"
                          />
                        </If>
                        <Button
                          testID={`secret-reveal-btn-${idx()}`}
                          onPress={() => {
                            const i = idx();
                            if (revealAllSecrets()) {
                              // Switch to per-row mode hiding only this row
                              const nextMap: Record<number, boolean> = {};
                              editSecrets().forEach((_, rowIdx) => {
                                if (rowIdx !== i) nextMap[rowIdx] = true;
                              });
                              revealAllSecrets.set(false);
                              revealedRows.set(nextMap);
                            } else {
                              revealedRows.update((prev) => ({ ...prev, [i]: !prev[i] }));
                            }
                          }}
                          class={
                            isRevealed()
                              ? "h-8 px-2.5 rounded bg-primary/15 border border-primary/40 items-center justify-center shrink-0"
                              : "h-8 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
                          }
                        >
                          <Text
                            class={
                              isRevealed()
                                ? "text-[11px] font-medium text-primary"
                                : "text-[11px] text-secondary-foreground"
                            }
                          >
                            {isRevealed() ? tr("隐藏", "Hide") : tr("显示", "Show")}
                          </Text>
                        </Button>
                        <Button
                          onPress={() =>
                            editSecrets.update((prev) => prev.filter((_, i) => i !== idx()))
                          }
                          class="size-7 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                        >
                          <Text class="text-xs text-muted-foreground">×</Text>
                        </Button>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </Scroll>
        </View>
      </If>

      {/* Tab 3: Runtime Ephemeral Variables (SQLite) */}
      <If when={modalTab() === "runtime"}>
        <View class="flex-1 p-4 gap-3 min-h-0 overflow-hidden">
          <View class="flex-row items-center gap-2">
            <Input
              value={newRtKey()}
              placeholder={tr("变量名 (e.g. access_token)", "Variable name (e.g. access_token)")}
              onChange={(e) => newRtKey.set(e.value)}
              class="w-44 h-8 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
            />
            <Input
              value={newRtVal()}
              placeholder={tr("临时覆盖值（存 SQLite，不弄脏 Git）", "Ephemeral override (stored in SQLite, keeps Git clean)")}
              onChange={(e) => newRtVal.set(e.value)}
              class="flex-1 h-8 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
            />
            <Button
              onPress={() => {
                if (newRtKey().trim()) {
                  void setRuntimeVariable(newRtKey().trim(), newRtVal());
                  newRtKey.set("");
                  newRtVal.set("");
                }
              }}
              class="h-8 px-3 rounded bg-primary items-center justify-center shrink-0"
            >
              <Text class="text-xs font-semibold text-primary-foreground">{tr("写入 Runtime", "Save Runtime")}</Text>
            </Button>
          </View>

          <Scroll class="flex-1">
            <If
              when={Object.keys(project()?.runtimeVars ?? {}).length > 0}
              else={
                <View class="py-10 items-center justify-center">
                  <Text class="text-xs text-muted-foreground">
                    {tr(
                      "尚无运行态临时变量（请求后置提取器或脚本写入的变量会自动出现在此处）",
                      "No runtime variables yet (values extracted by response extractors or scripts appear here)",
                    )}
                  </Text>
                </View>
              }
            >
              <View class="gap-1.5">
                <Each of={Object.entries(project()?.runtimeVars ?? {})} key={(e) => e[0]}>
                  {(entry) => (
                    <View class="p-2 rounded bg-background border border-border flex-row items-center justify-between gap-2">
                      <Text class="w-44 text-xs font-mono font-semibold text-primary shrink-0">
                        {entry()[0]}
                      </Text>
                      <Text class="flex-1 min-w-0 text-xs font-mono text-foreground line-clamp-1">
                        {entry()[1]}
                      </Text>
                      <Button
                        onPress={() => void deleteRuntimeVariable(entry()[0])}
                        class="px-2 py-0.5 rounded bg-destructive/15 border border-destructive/40 shrink-0"
                      >
                        <Text class="text-[10px] text-destructive">{tr("删除", "Delete")}</Text>
                      </Button>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </Scroll>
        </View>
      </If>
      </View>
    </Dialog>
  );
}
