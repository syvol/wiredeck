//! Pure-Rust zero-`protoc` gRPC workbench panel:
//! - Discovers services & methods from `.proto` (`protox`) or Server Reflection (`v1`/`v1alpha`)
//! - Extracts `.proto` doc comments, field completions, and sample JSON via `prost-reflect`
//! - Executes Unary (`UnaryResult`) and Server / Client / Bidirectional Streaming (`StreamSession`)

import { computed, signal, Text, View } from "nsh";
import {
  Button,
  Input,
  ResizablePanel,
  ResizablePanelGroup,
  Tab,
  Tabs,
} from "nsh/base";
import { GrpcMethodPicker } from "./GrpcMethodPicker";
import { TitleIcon } from "../shell/TitleIcon";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { UnifiedKvTable } from "../editors/UnifiedKvTable";
import { tr } from "../i18n";
import { FrameTimeline } from "../inspectors/FrameTimeline";
import {
  activeEnvironment,
  discoverGrpcForTab,
  executeActiveAction,
  grpcMethodForTab,
  halfCloseGrpcStream,
  type OpenTab,
  project,
  resolveEffectiveEnvService,
  resolveInheritedServiceInfo,
  sendStreamMessage,
  streamStates,
  unaryResults,
  updateTabDraft,
} from "../state/store";

export interface GrpcPanelProps {
  tab: () => OpenTab;
  showDocMeta: () => boolean;
}

export function GrpcPanel(props: GrpcPanelProps) {
  const reqTab = signal<"message" | "metadata">("message");
  const st = computed(() => streamStates()[props.tab().id]);
  const unaryRes = computed(() => unaryResults()[props.tab().id] ?? null);
  const width = signal(900);
  const compact = () => width() < 640;
  const ep = () => props.tab().endpoint;
  const reflection = () => ep().grpcSchemaMode === "reflection";
  const selectedMethod = computed(() => grpcMethodForTab(props.tab()));
  const isStreamingActive = computed(
    () => st()?.status === "active" || st()?.status === "connecting",
  );
  const isUnary = computed(() => (selectedMethod()?.callType || "unary") === "unary" && !isStreamingActive());
  const busy = () => isStreamingActive() || props.tab().loading;
  const hasServices = () => !!Object.keys(activeEnvironment()?.services ?? {}).length;
  const direct = () => !hasServices() || /^https?:\/\//i.test(ep().path || "");
  const address = () => ep().path?.startsWith("/") || ep().path?.endsWith(".proto") ? "" : ep().path || "";
  function changeSource(changes: Partial<OpenTab["endpoint"]>) {
    const id = props.tab().id;
    updateTabDraft(id, e => ({ ...e, ...changes }));
    void discoverGrpcForTab(id);
  }

  const resolvedService = computed(() =>
    resolveEffectiveEnvService(
      activeEnvironment()?.services,
      ep().service || resolveInheritedServiceInfo(ep().folderPath || "", project(), true).serviceKey,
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
      <View testID="grpc-request-bar" class="flex-row items-center gap-1.5 min-w-0 h-8"
        onLayout={e => width.set(e.bounds.size.width)}>
        <If when={!compact()}>
          <Text class="text-xs font-bold font-mono text-cyan-600 dark:text-cyan-400 px-1">gRPC</Text>
        </If>
        <AppSelect testID="grpc-source" disabled={busy()} value={ep().grpcSchemaMode || "proto_file"}
          options={[
            { value: "proto_file", title: tr("Proto 文件", "Proto file"), subtitle: ".proto" },
            { value: "reflection", title: tr("服务端反射", "Server reflection"), subtitle: "v1 / v1alpha" },
          ]}
          onChange={value => {
            if (value && value !== ep().grpcSchemaMode) changeSource({ grpcSchemaMode: value });
          }}
          popupClass="min-w-52"
          trigger={
            <View class="h-8 px-2 flex-row items-center gap-1 rounded-md bg-card hover:bg-accent border border-input shrink-0">
              <If when={!compact()}><TitleIcon name={reflection() ? "network" : "fileText"} size={14} /></If>
              <Text class="text-xs text-foreground">{reflection() ? compact() ? tr("反射", "Reflect") : tr("服务端反射", "Reflection") : ".proto"}</Text>
              <TitleIcon name="chevron" size={12} />
            </View>
          }
        />
        <If when={!direct()} else={
          <Input testID="grpc-address" disabled={busy()} value={address()} placeholder="host:port"
            onChange={e => {
              updateTabDraft(props.tab().id, old => ({ ...old, path: e.value }));
            }}
            onSubmit={() => void discoverGrpcForTab(props.tab().id)}
            class={`h-8 px-2 text-xs font-mono bg-card text-foreground border border-input rounded-md ${compact() ? "w-24" : "w-44"}`} />
        }>
          <AppSelect testID="grpc-target" disabled={busy()}
            value={ep().service?.trim() || resolvedService().key} options={serviceOptions()}
            onChange={value => {
              if (!value || value === ep().service) return;
              if (reflection()) changeSource({ service: value });
              else updateTabDraft(props.tab().id, e => ({ ...e, service: value }));
            }}
            popupClass="min-w-80"
            trigger={
              <View class={`h-8 px-2 flex-row items-center gap-1.5 rounded-md bg-card hover:bg-accent border border-input ${compact() ? "max-w-24" : "max-w-44"}`}>
                <Text class="text-[11px] font-mono text-foreground shrink min-w-0 line-clamp-1">{serviceTriggerLabel()}</Text>
                <TitleIcon name="chevron" size={12} />
              </View>
            }
          />
        </If>
        <GrpcMethodPicker tab={props.tab} disabled={busy()} compact={compact()} />
        <Button testID="grpc-invoke-btn"
          disabled={!isStreamingActive() && (props.tab().loading || !selectedMethod() || (direct() && !address().trim()))}
          onPress={() => void executeActiveAction(props.tab().id)}
          class={`h-8 flex-row gap-1.5 px-3 rounded-md items-center justify-center shrink-0 disabled:opacity-45 ${isStreamingActive() ? "bg-destructive" : "bg-primary hover:bg-primary/90"}`}>
          <Text class="text-xs font-semibold text-primary-foreground">
            {isStreamingActive() ? tr("结束流", "Stop") : isUnary() ? tr("调用", "Invoke") : tr("启动流", "Start")}
          </Text>
          <If when={!compact() && !isStreamingActive()}><Text class="text-[10px] text-primary-foreground/80">⌘↩</Text></If>
        </Button>
      </View>

      {/* Request Message / Metadata + Response */}
      <ResizablePanelGroup
        axis="vertical"
        class="flex-1 min-h-0"
        handleClass="bg-transparent hover:bg-primary/40"
      >
        <ResizablePanel size={250} minSize={130} class="flex-col min-h-0 overflow-hidden gap-1.5 pb-1.5">
          <View class="flex-row items-center gap-2 min-w-0 border-b border-border pb-1">
            <Tabs orientation="horizontal" class="flex-row gap-1 shrink-0">
              <Tab
                selected={reqTab() === "message"}
                onPress={() => reqTab.set("message")}
                class="px-2.5 py-0.5 rounded selected:bg-primary/15"
              >
                <Text class="text-xs text-foreground">
                  {compact() ? "Message" : "Message JSON"}
                </Text>
              </Tab>
              <Tab
                selected={reqTab() === "metadata"}
                onPress={() => reqTab.set("metadata")}
                class="px-2.5 py-0.5 rounded selected:bg-primary/15"
              >
                <Text class="text-xs text-foreground">
                  Metadata ({(props.tab().endpoint.headers ?? []).length})
                </Text>
              </Tab>
            </Tabs>
            <Text class="flex-1 min-w-0 text-[11px] text-muted-foreground line-clamp-1">
              {props.showDocMeta() && selectedMethod()?.docComment || selectedMethod()?.inputType}
            </Text>
            <If when={reqTab() === "message" && !!selectedMethod()?.sampleJson && !isStreamingActive()}>
              <Button testID="grpc-generate-example" onPress={() =>
                updateTabDraft(props.tab().id, e => ({ ...e, body: selectedMethod()?.sampleJson || "{}" }))}
                class="flex-row items-center gap-1 px-1.5 py-0.5 rounded hover:bg-accent">
                <TitleIcon name="braces" size={13} />
                <Text class="text-[11px] text-primary">{tr("生成示例", "Generate sample")}</Text>
              </Button>
            </If>
            <If when={!isUnary() && isStreamingActive()}>
              <View class="flex-row gap-1.5">
                <Button
                  onPress={() =>
                    void sendStreamMessage(props.tab().id, props.tab().endpoint.body ?? "{}")
                  }
                  class="px-2 py-0.5 rounded bg-primary"
                >
                  <Text class="text-[10px] text-primary-foreground">{tr("↗ 发送流消息", "↗ Send Stream Message")}</Text>
                </Button>
                <Button
                  onPress={() => void halfCloseGrpcStream(props.tab().id)}
                  class="px-2 py-0.5 rounded bg-secondary border border-border"
                >
                  <Text class="text-[10px] text-secondary-foreground">Half-Close</Text>
                </Button>
              </View>
            </If>
          </View>

          <If when={reqTab() === "message"}>
            <SmartCodeEditor
              testID="grpc-message"
              value={() => props.tab().endpoint.body ?? "{}"}
              language={() => "json"}
              schemaFields={() => selectedMethod()?.inputFields ?? []}
              toolbarLabel={tr("请求消息 (JSON)", "Request Message (JSON)")}
              onChange={(val) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, body: val }))}
            />
          </If>

          <If when={reqTab() === "metadata"}>
            <UnifiedKvTable
              rows={() => props.tab().endpoint.headers ?? []}
              showDocMeta={props.showDocMeta}
              keyPlaceholder="authorization"
              emptyLabel={tr("无 gRPC Initial Metadata", "No gRPC initial metadata")}
              addLabel={tr("+ 添加 Metadata", "+ Add Metadata")}
              onChange={(rows, isSpec) =>
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, headers: rows }), isSpec)
              }
            />
          </If>
        </ResizablePanel>

        <ResizablePanel minSize={150} class="flex-col min-h-0 overflow-hidden gap-1.5 pt-1.5">
          <If
            when={isUnary()}
            else={
              <View class="flex-1 flex-col gap-1.5 overflow-hidden">
                <View class="flex-row items-center justify-between px-2 py-1 rounded bg-card border border-border">
                  <Text class="text-xs font-mono text-foreground">
                    gRPC Stream · {st()?.status ?? "idle"}{" "}
                    {st()?.grpcStatus != null ? `· grpc-status: ${st()?.grpcStatus}` : ""}
                  </Text>
                  <If when={Boolean(st()?.error)}>
                    <Text class="text-xs font-mono text-destructive">{st()?.error}</Text>
                  </If>
                </View>
                <FrameTimeline
                  frames={() => st()?.frames ?? []}
                  emptyText={tr(
                    "点击「启动流」开始 gRPC 流式调用",
                    'Click "Start" to begin a gRPC stream',
                  )}
                />
              </View>
            }
          >
            <If
              when={unaryRes()}
              else={
                <View class="flex-1 bg-card border border-border rounded-md items-center justify-center p-4">
                  <Text class="text-xs text-muted-foreground">
                    {props.tab().error ||
                      tr(
                        "点击「调用」发送 gRPC 请求",
                        'Click "Invoke" to send a gRPC request',
                      )}
                  </Text>
                </View>
              }
            >
              {(res) => (
                <View class="flex-1 flex-col gap-1.5 overflow-hidden">
                  <View class="flex-row items-center justify-between px-2.5 py-1 rounded bg-card border border-border">
                    <Text
                      class={
                        res().statusCode === 0
                          ? "text-xs font-bold font-mono text-emerald-500"
                          : "text-xs font-bold font-mono text-destructive"
                      }
                    >
                      grpc-status: {res().statusCode} ({res().statusText})
                    </Text>
                    <Text class="text-xs font-mono text-muted-foreground">
                      {((res().timing?.totalUs ?? 0) / 1000).toFixed(1)}ms · {res().remoteAddr}
                    </Text>
                  </View>
                  <SmartCodeEditor
                    value={() => res().body ?? "{}"}
                    language={() => "json"}
                    readOnly={true}
                    toolbarLabel={`gRPC Response (${selectedMethod()?.outputType || "Protobuf -> JSON"})`}
                  />
                </View>
              )}
            </If>
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
