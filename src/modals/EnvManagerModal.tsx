//! Environment, Multi-Service Base URLs, Network Policy (Proxy/TLS),
//! Private `.env.local` Secrets, and SQLite Runtime Variables Manager Modal.

import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Button, Checkbox, Dialog, Input, Tab, Tabs } from "nsh/base";
import type { EnvironmentDoc } from "wiredeck-native";
import {
  activeEnvId,
  deleteRuntimeVariable,
  envModalOpen,
  project,
  saveEnvironmentDoc,
  saveLocalSecretsMap,
  setRuntimeVariable,
  switchEnvironment,
} from "../state/store";

export function EnvManagerModal() {
  const modalTab = signal<"services" | "secrets" | "runtime">("services");
  const selectedEnvId = signal<string>("staging");

  // Editable buffers for currently selected environment
  const editName = signal("");
  const editProxy = signal("direct");
  const editInsecureTls = signal(true);
  const editServices = signal<[string, string][]>([]);
  const editVars = signal<[string, string][]>([]);

  // Editable buffer for `.env.local` private secrets
  const editSecrets = signal<[string, string][]>([]);
  const newRtKey = signal("");
  const newRtVal = signal("");

  const loadEnvIntoBuffers = (envId: string) => {
    const p = project();
    const env =
      (p?.environments ?? []).find((e) => e.id === envId) ?? p?.environments?.[0];
    if (!env) return;
    selectedEnvId.set(env.id ?? "local");
    editName.set(env.name ?? env.id ?? "");
    editProxy.set(env.network?.proxy ?? "direct");
    editInsecureTls.set(env.network?.insecureTls ?? true);
    editServices.set(Object.entries(env.services ?? {}));
    editVars.set(Object.entries(env.variables ?? {}));
    editSecrets.set(Object.entries(p?.localSecrets ?? {}));
  };

  effect(() => {
    if (envModalOpen()) {
      loadEnvIntoBuffers(activeEnvId());
    }
  });

  const currentEnvColor = computed(() => {
    const env = (project()?.environments ?? []).find((e) => e.id === selectedEnvId());
    return env?.color || "#3b82f6";
  });

  const saveSelectedEnv = async () => {
    const services: Record<string, string> = {};
    for (const [k, v] of editServices()) {
      if (k.trim()) services[k.trim()] = v;
    }
    const variables: Record<string, string> = {};
    for (const [k, v] of editVars()) {
      if (k.trim()) variables[k.trim()] = v;
    }
    const doc: EnvironmentDoc = {
      id: selectedEnvId(),
      name: editName().trim() || selectedEnvId(),
      color: currentEnvColor(),
      network: {
        proxy: editProxy().trim() || "direct",
        insecureTls: editInsecureTls(),
        timeoutMs: 30000,
      },
      services,
      variables,
    };
    await saveEnvironmentDoc(doc);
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
      testID="env-manager-dialog"
      open={envModalOpen()}
      onOpenChange={(e) => {
        if (!e.open) envModalOpen.set(false);
      }}
      backdropClass="bg-black/55 items-center justify-center p-6"
      class="w-[820px] max-w-[94%] h-[600px] max-h-[88%] bg-card border border-border rounded-lg shadow-2xl flex-col overflow-hidden"
    >
      {/* Header */}
      <View class="px-4 py-3 border-b border-border bg-sidebar flex-row items-center justify-between">
        <View class="gap-0.5">
          <Text class="text-sm font-bold text-foreground">
            环境、多前置服务与四层变量管理
          </Text>
          <Text class="text-[11px] text-muted-foreground">
            优先级：Runtime (SQLite) &gt; .env.local 密钥 (Git 忽略) &gt; 当前环境 YAML &gt; 全局变量
          </Text>
        </View>
        <Button
          onPress={() => envModalOpen.set(false)}
          class="px-2.5 py-1 rounded bg-secondary border border-border"
        >
          <Text class="text-xs text-secondary-foreground">关闭</Text>
        </Button>
      </View>

      {/* Top Tabs */}
      <View class="px-4 py-2 border-b border-border flex-row items-center justify-between">
        <Tabs orientation="horizontal" class="flex-row gap-1.5">
          <Tab
            selected={modalTab() === "services"}
            onPress={() => modalTab.set("services")}
            class="px-3 py-1 rounded selected:bg-primary/15"
          >
            <Text class="text-xs font-medium text-foreground">环境与多服务 (YAML)</Text>
          </Tab>
          <Tab
            selected={modalTab() === "secrets"}
            onPress={() => modalTab.set("secrets")}
            class="px-3 py-1 rounded selected:bg-primary/15"
          >
            <Text class="text-xs font-medium text-foreground">🔒 本地私有密钥 (.env.local)</Text>
          </Tab>
          <Tab
            selected={modalTab() === "runtime"}
            onPress={() => modalTab.set("runtime")}
            class="px-3 py-1 rounded selected:bg-primary/15"
          >
            <Text class="text-xs font-medium text-foreground">⚡ Runtime 运行态变量 (SQLite)</Text>
          </Tab>
        </Tabs>
      </View>

      {/* Tab 1: Multi-Service Environments */}
      <If when={modalTab() === "services"}>
        <View class="flex-1 flex-row overflow-hidden">
          <View class="w-48 bg-sidebar border-r border-border p-2 gap-1.5">
            <Each of={project()?.environments ?? []} key={(e) => e.id ?? ""}>
              {(env) => (
                <Button
                  testID={`env-item-${env().id}`}
                  onPress={() => loadEnvIntoBuffers(env().id ?? "")}
                  class={
                    selectedEnvId() === env().id
                      ? "p-2 rounded bg-primary/15 border border-primary/50 flex-row items-center gap-2"
                      : "p-2 rounded bg-card border border-border hover:bg-accent flex-row items-center gap-2"
                  }
                >
                  <View
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 4,
                      backgroundColor: env().color || "#3b82f6",
                    }}
                  />
                  <Text class="text-xs font-medium text-foreground flex-1 line-clamp-1">
                    {env().name}
                  </Text>
                </Button>
              )}
            </Each>
          </View>

          <Scroll class="flex-1 p-3.5">
            <View class="gap-3">
              <View class="flex-row items-center justify-between">
                <Input
                  value={editName()}
                  onChange={(e) => editName.set(e.value)}
                  class="w-60 h-8 px-2.5 text-xs font-semibold bg-background text-foreground border border-border rounded"
                />
                <View class="flex-row gap-2">
                  <Button
                    onPress={() => void switchEnvironment(selectedEnvId())}
                    class="h-8 px-3 rounded bg-secondary border border-border items-center justify-center"
                  >
                    <Text class="text-xs text-secondary-foreground">设为激活环境</Text>
                  </Button>
                  <Button
                    onPress={() => void saveSelectedEnv()}
                    class="h-8 px-3 rounded bg-primary items-center justify-center"
                  >
                    <Text class="text-xs font-semibold text-primary-foreground">保存环境 YAML</Text>
                  </Button>
                </View>
              </View>

              {/* Network Policy */}
              <View class="p-2.5 rounded bg-muted/40 border border-border gap-2">
                <Text class="text-xs font-semibold text-foreground">网络代理与 TLS 策略</Text>
                <View class="flex-row items-center gap-3">
                  <Text class="text-xs text-muted-foreground">代理:</Text>
                  <Input
                    value={editProxy()}
                    placeholder="direct | system | http://127.0.0.1:7890 | socks5://127.0.0.1:1080"
                    onChange={(e) => editProxy.set(e.value)}
                    class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
                  />
                  <Checkbox
                    checked={editInsecureTls()}
                    onChange={(e) => editInsecureTls.set(e.checked)}
                    class="flex-row items-center gap-1.5"
                    indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary items-center justify-center"
                    indicator={
                      <If when={editInsecureTls()}>
                        <Text class="text-[10px] text-primary-foreground">✓</Text>
                      </If>
                    }
                  >
                    <Text class="text-xs text-foreground">跳过自签名证书校验</Text>
                  </Checkbox>
                </View>
              </View>

              {/* Multi-Service Base URLs */}
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between">
                  <Text class="text-xs font-semibold text-foreground">
                    多前置服务地址 (Services — HTTP / AI SSE / WS / gRPC 一键联动)
                  </Text>
                  <Button
                    onPress={() => editServices.update((prev) => [...prev, ["new_service", "http://127.0.0.1:8080"]])}
                    class="px-2 py-0.5 rounded bg-secondary border border-border"
                  >
                    <Text class="text-[10px] text-secondary-foreground">+ 添加服务</Text>
                  </Button>
                </View>
                <Each of={editServices()} key="index">
                  {(pair, idx) => (
                    <View class="flex-row items-center gap-2">
                      <Input
                        value={pair()[0]}
                        onChange={(e) =>
                          editServices.update((prev) =>
                            prev.map((row, i) => (i === idx() ? [e.value, row[1]] : row)),
                          )
                        }
                        class="w-36 h-7 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
                      />
                      <Input
                        value={pair()[1]}
                        onChange={(e) =>
                          editServices.update((prev) =>
                            prev.map((row, i) => (i === idx() ? [row[0], e.value] : row)),
                          )
                        }
                        class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
                      />
                    </View>
                  )}
                </Each>
              </View>

              {/* Shared Variables */}
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between">
                  <Text class="text-xs font-semibold text-foreground">团队共享变量 (Git 跟踪)</Text>
                  <Button
                    onPress={() => editVars.update((prev) => [...prev, ["new_var", ""]])}
                    class="px-2 py-0.5 rounded bg-secondary border border-border"
                  >
                    <Text class="text-[10px] text-secondary-foreground">+ 添加变量</Text>
                  </Button>
                </View>
                <Each of={editVars()} key="index">
                  {(pair, idx) => (
                    <View class="flex-row items-center gap-2">
                      <Input
                        value={pair()[0]}
                        onChange={(e) =>
                          editVars.update((prev) =>
                            prev.map((row, i) => (i === idx() ? [e.value, row[1]] : row)),
                          )
                        }
                        class="w-40 h-7 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
                      />
                      <Input
                        value={pair()[1]}
                        onChange={(e) =>
                          editVars.update((prev) =>
                            prev.map((row, i) => (i === idx() ? [row[0], e.value] : row)),
                          )
                        }
                        class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
                      />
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
        <View class="flex-1 p-4 gap-3 overflow-hidden">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs text-muted-foreground">
              存放个人 API Key / 数据库密码等机密，落盘于 `environments/.env.local` 并自动写入 `.gitignore`。
            </Text>
            <View class="flex-row gap-2">
              <Button
                onPress={() => editSecrets.update((prev) => [...prev, ["NEW_SECRET", ""]])}
                class="h-7 px-2.5 rounded bg-secondary border border-border items-center justify-center"
              >
                <Text class="text-xs text-secondary-foreground">+ 密钥</Text>
              </Button>
              <Button
                onPress={() => void saveSecrets()}
                class="h-7 px-3 rounded bg-primary items-center justify-center"
              >
                <Text class="text-xs font-semibold text-primary-foreground">保存 .env.local</Text>
              </Button>
            </View>
          </View>
          <Scroll class="flex-1">
            <View class="gap-1.5">
              <Each of={editSecrets()} key="index">
                {(pair, idx) => (
                  <View class="flex-row items-center gap-2">
                    <Input
                      value={pair()[0]}
                      onChange={(e) =>
                        editSecrets.update((prev) =>
                          prev.map((row, i) => (i === idx() ? [e.value, row[1]] : row)),
                        )
                      }
                      class="w-48 h-8 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
                    />
                    <Input
                      value={pair()[1]}
                      masked={true}
                      onChange={(e) =>
                        editSecrets.update((prev) =>
                          prev.map((row, i) => (i === idx() ? [row[0], e.value] : row)),
                        )
                      }
                      class="flex-1 h-8 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
                    />
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>

      {/* Tab 3: Runtime Ephemeral Variables (SQLite) */}
      <If when={modalTab() === "runtime"}>
        <View class="flex-1 p-4 gap-3 overflow-hidden">
          <View class="flex-row items-center gap-2">
            <Input
              value={newRtKey()}
              placeholder="变量名 (e.g. access_token)"
              onChange={(e) => newRtKey.set(e.value)}
              class="w-44 h-8 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
            />
            <Input
              value={newRtVal()}
              placeholder="临时覆盖值（存 SQLite，不弄脏 Git）"
              onChange={(e) => newRtVal.set(e.value)}
              class="flex-1 h-8 px-2 text-xs font-mono bg-background text-foreground border border-border rounded"
            />
            <Button
              onPress={() => {
                if (newRtKey().trim()) {
                  void setRuntimeVariable(newRtKey().trim(), newRtVal());
                  newRtKey.set("");
                  newRtVal.set("");
                }
              }}
              class="h-8 px-3 rounded bg-primary items-center justify-center"
            >
              <Text class="text-xs font-semibold text-primary-foreground">写入 Runtime</Text>
            </Button>
          </View>

          <Scroll class="flex-1">
            <View class="gap-1.5">
              <Each of={Object.entries(project()?.runtimeVars ?? {})} key={(e) => e[0]}>
                {(entry) => (
                  <View class="p-2 rounded bg-background border border-border flex-row items-center justify-between gap-2">
                    <Text class="w-44 text-xs font-mono font-semibold text-primary">
                      {entry()[0]}
                    </Text>
                    <Text class="flex-1 text-xs font-mono text-foreground line-clamp-1">
                      {entry()[1]}
                    </Text>
                    <Button
                      onPress={() => void deleteRuntimeVariable(entry()[0])}
                      class="px-2 py-0.5 rounded bg-destructive/15 border border-destructive/40"
                    >
                      <Text class="text-[10px] text-destructive">删除</Text>
                    </Button>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </View>
      </If>
    </Dialog>
  );
}
