//! WebSocket full-duplex workbench panel:
//! - Handshake headers & automatic heartbeat configuration
//! - One-click Message Presets driven directly by YAML `spec.events.send`
//! - Virtualized `FrameTimeline` with automatic `events.receive` matching

import { computed, linkedSignal, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { UnifiedKvTable } from "../editors/UnifiedKvTable";
import { tr } from "../i18n";
import { FrameTimeline } from "../inspectors/FrameTimeline";
import {
  activeEnvironment,
  type OpenTab,
  resolveEffectiveEnvService,
  sendStreamMessage,
  startStreamForTab,
  stopStream,
  streamStates,
  updateTabDraft,
} from "../state/store";

export interface WsPanelProps {
  tab: () => OpenTab;
  showDocMeta: () => boolean;
}

export function WsPanel(props: WsPanelProps) {
  const composerText = linkedSignal<string>(() => {
    const _tabId = props.tab().id;
    return (
      props.tab().endpoint.wsEvents?.find((e) => e.direction === "send")?.example ??
      '{\n  "op": "ping"\n}'
    );
  });
  const showHandshake = signal<boolean>(false);

  const st = computed(() => streamStates()[props.tab().id]);
  const isConnected = computed(
    () => st()?.status === "active" || st()?.status === "connecting",
  );
  const sendPresets = computed(() =>
    (props.tab().endpoint.wsEvents ?? []).filter((e) => e.direction !== "receive"),
  );
  const resolvedService = computed(() =>
    resolveEffectiveEnvService(
      activeEnvironment()?.services,
      props.tab().endpoint.service || "quote_ws",
    ),
  );
  const serviceOptions = computed(() => {
    const services = activeEnvironment()?.services ?? {};
    const list = Object.entries(services).map(([k, u]) => ({
      value: k,
      title: k,
      subtitle: u,
    }));
    const explicitSvc = (props.tab().endpoint.service ?? "").trim();
    if (explicitSvc && !Object.prototype.hasOwnProperty.call(services, explicitSvc)) {
      const resolved = resolvedService();
      list.unshift({
        value: explicitSvc,
        title: resolved.fallback ? `${explicitSvc} → ${resolved.key}` : resolved.key,
        subtitle: resolved.fallback
          ? resolved.url
            ? tr(
                `当前环境未定义 ${explicitSvc}，已自动回退至 ${resolved.url}`,
                `${explicitSvc} is not defined in this environment; falling back to ${resolved.url}`,
              )
            : tr(
                `当前环境未定义 ${explicitSvc}`,
                `${explicitSvc} is not defined in this environment`,
              )
          : resolved.url,
      });
    }
    return list;
  });
  const serviceTriggerLabel = computed(() => {
    const explicitSvc = (props.tab().endpoint.service ?? "").trim();
    const resolved = resolvedService();
    if (explicitSvc) {
      return resolved.fallback && resolved.url ? `${explicitSvc} → ${resolved.key}` : explicitSvc;
    }
    return resolved.key;
  });

  return (
    <View class="flex-1 flex-col gap-2 overflow-hidden">
      {/* Connection Bar */}
      <View class="flex-row items-center gap-1.5 min-w-0">
        <View class="h-8 px-2.5 rounded bg-sky-500/15 border border-sky-500/40 items-center justify-center shrink-0">
          <Text class="text-xs font-bold font-mono text-sky-600 dark:text-sky-400">WS</Text>
        </View>
        <If when={serviceOptions().length > 0}>
          <AppSelect
            value={props.tab().endpoint.service?.trim() || resolvedService().key}
            options={serviceOptions()}
            onChange={(val) => {
              if (val) updateTabDraft(props.tab().id, (ep) => ({ ...ep, service: val }));
            }}
            popupClass="min-w-80"
            trigger={
              <View class="h-8 px-2.5 flex-row items-center gap-1.5 rounded bg-secondary hover:bg-accent border border-border shrink-0">
                <Text class="text-[11px] font-mono text-secondary-foreground">
                  {serviceTriggerLabel()}
                </Text>
                <Text class="text-xs text-muted-foreground">▾</Text>
              </View>
            }
          />
        </If>
        <Input
          value={props.tab().endpoint.path ?? ""}
          placeholder={tr("/ws/v1/orders 或 wss://...", "/ws/v1/orders or wss://...")}
          onChange={(e) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, path: e.value }))}
          class="flex-1 h-8 px-2.5 text-xs font-mono bg-card text-foreground border border-border rounded"
        />
        <Button
          onPress={() => showHandshake.update((v) => !v)}
          class="h-8 px-2.5 rounded bg-secondary border border-border items-center justify-center"
        >
          <Text class="text-xs text-secondary-foreground">{tr("握手 & 心跳", "Handshake & Heartbeat")}</Text>
        </Button>
        <Button
          testID="ws-connect-btn"
          onPress={() => {
            if (isConnected()) {
              stopStream(props.tab().id);
            } else {
              void startStreamForTab(props.tab().id);
            }
          }}
          class={
            isConnected()
              ? "h-8 px-4 rounded bg-destructive items-center justify-center"
              : "h-8 px-4 rounded bg-primary items-center justify-center"
          }
        >
          <Text class="text-xs font-semibold text-primary-foreground">
            {isConnected() ? tr("断开连接", "Disconnect") : tr("连接 WS ⌘↩", "Connect WS ⌘↩")}
          </Text>
        </Button>
      </View>

      <View class="flex-row items-center justify-between gap-2 px-2 py-0.5 rounded bg-muted/40 border border-border/60 min-w-0">
        <Text class="text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1">
          → {props.tab().resolvedUrl}
        </Text>
        <Text class="text-[11px] font-mono text-foreground shrink-0">
          {tr("状态:", "Status:")} {st()?.status ?? "idle"} {st()?.error ? `· ${st()?.error}` : ""}
        </Text>
      </View>

      <If when={showHandshake()}>
        <View class="h-44 flex-col gap-1.5">
          <View class="flex-row items-center gap-2">
            <Text class="text-xs text-muted-foreground">{tr("心跳间隔 (ms):", "Heartbeat (ms):")}</Text>
            <Input
              value={String(props.tab().endpoint.wsHeartbeatMs ?? 0)}
              onChange={(e) =>
                updateTabDraft(props.tab().id, (ep) => ({
                  ...ep,
                  wsHeartbeatMs: Number(e.value) || 0,
                }))
              }
              class="w-24 h-7 px-2 text-xs font-mono bg-card text-foreground border border-border rounded"
            />
            <Text class="text-xs text-muted-foreground">{tr("心跳包:", "Heartbeat Payload:")}</Text>
            <Input
              value={props.tab().endpoint.wsHeartbeatPayload ?? ""}
              placeholder={tr('留空发送协议 Ping，或填 {"op":"ping"}', 'Leave empty for Ping frame, or enter {"op":"ping"}')}
              onChange={(e) =>
                updateTabDraft(props.tab().id, (ep) => ({
                  ...ep,
                  wsHeartbeatPayload: e.value,
                }))
              }
              class="flex-1 h-7 px-2 text-xs font-mono bg-card text-foreground border border-border rounded"
            />
          </View>
          <UnifiedKvTable
            rows={() => props.tab().endpoint.headers ?? []}
            showDocMeta={props.showDocMeta}
            emptyLabel={tr("无自定义握手头", "No custom handshake headers")}
            addLabel={tr("+ 添加握手 Header", "+ Add Handshake Header")}
            onChange={(rows, isSpec) =>
              updateTabDraft(props.tab().id, (ep) => ({ ...ep, headers: rows }), isSpec)
            }
          />
        </View>
      </If>

      {/* Send Message Presets (Driven by YAML `spec.events.send`!) */}
      <View class="flex-row items-center gap-1.5 flex-wrap">
        <Text class="text-[11px] font-semibold text-muted-foreground">{tr("预设消息包:", "Message Presets:")}</Text>
        <Each of={sendPresets()} key={(e) => e.id ?? e.name ?? ""}>
          {(preset) => (
            <Button
              onPress={() => {
                composerText.set(preset().example ?? "");
                if (isConnected()) {
                  void sendStreamMessage(props.tab().id, preset().example ?? "");
                }
              }}
              class="px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
            >
              <Text class="text-[11px] text-secondary-foreground">
                ↗ {preset().name}
              </Text>
            </Button>
          )}
        </Each>
      </View>

      {/* Message Composer */}
      <View class="h-32 flex-row gap-2">
        <SmartCodeEditor
          value={composerText}
          language={() => "json"}
          toolbarLabel={tr("发送消息载荷 (支持 {{var}} 模板)", "Outgoing Payload (supports {{var}} templates)")}
          onChange={(v) => composerText.set(v)}
        />
        <Button
          disabled={!isConnected()}
          onPress={() => void sendStreamMessage(props.tab().id, composerText())}
          class="w-24 rounded bg-primary items-center justify-center disabled:opacity-40"
        >
          <Text class="text-xs font-semibold text-primary-foreground">{tr("发送帧", "Send Frame")}</Text>
        </Button>
      </View>

      {/* Unified Virtualized Frame Timeline */}
      <FrameTimeline
        frames={() => st()?.frames ?? []}
        emptyText={tr("点击「连接 WS」建立长连接并实时观测帧流", 'Click "Connect WS" to establish a connection and inspect frames live')}
      />
    </View>
  );
}
