//! Global Settings Modal (`⌘,`):
//! Settings persisted in SQLite (`app_settings`) and enforced live across UI & Rust:
//! 1. Global Proxy (direct / system / HTTP / SOCKS5 + auth + bypass list)
//! 2. General Request Settings (timeout, redirects, SSL verify, User-Agent, Cache-Control, history)
//! 3. Certificate Management (Custom CA root certs & domain-scoped Client mTLS certs with PEM validation)
//! 4. Appearance & Theme (dark / light / system, UI font scale, default workbench view mode)
//! 5. Language / i18n (`zh-CN` / `en-US` live switch)
//! 6. Keyboard Shortcuts (all 17 customizable actions with format validation & conflict warning)
//! 7. Software updates

import { Buffer } from "buffer";
import { colorScheme, computed, Picker, Scroll, signal, Text, View } from "nsh";
import { Button, Checkbox, Dialog, Input } from "nsh/base";
import { WorkspaceApi } from "wiredeck-native";
import { AppSelect, type AppSelectOption } from "../editors/AppSelect";
import { tr } from "../i18n";
import { TitleIcon, type TitleIconName } from "../shell/TitleIcon";
import { updates } from "../state/updates";
import { UpdatesPane } from "./UpdatesPane";
import {
  DEFAULT_SHORTCUTS,
  formatKeystroke,
  resolveShortcut,
  SHORTCUT_DEFINITIONS,
  type ShortcutActionId,
  validateKeystroke,
} from "../state/shortcuts";
import {
  globalSettings,
  notify,
  resetGlobalSettings,
  settingsModalOpen,
  settingsModalSection,
  type SettingsSection,
  updateGlobalSettings,
} from "../state/store";

const NAV_ITEMS: { id: SettingsSection; icon: TitleIconName; zh: string; en: string }[] = [
  { id: "proxy", icon: "globe", zh: "全局代理", en: "Global Proxy" },
  { id: "general", icon: "sliders", zh: "通用请求设置", en: "General Request" },
  { id: "certificates", icon: "shield", zh: "证书管理", en: "Certificates" },
  { id: "appearance", icon: "monitor", zh: "外观主题", en: "Appearance" },
  { id: "i18n", icon: "language", zh: "语言 (i18n)", en: "Language (i18n)" },
  { id: "shortcuts", icon: "keyboard", zh: "快捷键", en: "Shortcuts" },
  { id: "updates", icon: "import", zh: "软件更新", en: "Software Update" },
];

function SettingCard(props: { title: string; subtitle?: string; children?: any }) {
  return (
    <View class="p-3.5 rounded-xl bg-background border border-border gap-3">
      <View class="gap-0.5">
        <Text class="text-xs font-semibold text-foreground">{props.title}</Text>
        <If when={Boolean(props.subtitle)}>
          <Text class="text-[11px] text-muted-foreground">{props.subtitle}</Text>
        </If>
      </View>
      {props.children}
    </View>
  );
}

function ProxySettingsPane() {
  const showPass = signal(false);
  const proxy = computed(() => globalSettings().proxy ?? {});
  const mode = computed(() => proxy().mode || "direct");

  const proxyModes = computed<AppSelectOption[]>(() => [
    {
      value: "direct",
      title: tr("直连 (不使用代理)", "Direct (No Proxy)"),
      subtitle: "direct",
      dotColor: "#22c55e",
    },
    {
      value: "system",
      title: tr("跟随系统代理", "System Proxy"),
      subtitle: "HTTPS_PROXY / HTTP_PROXY / ALL_PROXY",
      dotColor: "#0ea5e9",
    },
    {
      value: "http",
      title: tr("HTTP / HTTPS 代理", "HTTP / HTTPS Proxy"),
      subtitle: "HTTP CONNECT",
      dotColor: "#f59e0b",
    },
    {
      value: "socks5",
      title: tr("SOCKS5 代理", "SOCKS5 Proxy"),
      subtitle: "socks5://host:port",
      dotColor: "#a855f7",
    },
  ]);

  const activeModeMeta = computed(
    () => proxyModes().find((o) => o.value === mode()) ?? proxyModes()[0],
  );

  return (
    <View class="gap-4">
      <SettingCard
        title={tr("默认全局代理策略", "Default Global Proxy")}
        subtitle={tr(
          "适用于速调请求及选择「跟随全局代理设置」的项目环境（HTTP / WS / AI SSE / MCP / gRPC 均生效）",
          "Applied to Scratchpads and environments set to Follow Global Proxy across all 5 protocols.",
        )}
      >
        <View class="flex-row items-center gap-3">
          <Text class="w-24 text-xs text-muted-foreground shrink-0">
            {tr("代理模式", "Proxy Mode")}
          </Text>
          <View class="flex-1 min-w-0">
            <AppSelect
              testID="settings-proxy-mode-select"
              value={mode()}
              options={proxyModes()}
              subtitleBelow={true}
              popupClass="w-80"
              onChange={(val) => {
                const next = val || "direct";
                updateGlobalSettings((s) => ({
                  ...s,
                  proxy: {
                    ...s.proxy,
                    mode: next,
                    url:
                      next === "socks5" && (!s.proxy?.url || s.proxy.url.startsWith("http://"))
                        ? "socks5://127.0.0.1:1080"
                        : next === "http" && (!s.proxy?.url || s.proxy.url.startsWith("socks5://"))
                          ? "http://127.0.0.1:7890"
                          : s.proxy?.url || "http://127.0.0.1:7890",
                  },
                }));
              }}
              trigger={
                <View class="h-8 px-2.5 rounded-md border border-input bg-card hover:border-primary/50 flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 min-w-0 flex-1">
                    <View
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 4,
                        backgroundColor: activeModeMeta().dotColor || "#22c55e",
                      }}
                      class="shrink-0"
                    />
                    <Text class="text-xs font-medium text-foreground line-clamp-1">
                      {activeModeMeta().title}
                    </Text>
                  </View>
                  <TitleIcon name="chevron" size={13} />
                </View>
              }
            />
          </View>
        </View>

        <If when={mode() === "http" || mode() === "socks5"}>
          <View class="flex-row items-center gap-3">
            <Text class="w-24 text-xs text-muted-foreground shrink-0">
              {tr("代理地址", "Proxy URL")}
            </Text>
            <Input
              testID="settings-proxy-url-input"
              value={proxy().url || ""}
              placeholder={
                mode() === "socks5" ? "socks5://127.0.0.1:1080" : "http://127.0.0.1:7890"
              }
              onChange={(e) =>
                updateGlobalSettings((s) => ({
                  ...s,
                  proxy: { ...s.proxy, url: e.value },
                }))
              }
              class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-input rounded-md"
            />
          </View>

          <View class="gap-2.5 pt-1 border-t border-border/60">
            <Checkbox
              testID="settings-proxy-auth-checkbox"
              checked={Boolean(proxy().authEnabled)}
              onChange={(e) =>
                updateGlobalSettings((s) => ({
                  ...s,
                  proxy: { ...s.proxy, authEnabled: e.checked },
                }))
              }
              class="flex-row items-center gap-2"
              indicatorClass="size-4 rounded border border-input bg-card checked:bg-primary items-center justify-center"
              indicator={
                <If when={Boolean(proxy().authEnabled)}>
                  <Text class="text-[10px] text-primary-foreground">✓</Text>
                </If>
              }
            >
              <Text class="text-xs font-medium text-foreground">
                {tr("启用代理身份认证 (Basic / SOCKS5 用户名密码)", "Enable Proxy Authentication")}
              </Text>
            </Checkbox>

            <If when={Boolean(proxy().authEnabled)}>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="settings-proxy-user-input"
                  value={proxy().username || ""}
                  placeholder={tr("用户名", "Username")}
                  onChange={(e) =>
                    updateGlobalSettings((s) => ({
                      ...s,
                      proxy: { ...s.proxy, username: e.value },
                    }))
                  }
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-input rounded-md"
                />
                <If
                  when={showPass()}
                  else={
                    <Input
                      testID="settings-proxy-pass-input"
                      value={proxy().password || ""}
                      masked={true}
                      placeholder={tr("密码", "Password")}
                      onChange={(e) =>
                        updateGlobalSettings((s) => ({
                          ...s,
                          proxy: { ...s.proxy, password: e.value },
                        }))
                      }
                      class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-input rounded-md"
                    />
                  }
                >
                  <Input
                    testID="settings-proxy-pass-input"
                    value={proxy().password || ""}
                    masked={false}
                    placeholder={tr("密码", "Password")}
                    onChange={(e) =>
                      updateGlobalSettings((s) => ({
                        ...s,
                        proxy: { ...s.proxy, password: e.value },
                      }))
                    }
                    class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-primary/50 rounded-md"
                  />
                </If>
                <Button
                  onPress={() => showPass.update((v) => !v)}
                  class="h-8 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
                >
                  <Text class="text-[11px] text-secondary-foreground">
                    {showPass() ? tr("隐藏", "Hide") : tr("显示", "Show")}
                  </Text>
                </Button>
              </View>
            </If>
          </View>
        </If>
      </SettingCard>

      <SettingCard
        title={tr("代理绕过列表 (Bypass / No Proxy)", "Proxy Bypass List (No Proxy)")}
        subtitle={tr(
          "匹配的主机将跳过全局/系统代理直连，多个条目用英文逗号分隔（支持 *.local 通配符）",
          "Comma-separated hosts or wildcard patterns (*.local) that bypass global/system proxies.",
        )}
      >
        <Input
          testID="settings-proxy-bypass-input"
          value={proxy().bypass ?? ""}
          placeholder="localhost, 127.0.0.1, ::1, *.local"
          onChange={(e) =>
            updateGlobalSettings((s) => ({
              ...s,
              proxy: { ...s.proxy, bypass: e.value },
            }))
          }
          class="h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-input rounded-md"
        />
      </SettingCard>
    </View>
  );
}

function GeneralRequestPane() {
  const req = computed(() => globalSettings().request ?? {});

  return (
    <View class="gap-4">
      <SettingCard title={tr("连接与重定向策略", "Connection & Redirects")}>
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="text-xs font-medium text-foreground">
              {tr("默认请求超时时间 (ms)", "Default Request Timeout (ms)")}
            </Text>
            <Text class="text-[11px] text-muted-foreground">
              {tr("当环境未单独配置超时时间时使用（默认 30000 ms）", "Fallback timeout when environment does not specify one.")}
            </Text>
          </View>
          <Input
            testID="settings-timeout-input"
            value={String(req().timeoutMs ?? 30000)}
            onChange={(e) => {
              const n = Math.max(0, Number.parseInt(e.value.replace(/[^0-9]/g, ""), 10) || 0);
              updateGlobalSettings((s) => ({
                ...s,
                request: { ...s.request, timeoutMs: n },
              }));
            }}
            class="w-28 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-input rounded-md shrink-0"
          />
        </View>

        <View class="h-px bg-border/60" />

        <View class="flex-row items-center justify-between gap-3">
          <Checkbox
            testID="settings-follow-redirects-checkbox"
            checked={req().followRedirects !== false}
            onChange={(e) =>
              updateGlobalSettings((s) => ({
                ...s,
                request: { ...s.request, followRedirects: e.checked },
              }))
            }
            class="flex-row items-center gap-2 flex-1 min-w-0"
            indicatorClass="size-4 rounded border border-input bg-card checked:bg-primary items-center justify-center shrink-0"
            indicator={
              <If when={req().followRedirects !== false}>
                <Text class="text-[10px] text-primary-foreground">✓</Text>
              </If>
            }
          >
            <Text class="text-xs font-medium text-foreground">
              {tr("自动跟随 HTTP 3xx 重定向", "Automatically Follow HTTP Redirects")}
            </Text>
          </Checkbox>

          <If when={req().followRedirects !== false}>
            <View class="flex-row items-center gap-2 shrink-0">
              <Text class="text-xs text-muted-foreground">{tr("最大次数", "Max Hops")}</Text>
              <Input
                testID="settings-max-redirects-input"
                value={String(req().maxRedirects ?? 5)}
                onChange={(e) => {
                  const n = Math.min(
                    20,
                    Math.max(0, Number.parseInt(e.value.replace(/[^0-9]/g, ""), 10) || 0),
                  );
                  updateGlobalSettings((s) => ({
                    ...s,
                    request: { ...s.request, maxRedirects: n },
                  }));
                }}
                class="w-16 h-8 px-2 text-xs font-mono bg-card text-foreground border border-input rounded-md"
              />
            </View>
          </If>
        </View>

        <View class="h-px bg-border/60" />

        <Checkbox
          testID="settings-verify-ssl-checkbox"
          checked={req().verifySsl !== false}
          onChange={(e) =>
            updateGlobalSettings((s) => ({
              ...s,
              request: { ...s.request, verifySsl: e.checked },
            }))
          }
          class="flex-row items-start gap-2"
          indicatorClass="size-4 mt-0.5 rounded border border-input bg-card checked:bg-primary items-center justify-center shrink-0"
          indicator={
            <If when={req().verifySsl !== false}>
              <Text class="text-[10px] text-primary-foreground">✓</Text>
            </If>
          }
        >
          <View class="gap-0.5 flex-1 min-w-0">
            <Text class="text-xs font-medium text-foreground">
              {tr("启用 SSL / TLS 证书校验", "Verify SSL / TLS Certificates")}
            </Text>
            <Text class="text-[11px] text-muted-foreground">
              {tr(
                "关闭后将全局跳过自签名或不受信任证书的校验；开启时遵循各环境的单独设置",
                "Disabling skips TLS verification globally; when enabled, each environment's TLS policy applies.",
              )}
            </Text>
          </View>
        </Checkbox>
      </SettingCard>

      <SettingCard title={tr("默认请求头与历史记录", "Default Headers & History")}>
        <View class="gap-2">
          <Checkbox
            testID="settings-send-ua-checkbox"
            checked={req().sendUserAgent !== false}
            onChange={(e) =>
              updateGlobalSettings((s) => ({
                ...s,
                request: { ...s.request, sendUserAgent: e.checked },
              }))
            }
            class="flex-row items-center gap-2"
            indicatorClass="size-4 rounded border border-input bg-card checked:bg-primary items-center justify-center shrink-0"
            indicator={
              <If when={req().sendUserAgent !== false}>
                <Text class="text-[10px] text-primary-foreground">✓</Text>
              </If>
            }
          >
            <Text class="text-xs font-medium text-foreground">
              {tr("自动发送默认 User-Agent 请求头", "Send Default User-Agent Header")}
            </Text>
          </Checkbox>

          <If when={req().sendUserAgent !== false}>
            <Input
              testID="settings-ua-input"
              value={req().defaultUserAgent ?? "Wiredeck/0.1.0"}
              placeholder="Wiredeck/0.1.0"
              onChange={(e) =>
                updateGlobalSettings((s) => ({
                  ...s,
                  request: { ...s.request, defaultUserAgent: e.value },
                }))
              }
              class="h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-input rounded-md"
            />
          </If>
        </View>

        <View class="h-px bg-border/60" />

        <Checkbox
          testID="settings-nocache-checkbox"
          checked={Boolean(req().sendNoCache)}
          onChange={(e) =>
            updateGlobalSettings((s) => ({
              ...s,
              request: { ...s.request, sendNoCache: e.checked },
            }))
          }
          class="flex-row items-center gap-2"
          indicatorClass="size-4 rounded border border-input bg-card checked:bg-primary items-center justify-center shrink-0"
          indicator={
            <If when={Boolean(req().sendNoCache)}>
              <Text class="text-[10px] text-primary-foreground">✓</Text>
            </If>
          }
        >
          <Text class="text-xs font-medium text-foreground">
            {tr("自动附加 Cache-Control: no-cache", "Send Cache-Control: no-cache Header")}
          </Text>
        </Checkbox>

        <View class="h-px bg-border/60" />

        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-xs font-medium text-foreground">
            {tr("单项目执行历史展示条数上限", "Execution History Limit per Project")}
          </Text>
          <Input
            testID="settings-history-limit-input"
            value={String(req().historyLimit ?? 80)}
            onChange={(e) => {
              const n = Math.min(
                500,
                Math.max(10, Number.parseInt(e.value.replace(/[^0-9]/g, ""), 10) || 80),
              );
              updateGlobalSettings((s) => ({
                ...s,
                request: { ...s.request, historyLimit: n },
              }));
            }}
            class="w-24 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-input rounded-md shrink-0"
          />
        </View>
      </SettingCard>
    </View>
  );
}

function CertificatesPane() {
  const addingCa = signal(false);
  const caName = signal("");
  const caFileName = signal("");
  const caPem = signal("");

  const addingClient = signal(false);
  const clientHost = signal("");
  const clientPort = signal("");
  const clientCertFile = signal("");
  const clientCertPem = signal("");
  const clientKeyFile = signal("");
  const clientKeyPem = signal("");

  const certError = signal("");

  const caCerts = computed(() => globalSettings().certificates?.caCerts ?? []);
  const clientCerts = computed(() => globalSettings().certificates?.clientCerts ?? []);

  const pickPemFile = async (onPicked: (name: string, text: string) => void) => {
    try {
      const [picked] = await Picker.pickFiles({ multiple: false });
      if (!picked?.file) return;
      const text = Buffer.from(await picked.file.arrayBuffer()).toString("utf8");
      onPicked(picked.name, text);
      certError.set("");
    } catch (err) {
      certError.set(String(err));
    }
  };

  const submitCa = () => {
    const pem = caPem().trim();
    if (!pem) {
      certError.set(tr("请先选择或粘贴 X.509 PEM 证书内容", "Please select or paste PEM content."));
      return;
    }
    try {
      const count = WorkspaceApi.validateCertificatePem(pem, null);
      const entry = {
        id: `ca_${Date.now()}`,
        name: caName().trim() || caFileName() || `Custom CA (${count})`,
        fileName: caFileName(),
        pemContent: pem,
        enabled: true,
      };
      updateGlobalSettings((s) => ({
        ...s,
        certificates: {
          caCerts: [...(s.certificates?.caCerts ?? []), entry],
          clientCerts: s.certificates?.clientCerts ?? [],
        },
      }));
      caName.set("");
      caFileName.set("");
      caPem.set("");
      certError.set("");
      addingCa.set(false);
      notify(tr(`已添加 CA 证书（解析 ${count} 个证书）`, `Added CA cert (${count} parsed)`), "success");
    } catch (err) {
      certError.set(String(err));
    }
  };

  const submitClientCert = () => {
    const host = clientHost().trim();
    const cert = clientCertPem().trim();
    const key = clientKeyPem().trim();
    if (!host) {
      certError.set(tr("请输入目标域名（如 api.internal.local 或 *.corp.dev）", "Host pattern is required."));
      return;
    }
    if (!cert || !key) {
      certError.set(tr("客户端证书 PEM 与私钥 PEM 均不能为空", "Both client cert PEM and private key PEM are required."));
      return;
    }
    try {
      WorkspaceApi.validateCertificatePem(cert, key);
      const parsedPort = Number.parseInt(clientPort().trim(), 10);
      const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 0;
      const entry = {
        id: `mtls_${Date.now()}`,
        hostPattern: host,
        port,
        certFileName: clientCertFile(),
        certPem: cert,
        keyFileName: clientKeyFile(),
        keyPem: key,
        enabled: true,
      };
      updateGlobalSettings((s) => ({
        ...s,
        certificates: {
          caCerts: s.certificates?.caCerts ?? [],
          clientCerts: [...(s.certificates?.clientCerts ?? []), entry],
        },
      }));
      clientHost.set("");
      clientPort.set("");
      clientCertFile.set("");
      clientCertPem.set("");
      clientKeyFile.set("");
      clientKeyPem.set("");
      certError.set("");
      addingClient.set(false);
      notify(tr(`已添加 mTLS 客户端证书 -> ${host}`, `Added mTLS client cert for ${host}`), "success");
    } catch (err) {
      certError.set(String(err));
    }
  };

  return (
    <View class="gap-4">
      <If when={Boolean(certError())}>
        <View
          testID="settings-cert-error"
          class="px-3 py-2 rounded-lg bg-destructive/15 border border-destructive/40"
        >
          <Text class="text-xs text-destructive">{certError()}</Text>
        </View>
      </If>

      {/* Custom CA Root Certificates */}
      <SettingCard
        title={tr("自定义 CA 根证书 (PEM / CRT)", "Custom CA Root Certificates (PEM / CRT)")}
        subtitle={tr(
          "用于信任企业内网自签名 CA 或抓包代理根证书，自动注入 rustls 根信任链",
          "Trusted custom CA roots automatically merged into the native rustls certificate store.",
        )}
      >
        <View class="flex-row justify-end">
          <Button
            testID="settings-add-ca-btn"
            onPress={() => {
              certError.set("");
              addingCa.update((v) => !v);
            }}
            class="h-7 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border flex-row items-center gap-1"
          >
            <TitleIcon name="plus" size={13} />
            <Text class="text-xs font-medium text-secondary-foreground">
              {tr("添加 CA 证书", "Add CA Cert")}
            </Text>
          </Button>
        </View>

        <If when={addingCa()}>
          <View class="p-3 rounded-lg bg-card border border-primary/40 gap-2">
            <View class="flex-row items-center gap-2">
              <Input
                testID="settings-ca-name-input"
                value={caName()}
                placeholder={tr("证书备注名称（如 Corporate Root CA）", "Certificate label (e.g. Corporate Root CA)")}
                onChange={(e) => caName.set(e.value)}
                class="flex-1 h-8 px-2.5 text-xs bg-background text-foreground border border-input rounded-md"
              />
              <Button
                testID="settings-ca-pick-file-btn"
                onPress={() =>
                  void pickPemFile((name, text) => {
                    caFileName.set(name);
                    if (!caName().trim()) caName.set(name);
                    caPem.set(text);
                  })
                }
                class="h-8 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
              >
                <Text class="text-xs text-secondary-foreground">
                  {caFileName() || tr("选择 PEM 文件", "Pick PEM File")}
                </Text>
              </Button>
            </View>
            <Input
              testID="settings-ca-pem-input"
              multiline={true}
              value={caPem()}
              placeholder="-----BEGIN CERTIFICATE-----&#10;...&#10;-----END CERTIFICATE-----"
              onChange={(e) => caPem.set(e.value)}
              class="h-24 p-2 text-[11px] font-mono bg-background text-foreground border border-input rounded-md"
            />
            <View class="flex-row justify-end gap-2">
              <Button
                onPress={() => {
                  addingCa.set(false);
                  certError.set("");
                }}
                class="h-7 px-3 rounded-md bg-secondary border border-border items-center justify-center"
              >
                <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
              </Button>
              <Button
                testID="settings-ca-submit-btn"
                onPress={submitCa}
                class="h-7 px-3 rounded-md bg-primary items-center justify-center"
              >
                <Text class="text-xs font-semibold text-primary-foreground">
                  {tr("校验并添加", "Validate & Add")}
                </Text>
              </Button>
            </View>
          </View>
        </If>

        <If
          when={caCerts().length > 0}
          else={
            <Text class="text-xs text-muted-foreground py-2">
              {tr("尚未导入自定义 CA 根证书（当前仅使用内置 WebPKI 根证书）", "No custom CA certificates added.")}
            </Text>
          }
        >
          <View class="gap-1.5">
            <Each of={caCerts()} key={(c) => c.id ?? ""}>
              {(cert, idx) => (
                <View class="px-2.5 py-2 rounded-lg bg-card border border-border flex-row items-center justify-between gap-2">
                  <Checkbox
                    checked={cert().enabled !== false}
                    onChange={(e) =>
                      updateGlobalSettings((s) => ({
                        ...s,
                        certificates: {
                          ...s.certificates,
                          caCerts: (s.certificates?.caCerts ?? []).map((item) =>
                            item.id === cert().id ? { ...item, enabled: e.checked } : item,
                          ),
                        },
                      }))
                    }
                    class="flex-row items-center gap-2 flex-1 min-w-0"
                    indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary items-center justify-center shrink-0"
                    indicator={
                      <If when={cert().enabled !== false}>
                        <Text class="text-[10px] text-primary-foreground">✓</Text>
                      </If>
                    }
                  >
                    <View class="min-w-0 flex-1">
                      <Text class="text-xs font-medium text-foreground line-clamp-1">
                        {cert().name}
                      </Text>
                      <If when={Boolean(cert().fileName)}>
                        <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
                          {cert().fileName}
                        </Text>
                      </If>
                    </View>
                  </Checkbox>
                  <Button
                    testID={`settings-ca-delete-${idx()}`}
                    onPress={() =>
                      updateGlobalSettings((s) => ({
                        ...s,
                        certificates: {
                          ...s.certificates,
                          caCerts: (s.certificates?.caCerts ?? []).filter(
                            (item) => item.id !== cert().id,
                          ),
                        },
                      }))
                    }
                    class="w-6 h-6 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                  >
                    <TitleIcon name="close" size={13} />
                  </Button>
                </View>
              )}
            </Each>
          </View>
        </If>
      </SettingCard>

      {/* Client Certificates (mTLS) */}
      <SettingCard
        title={tr("客户端双向认证证书 (mTLS)", "Client Certificates (mTLS)")}
        subtitle={tr(
          "按域名与端口自动在 TLS 握手时提交客户端证书与私钥（支持 *.domain 通配符）",
          "Automatically presents matching client cert & private key during TLS handshakes.",
        )}
      >
        <View class="flex-row justify-end">
          <Button
            testID="settings-add-client-cert-btn"
            onPress={() => {
              certError.set("");
              addingClient.update((v) => !v);
            }}
            class="h-7 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border flex-row items-center gap-1"
          >
            <TitleIcon name="plus" size={13} />
            <Text class="text-xs font-medium text-secondary-foreground">
              {tr("添加客户端证书", "Add Client Cert")}
            </Text>
          </Button>
        </View>

        <If when={addingClient()}>
          <View class="p-3 rounded-lg bg-card border border-primary/40 gap-2">
            <View class="flex-row items-center gap-2">
              <Input
                testID="settings-client-host-input"
                value={clientHost()}
                placeholder={tr("域名匹配（如 mtls.example.com 或 *.corp.local）", "Host pattern (e.g. *.corp.local)")}
                onChange={(e) => clientHost.set(e.value)}
                class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
              />
              <Input
                testID="settings-client-port-input"
                value={clientPort()}
                placeholder={tr("端口(可选)", "Port (opt)")}
                onChange={(e) => clientPort.set(e.value.replace(/[^0-9]/g, ""))}
                class="w-24 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md shrink-0"
              />
            </View>
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {tr("客户端证书 PEM (.crt / .pem)", "Client Certificate PEM (.crt / .pem)")}
              </Text>
              <Button
                onPress={() =>
                  void pickPemFile((name, text) => {
                    clientCertFile.set(name);
                    clientCertPem.set(text);
                  })
                }
                class="h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
              >
                <Text class="text-[11px] text-secondary-foreground">
                  {clientCertFile() || tr("选择证书文件", "Pick Cert File")}
                </Text>
              </Button>
            </View>
            <Input
              testID="settings-client-cert-pem-input"
              multiline={true}
              value={clientCertPem()}
              placeholder="-----BEGIN CERTIFICATE-----"
              onChange={(e) => clientCertPem.set(e.value)}
              class="h-20 p-2 text-[11px] font-mono bg-background text-foreground border border-input rounded-md"
            />
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {tr("私钥 PEM (.key / PKCS#8 / PKCS#1)", "Private Key PEM (.key / PKCS#8 / PKCS#1)")}
              </Text>
              <Button
                onPress={() =>
                  void pickPemFile((name, text) => {
                    clientKeyFile.set(name);
                    clientKeyPem.set(text);
                  })
                }
                class="h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
              >
                <Text class="text-[11px] text-secondary-foreground">
                  {clientKeyFile() || tr("选择私钥文件", "Pick Key File")}
                </Text>
              </Button>
            </View>
            <Input
              testID="settings-client-key-pem-input"
              multiline={true}
              value={clientKeyPem()}
              placeholder="-----BEGIN PRIVATE KEY-----"
              onChange={(e) => clientKeyPem.set(e.value)}
              class="h-20 p-2 text-[11px] font-mono bg-background text-foreground border border-input rounded-md"
            />
            <View class="flex-row justify-end gap-2">
              <Button
                onPress={() => {
                  addingClient.set(false);
                  certError.set("");
                }}
                class="h-7 px-3 rounded-md bg-secondary border border-border items-center justify-center"
              >
                <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
              </Button>
              <Button
                testID="settings-client-cert-submit-btn"
                onPress={submitClientCert}
                class="h-7 px-3 rounded-md bg-primary items-center justify-center"
              >
                <Text class="text-xs font-semibold text-primary-foreground">
                  {tr("校验并添加", "Validate & Add")}
                </Text>
              </Button>
            </View>
          </View>
        </If>

        <If
          when={clientCerts().length > 0}
          else={
            <Text class="text-xs text-muted-foreground py-2">
              {tr("尚未配置客户端 mTLS 证书", "No mTLS client certificates configured.")}
            </Text>
          }
        >
          <View class="gap-1.5">
            <Each of={clientCerts()} key={(c) => c.id ?? ""}>
              {(entry, idx) => (
                <View class="px-2.5 py-2 rounded-lg bg-card border border-border flex-row items-center justify-between gap-2">
                  <Checkbox
                    checked={entry().enabled !== false}
                    onChange={(e) =>
                      updateGlobalSettings((s) => ({
                        ...s,
                        certificates: {
                          ...s.certificates,
                          clientCerts: (s.certificates?.clientCerts ?? []).map((item) =>
                            item.id === entry().id ? { ...item, enabled: e.checked } : item,
                          ),
                        },
                      }))
                    }
                    class="flex-row items-center gap-2 flex-1 min-w-0"
                    indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary items-center justify-center shrink-0"
                    indicator={
                      <If when={entry().enabled !== false}>
                        <Text class="text-[10px] text-primary-foreground">✓</Text>
                      </If>
                    }
                  >
                    <View class="min-w-0 flex-1">
                      <Text class="text-xs font-mono font-semibold text-foreground line-clamp-1">
                        {entry().hostPattern}
                        {entry().port ? `:${entry().port}` : ""}
                      </Text>
                      <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
                        {entry().certFileName || "cert.pem"} / {entry().keyFileName || "key.pem"}
                      </Text>
                    </View>
                  </Checkbox>
                  <Button
                    testID={`settings-client-cert-delete-${idx()}`}
                    onPress={() =>
                      updateGlobalSettings((s) => ({
                        ...s,
                        certificates: {
                          ...s.certificates,
                          clientCerts: (s.certificates?.clientCerts ?? []).filter(
                            (item) => item.id !== entry().id,
                          ),
                        },
                      }))
                    }
                    class="w-6 h-6 rounded hover:bg-destructive/15 items-center justify-center shrink-0"
                  >
                    <TitleIcon name="close" size={13} />
                  </Button>
                </View>
              )}
            </Each>
          </View>
        </If>
      </SettingCard>
    </View>
  );
}

function AppearancePane() {
  const theme = computed(() => globalSettings().theme || "system");
  const fontScale = computed(() => String(globalSettings().fontScale ?? 1));
  const defaultMode = computed(() => globalSettings().defaultWorkbenchMode || "blended");

  const themeOptions: { id: "dark" | "light" | "system"; icon: TitleIconName; zh: string; en: string }[] = [
    { id: "system", icon: "monitor", zh: "跟随系统", en: "System" },
    { id: "light", icon: "sun", zh: "浅色模式", en: "Light" },
    { id: "dark", icon: "moon", zh: "深色模式", en: "Dark" },
  ];

  const scaleOptions = computed<AppSelectOption[]>(() => [
    { value: "0.9", title: tr("90% · 紧凑", "90% · Compact") },
    { value: "1", title: tr("100% · 标准（默认）", "100% · Default") },
    { value: "1.1", title: tr("110% · 舒适", "110% · Comfortable") },
    { value: "1.2", title: tr("120% · 大字号", "120% · Large") },
  ]);

  const modeOptions = computed<AppSelectOption[]>(() => [
    { value: "blended", title: tr("融合模式 (Blended)", "Blended Mode") },
    { value: "split", title: tr("分屏对照 (Split)", "Split Mode") },
    { value: "debug", title: tr("纯调试模式 (Zen Debug)", "Pure Debug Mode") },
    { value: "doc", title: tr("纯文档模式 (Doc Studio)", "Pure Doc Mode") },
  ]);

  return (
    <View class="gap-4">
      <SettingCard
        title={tr("外观主题", "Color Theme")}
        subtitle={tr("即时切换深色、浅色或跟随操作系统外观", "Switch immediately between Dark, Light, or System appearance.")}
      >
        <View class="flex-row gap-2.5">
          {themeOptions.map((opt) => (
            <Button
              testID={`settings-theme-${opt.id}`}
              selected={theme() === opt.id}
              onPress={() => updateGlobalSettings((s) => ({ ...s, theme: opt.id }))}
              class={
                theme() === opt.id
                  ? "flex-1 p-3 rounded-lg bg-primary/15 border border-primary/60 flex-row items-center justify-center gap-2"
                  : "flex-1 p-3 rounded-lg bg-card border border-border hover:bg-accent flex-row items-center justify-center gap-2"
              }
            >
              <TitleIcon
                name={opt.icon}
                size={15}
                color={theme() === opt.id ? (colorScheme() === "dark" ? "#83abff" : "#2563eb") : undefined}
              />
              <Text
                class={
                  theme() === opt.id
                    ? "text-xs font-semibold text-primary"
                    : "text-xs font-medium text-foreground"
                }
              >
                {tr(opt.zh, opt.en)}
              </Text>
            </Button>
          ))}
        </View>
      </SettingCard>

      <SettingCard title={tr("界面缩放与默认工作台视图", "Interface Scale & Default View")}>
        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-xs font-medium text-foreground">
            {tr("界面字号缩放", "Interface Font Scale")}
          </Text>
          <View class="w-48">
            <AppSelect
              testID="settings-font-scale-select"
              value={fontScale()}
              options={scaleOptions()}
              popupClass="w-48"
              onChange={(val) => {
                const parsed = Number.parseFloat(val || "1");
                updateGlobalSettings((s) => ({
                  ...s,
                  fontScale: Number.isFinite(parsed) ? parsed : 1,
                }));
              }}
              trigger={
                <View class="h-8 px-2.5 rounded-md border border-input bg-card hover:border-primary/50 flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-foreground line-clamp-1">
                    {scaleOptions().find((o) => o.value === fontScale())?.title ?? "100%"}
                  </Text>
                  <TitleIcon name="chevron" size={13} />
                </View>
              }
            />
          </View>
        </View>

        <View class="h-px bg-border/60" />

        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-xs font-medium text-foreground">
            {tr("打开项目接口默认模式", "Default Endpoint Workbench Mode")}
          </Text>
          <View class="w-48">
            <AppSelect
              testID="settings-default-mode-select"
              value={defaultMode()}
              options={modeOptions()}
              popupClass="w-52"
              onChange={(val) => {
                if (val) updateGlobalSettings((s) => ({ ...s, defaultWorkbenchMode: val }));
              }}
              trigger={
                <View class="h-8 px-2.5 rounded-md border border-input bg-card hover:border-primary/50 flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-foreground line-clamp-1">
                    {modeOptions().find((o) => o.value === defaultMode())?.title ?? "Blended"}
                  </Text>
                  <TitleIcon name="chevron" size={13} />
                </View>
              }
            />
          </View>
        </View>
      </SettingCard>
    </View>
  );
}

function LanguagePane() {
  const currentLang = computed(() => globalSettings().language || "zh-CN");
  const locales: { code: "zh-CN" | "en-US"; label: string; native: string }[] = [
    { code: "zh-CN", label: "简体中文", native: "Simplified Chinese · zh-CN" },
    { code: "en-US", label: "English", native: "English (United States) · en-US" },
  ];

  return (
    <View class="gap-4">
      <SettingCard
        title={tr("界面显示语言 (i18n)", "Display Language (i18n)")}
        subtitle={tr(
          "切换后立即生效，并同步至系统原生控件与日期/数字格式",
          "Takes effect immediately across the interface and native locale formatting.",
        )}
      >
        <View class="gap-2">
          {locales.map((item) => (
            <Button
              testID={`settings-lang-${item.code}`}
              selected={currentLang() === item.code}
              onPress={() => updateGlobalSettings((s) => ({ ...s, language: item.code }))}
              class={
                currentLang() === item.code
                  ? "p-3 rounded-lg bg-primary/15 border border-primary/60 flex-row items-center justify-between gap-2"
                  : "p-3 rounded-lg bg-card border border-border hover:bg-accent flex-row items-center justify-between gap-2"
              }
            >
              <View class="gap-0.5">
                <Text
                  class={
                    currentLang() === item.code
                      ? "text-xs font-semibold text-primary"
                      : "text-xs font-medium text-foreground"
                  }
                >
                  {item.label}
                </Text>
                <Text class="text-[11px] font-mono text-muted-foreground">{item.native}</Text>
              </View>
              <If when={currentLang() === item.code}>
                <TitleIcon
                  name="check"
                  size={15}
                  color={colorScheme() === "dark" ? "#83abff" : "#2563eb"}
                />
              </If>
            </Button>
          ))}
        </View>
      </SettingCard>
    </View>
  );
}

function ShortcutsPane() {
  const drafts = signal<Record<string, string>>({});
  const errors = signal<Record<string, string>>({});

  const currentMap = computed(() => globalSettings().shortcuts ?? DEFAULT_SHORTCUTS);

  const duplicateStrokes = computed(() => {
    const counts: Record<string, number> = {};
    for (const def of SHORTCUT_DEFINITIONS) {
      const k = resolveShortcut(currentMap(), def.id).toLowerCase();
      counts[k] = (counts[k] ?? 0) + 1;
    }
    return counts;
  });

  const commitShortcut = (id: ShortcutActionId, raw: string) => {
    const cleaned = raw.trim().toLowerCase();
    const err = validateKeystroke(cleaned);
    if (err) {
      errors.update((prev) => ({ ...prev, [id]: err }));
      return;
    }
    errors.update((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    drafts.update((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    updateGlobalSettings((s) => ({
      ...s,
      shortcuts: { ...(s.shortcuts ?? DEFAULT_SHORTCUTS), [id]: cleaned },
    }));
  };

  return (
    <View class="gap-3">
      <View class="flex-row items-center justify-between gap-2">
        <View class="gap-0.5 flex-1 min-w-0">
          <Text class="text-xs font-semibold text-foreground">
            {tr("自定义全局快捷键", "Customize Keyboard Shortcuts")}
          </Text>
          <Text class="text-[11px] text-muted-foreground">
            {tr(
              "格式示例：mod+k、mod+shift+d、alt+1（mod 在 macOS 为 ⌘，Windows/Linux 为 Ctrl）",
              "Format: mod+k, mod+shift+d, alt+1 (mod maps to ⌘ on macOS and Ctrl elsewhere).",
            )}
          </Text>
        </View>
        <Button
          testID="settings-shortcuts-reset-btn"
          onPress={() => {
            drafts.set({});
            errors.set({});
            updateGlobalSettings((s) => ({ ...s, shortcuts: { ...DEFAULT_SHORTCUTS } }));
          }}
          class="h-7 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
        >
          <Text class="text-xs text-secondary-foreground">
            {tr("恢复默认快捷键", "Reset Shortcuts")}
          </Text>
        </Button>
      </View>

      <View class="gap-1.5">
        {SHORTCUT_DEFINITIONS.map((def) => {
          const activeVal = () => resolveShortcut(currentMap(), def.id);
          const inputVal = () => drafts()[def.id] ?? activeVal();
          const isCustomized = () => activeVal() !== def.defaultKey;
          const hasConflict = () => (duplicateStrokes()[activeVal().toLowerCase()] ?? 0) > 1;
          const rowError = () => errors()[def.id] ?? "";
          return (
            <View class="px-3 py-2 rounded-lg bg-background border border-border gap-1">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-xs font-medium text-foreground line-clamp-1">
                    {tr(def.zh, def.en)}
                  </Text>
                  <Text class="text-[10px] text-muted-foreground">
                    {tr(def.groupZh, def.groupEn)}
                    {hasConflict() ? ` · ${tr("存在快捷键冲突", "Shortcut conflict")}` : ""}
                  </Text>
                </View>

                <View class="flex-row items-center gap-1.5 shrink-0">
                  <View class="px-2 py-0.5 rounded bg-sidebar border border-border/80 min-w-12 items-center justify-center">
                    <Text class="text-[11px] font-mono font-semibold text-foreground">
                      {formatKeystroke(activeVal())}
                    </Text>
                  </View>

                  <Input
                    testID={`shortcut-input-${def.id}`}
                    value={inputVal()}
                    onChange={(e) => {
                      const val = e.value;
                      drafts.update((prev) => ({ ...prev, [def.id]: val }));
                      const err = validateKeystroke(val);
                      if (err === null) {
                        commitShortcut(def.id, val);
                      } else {
                        errors.update((prev) => ({ ...prev, [def.id]: err }));
                      }
                    }}
                    class="w-32 h-7 px-2 text-xs font-mono bg-card text-foreground border border-input rounded"
                  />

                  <If when={isCustomized()}>
                    <Button
                      testID={`shortcut-reset-${def.id}`}
                      onPress={() => commitShortcut(def.id, def.defaultKey)}
                      class="h-7 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                    >
                      <Text class="text-[11px] text-secondary-foreground">
                        {tr("重置", "Reset")}
                      </Text>
                    </Button>
                  </If>
                </View>
              </View>
              <If when={Boolean(rowError())}>
                <Text class="text-[11px] text-destructive">{rowError()}</Text>
              </If>
            </View>
          );
        })}
      </View>
    </View>
  );
}

export function SettingsModal() {
  const activeSection = () => settingsModalSection();

  return (
    <Dialog
      open={settingsModalOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) settingsModalOpen.set(false);
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-10"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="settings-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[880px] max-w-[94%] h-[600px] max-h-[86%] bg-card border border-border rounded-xl shadow-2xl flex-col overflow-hidden"
      >
        {/* Header */}
        <View class="px-4 py-3 border-b border-border bg-sidebar flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-2 min-w-0 flex-1">
            <TitleIcon
              name="settings"
              size={16}
              color={colorScheme() === "dark" ? "#83abff" : "#2563eb"}
            />
            <Text class="text-sm font-bold text-foreground line-clamp-1">
              {tr("全局设置", "Global Settings")}
            </Text>
          </View>
          <View class="flex-row items-center gap-2 shrink-0">
            <Button
              testID="settings-reset-all-btn"
              onPress={() => {
                resetGlobalSettings();
                notify(tr("已恢复全部默认全局设置", "All global settings reset to defaults"), "info");
              }}
              class="h-7 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">
                {tr("恢复全部默认", "Reset Defaults")}
              </Text>
            </Button>
            <Button
              testID="settings-close-btn"
              onPress={() => settingsModalOpen.set(false)}
              class="h-7 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("关闭", "Close")}</Text>
            </Button>
          </View>
        </View>

        {/* Body: Left Category Rail + Right Scrollable Pane */}
        <View class="flex-1 flex-row min-h-0 overflow-hidden">
          <View class="w-48 bg-sidebar border-r border-border p-2.5 gap-1 shrink-0">
            {NAV_ITEMS.map((item) => {
              const selected = () => activeSection() === item.id;
              return (
                <Button
                  testID={`settings-nav-${item.id}`}
                  selected={selected()}
                  onPress={() => settingsModalSection.set(item.id)}
                  class={
                    selected()
                      ? "h-9 px-2.5 rounded-lg bg-primary/15 border border-primary/40 flex-row items-center gap-2.5"
                      : "h-9 px-2.5 rounded-lg border border-transparent hover:bg-accent flex-row items-center gap-2.5"
                  }
                >
                  <TitleIcon
                    name={item.icon}
                    size={15}
                    color={
                      selected()
                        ? colorScheme() === "dark"
                          ? "#83abff"
                          : "#2563eb"
                        : undefined
                    }
                  />
                  <Text
                    class={
                      selected()
                        ? "text-xs font-semibold text-primary line-clamp-1"
                        : "text-xs font-medium text-foreground line-clamp-1"
                    }
                  >
                    {tr(item.zh, item.en)}
                  </Text>
                  <If when={item.id === "updates" && updates.hasUpdate()}>
                    <View class="size-1.5 rounded-full bg-primary" />
                  </If>
                </Button>
              );
            })}
          </View>

          <Scroll class="flex-1 min-w-0">
            <View class="p-5">
              <If when={activeSection() === "proxy"}>
                <ProxySettingsPane />
              </If>
              <If when={activeSection() === "general"}>
                <GeneralRequestPane />
              </If>
              <If when={activeSection() === "certificates"}>
                <CertificatesPane />
              </If>
              <If when={activeSection() === "appearance"}>
                <AppearancePane />
              </If>
              <If when={activeSection() === "i18n"}>
                <LanguagePane />
              </If>
              <If when={activeSection() === "shortcuts"}>
                <ShortcutsPane />
              </If>
              <If when={activeSection() === "updates"}>
                <UpdatesPane />
              </If>
            </View>
          </Scroll>
        </View>
      </View>
    </Dialog>
  );
}
