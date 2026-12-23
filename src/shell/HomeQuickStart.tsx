import { colorScheme, computed, type InputRef, signal, Text, token, View, windowSize } from "nsh";
import { Button, Input } from "nsh/base";
import { InteropApi, type EndpointDoc, type ProtocolKind } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { tr } from "../i18n";
import { createScratchpadTab, executeActiveAction, notify, openProjectHub } from "../state/store";
import { TitleIcon, type TitleIconName } from "./TitleIcon";

const PROTOCOLS: {
  kind: ProtocolKind;
  label: string;
  description: [string, string];
  icon: TitleIconName;
  light: string;
  dark: string;
}[] = [
  { kind: "http", label: "HTTP", description: ["接口请求", "REST requests"], icon: "globe", light: "#078565", dark: "#34d3a3" },
  { kind: "ws", label: "WebSocket", description: ["双向通信", "Duplex messaging"], icon: "socket", light: "#2563db", dark: "#70aaff" },
  { kind: "aisse", label: "AI SSE", description: ["流式对话", "Streaming chat"], icon: "stream", light: "#8251d5", dark: "#bd9bff" },
  { kind: "mcp", label: "MCP", description: ["工具调用", "Tool calls"], icon: "plug", light: "#c64578", dark: "#ff92bf" },
  { kind: "grpc", label: "gRPC", description: ["远程调用", "Remote calls"], icon: "network", light: "#02839e", dark: "#50cce2" },
];

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const CURL = /^curl(?:\s|$)/i;
const WS = /^wss?:\/\//i;

function parseQuickRequest(raw: string, method: string): EndpointDoc {
  const text = raw.trim();
  const curl = CURL.test(text);
  const ep = curl ? InteropApi.parseCurl(text) : undefined;
  let path = ep?.path ?? text;
  const invalid = tr("请输入有效的 HTTP、WebSocket 地址或 cURL 命令", "Enter a valid HTTP or WebSocket URL, or a cURL command");
  if (!path || /\s/.test(path)) throw new Error(invalid);
  if (!/^\w+:\/\//.test(path)) {
    if (/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])([:/?#]|$)/i.test(path)) path = "http://" + path;
    else if (/^[^/:?#]+\.[^/:?#]+([:/?#]|$)/.test(path)) path = "https://" + path;
    else throw new Error(invalid);
  }
  let url: URL;
  try {
    url = new URL(path);
  } catch {
    throw new Error(invalid);
  }
  if (!url.hostname || !/^(https?|wss?):$/.test(url.protocol)) throw new Error(invalid);
  if (ep && !WS.test(path)) return ep;
  const ws = WS.test(path);
  return {
    status: "developing",
    bodyType: "none",
    ...ep,
    kind: ws ? "ws" : "http",
    method: ws ? "WS" : method,
    name: `${ws ? "WS" : method} ${url.hostname}`,
    path: path.replace(/^\w+:/, url.protocol),
  };
}

function QuickRequestBar() {
  const input = signal("");
  const method = signal("GET");
  const detected = computed(() => CURL.test(input().trim()) ? "cURL" : WS.test(input().trim()) ? "WS" : "");
  let field: InputRef | null = null;

  const send = () => {
    if (!input().trim()) {
      field?.focus();
      return;
    }
    try {
      const ep = parseQuickRequest(input(), method());
      const id = createScratchpadTab(ep.kind, ep);
      void executeActiveAction(id);
    } catch (err) {
      notify(String(err).replace(/^Error: /, ""), "error");
      field?.focus();
    }
  };

  return (
    <View class="flex-row items-center p-1.5 rounded-xl bg-background border border-border/70 focus-within:border-primary">
      <If when={detected()} else={
        <AppSelect
          testID="home-method-select"
          value={method()}
          options={METHODS.map((value) => ({ value, title: value }))}
          onChange={(v) => { if (v) method.set(v); }}
          popupClass="w-32"
          trigger={
            <View class="w-[92px] h-9 rounded-lg hover:bg-accent flex-row items-center justify-center gap-2">
              <Text class="text-[13px] font-bold font-mono text-primary">{method()}</Text>
              <TitleIcon name="chevron" size={14} color={token("primary")} />
            </View>
          }
        />
      }>
        <View class="w-[92px] h-9 items-center justify-center">
          <Text class="text-[13px] font-bold font-mono text-primary">{detected()}</Text>
        </View>
      </If>
      <View class="h-5 w-px bg-border shrink-0" />
      <Input
        testID="home-quick-input"
        ref={(ref) => { field = ref; }}
        accessibilityLabel={tr("速调 URL 或 cURL 命令", "Quick request URL or cURL command")}
        placeholder={tr("输入 URL 或粘贴 cURL 命令，回车发送", "Enter a URL or paste a cURL command and press Return")}
        value={input()}
        autoCorrect={false}
        autoCapitalize="none"
        pasteBehavior="report"
        onPaste={(e) => field?.insertText(e.text.replace(/\\?\r?\n/g, " "))}
        onChange={(e) => input.set(e.value)}
        onSubmit={send}
        class="flex-1 min-w-0 px-4 h-10 text-sm text-foreground"
      />
      <If when={input()}>
        <Button
          accessibilityLabel={tr("清空输入", "Clear input")}
          onPress={() => { input.set(""); field?.focus(); }}
          class="size-7 rounded-md mr-2 hover:bg-muted items-center justify-center"
        >
          <TitleIcon name="close" size={14} />
        </Button>
      </If>
      <Button
        testID="home-quick-send"
        accessibilityLabel={tr("发送速调请求", "Send quick request")}
        onPress={send}
        class="h-10 px-5 gap-2 rounded-lg bg-primary hover:opacity-90 focus-visible:opacity-80 flex-row items-center justify-center shrink-0"
      >
        <TitleIcon name="send" size={16} color={token("primary-foreground")} />
        <Text class="text-sm font-semibold text-primary-foreground">
          {detected() === "WS" ? tr("连接", "Connect") : tr("发送", "Send")}
        </Text>
      </Button>
    </View>
  );
}

export function HomeQuickStart() {
  return (
    <View class="gap-4">
      <View testID="home-hero" class="rounded-2xl bg-card px-6 py-5 gap-5 border border-border/60">
        <View class="flex-row items-center gap-3.5">
          <TitleIcon name="brand" size={48} />
          <View class="flex-1 gap-0.5">
            <Text class="text-[26px] font-bold text-foreground">Wiredeck</Text>
            <Text class="text-[13px] text-muted-foreground">{tr("多协议 API 调试工作台", "Multi-protocol API workbench")}</Text>
          </View>
          <Button
            testID="home-open-project-btn"
            accessibilityLabel={tr("打开项目", "Open Project")}
            onPress={() => openProjectHub("open")}
            class="h-9 px-3.5 gap-2 rounded-lg hover:bg-muted focus-visible:bg-accent border border-border/70 flex-row items-center"
          >
            <TitleIcon name="folderOpen" size={16} />
            <Text class="text-[13px] font-medium text-foreground">{tr("打开项目", "Open Project")}</Text>
          </Button>
          <Button
            testID="home-create-project-btn"
            accessibilityLabel={tr("新建项目", "Create Project")}
            onPress={() => openProjectHub("create")}
            class="h-9 px-3.5 gap-1.5 rounded-lg hover:bg-muted focus-visible:bg-accent border border-border/70 flex-row items-center"
          >
            <TitleIcon name="plus" size={16} color={token("primary")} />
            <Text class="text-[13px] font-medium text-foreground">{tr("新建项目", "New Project")}</Text>
          </Button>
        </View>
        <QuickRequestBar />
      </View>

      <View testID="home-protocols" class="flex-row gap-3">
        {PROTOCOLS.map((p) => {
          const color = () => colorScheme() === "dark" ? p.dark : p.light;
          return (
            <Button
              testID={`home-quick-${p.kind}`}
              accessibilityLabel={tr(`新建 ${p.label} 速调`, `New ${p.label} Scratchpad`)}
              onPress={() => createScratchpadTab(p.kind)}
              class="group flex-1 min-w-0 flex-row items-center px-4 py-4 gap-3 rounded-xl bg-card border border-border/60 hover:border-primary/60 focus-visible:border-primary"
            >
              <View class="size-10 shrink-0 items-center justify-center">
                <View class="absolute inset-0 rounded-xl opacity-[0.11] group-hover:opacity-20" style={{ backgroundColor: color() }} />
                <TitleIcon name={p.icon} size={22} color={color()} />
              </View>
              <View class="flex-1 min-w-0 gap-1">
                <Text class="text-sm font-semibold text-foreground line-clamp-1">{p.label}</Text>
                <Text class="text-xs text-muted-foreground line-clamp-1">{tr(...p.description)}</Text>
              </View>
              <If when={windowSize().width >= 1100}>
                <View class="self-start opacity-50 group-hover:opacity-100">
                  <TitleIcon name="arrowUpRight" size={15} />
                </View>
              </If>
            </Button>
          );
        })}
      </View>
    </View>
  );
}
