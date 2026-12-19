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
  Select,
  Tab,
  Tabs,
} from "nsh/base";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { UnifiedKvTable } from "../editors/UnifiedKvTable";
import { FrameTimeline } from "../inspectors/FrameTimeline";
import {
  activeEnvironment,
  discoverGrpcForTab,
  halfCloseGrpcStream,
  type OpenTab,
  sendGrpcUnaryForTab,
  sendStreamMessage,
  startStreamForTab,
  stopStream,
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
  const isUnary = computed(() => (props.tab().endpoint.grpcCallType || "unary") === "unary");
  const isStreamingActive = computed(
    () => st()?.status === "active" || st()?.status === "connecting",
  );

  const selectedService = computed(() => {
    const list = props.tab().grpcServices;
    return (
      list.find((s) => s.fullName === props.tab().endpoint.grpcService) ?? list[0] ?? null
    );
  });

  const selectedMethod = computed(() => {
    const svc = selectedService();
    if (!svc) return null;
    return (
      (svc.methods ?? []).find((m) => m.name === props.tab().endpoint.grpcMethod) ??
      svc.methods?.[0] ??
      null
    );
  });

  const serviceOptions = computed(() =>
    Object.entries(activeEnvironment()?.services ?? {}).map(([k, u]) => ({
      value: k,
      title: `${k} (${u})`,
    })),
  );

  return (
    <View class="flex-1 flex-col gap-2 overflow-hidden">
      {/* Top gRPC Target & Discovery Bar */}
      <View class="flex-row items-center gap-1.5">
        <View class="h-8 px-2.5 rounded bg-cyan-500/15 border border-cyan-500/40 items-center justify-center">
          <Text class="text-xs font-bold font-mono text-cyan-400">gRPC</Text>
        </View>

        <Select
          value={props.tab().endpoint.grpcSchemaMode || "proto_file"}
          items={[
            { value: "proto_file", title: "Proto 文件 (protox)" },
            { value: "reflection", title: "Server Reflection" },
          ]}
          onChange={(e) => {
            if (e.value) {
              updateTabDraft(props.tab().id, (ep) => ({
                ...ep,
                grpcSchemaMode: e.value ?? "proto_file",
              }));
            }
          }}
          trigger={
            <View class="h-8 px-2 flex-row items-center gap-1 rounded bg-card border border-border">
              <Text class="text-[11px] font-mono text-foreground">
                {props.tab().endpoint.grpcSchemaMode === "reflection" ? "Reflection" : ".proto"} ▾
              </Text>
            </View>
          }
          popupClass="bg-popover border border-border rounded-md shadow-md py-1"
          itemClass="px-2.5 py-1.5 text-xs text-popover-foreground focus:bg-accent"
        />

        <If when={serviceOptions().length > 0}>
          <Select
            value={props.tab().endpoint.service || "order_grpc"}
            items={serviceOptions()}
            onChange={(e) => {
              if (e.value) updateTabDraft(props.tab().id, (ep) => ({ ...ep, service: e.value ?? "" }));
            }}
            trigger={
              <View class="h-8 px-2 flex-row items-center gap-1 rounded bg-secondary border border-border">
                <Text class="text-[11px] font-mono text-secondary-foreground">
                  {props.tab().endpoint.service || "order_grpc"} ▾
                </Text>
              </View>
            }
            popupClass="bg-popover border border-border rounded-md shadow-md py-1"
            itemClass="px-2.5 py-1.5 text-xs font-mono text-popover-foreground focus:bg-accent"
          />
        </If>

        <Input
          value={props.tab().endpoint.grpcProtoFile ?? ""}
          placeholder="order/v1/order.proto"
          onChange={(e) =>
            updateTabDraft(props.tab().id, (ep) => ({ ...ep, grpcProtoFile: e.value }))
          }
          class="flex-1 h-8 px-2 text-xs font-mono bg-card text-foreground border border-border rounded"
        />

        <Button
          onPress={() => void discoverGrpcForTab(props.tab().id)}
          class="h-8 px-2.5 rounded bg-secondary border border-border items-center justify-center"
        >
          <Text class="text-xs text-secondary-foreground">解析 / 反射</Text>
        </Button>

        <Button
          testID="grpc-invoke-btn"
          onPress={() => {
            if (isUnary()) {
              void sendGrpcUnaryForTab(props.tab().id);
            } else if (isStreamingActive()) {
              stopStream(props.tab().id);
            } else {
              void startStreamForTab(props.tab().id);
            }
          }}
          class={
            isStreamingActive()
              ? "h-8 px-4 rounded bg-destructive items-center justify-center"
              : "h-8 px-4 rounded bg-primary items-center justify-center"
          }
        >
          <Text class="text-xs font-semibold text-primary-foreground">
            {isUnary() ? "调用 Unary ⌘↩" : isStreamingActive() ? "结束流" : "启动流 ⌘↩"}
          </Text>
        </Button>
      </View>

      {/* Discovered Service & Method Picker */}
      <View class="flex-row items-center gap-2 px-2 py-1 rounded bg-muted/40 border border-border/60">
        <Select
          value={props.tab().endpoint.grpcService || null}
          placeholder="选择 Service"
          items={props.tab().grpcServices.map((s) => ({
            value: s.fullName ?? "",
            title: s.fullName ?? "",
          }))}
          onChange={(e) => {
            if (!e.value) return;
            const svc = props.tab().grpcServices.find((s) => s.fullName === e.value);
            const firstM = svc?.methods?.[0];
            updateTabDraft(props.tab().id, (ep) => ({
              ...ep,
              grpcService: e.value ?? "",
              grpcMethod: firstM?.name ?? ep.grpcMethod,
              grpcCallType: firstM?.callType ?? ep.grpcCallType,
            }));
          }}
          trigger={
            <View class="h-7 px-2 flex-row items-center gap-1 rounded bg-card border border-border">
              <Text class="text-[11px] font-mono text-foreground">
                {props.tab().endpoint.grpcService || "未选择 Service"} ▾
              </Text>
            </View>
          }
          popupClass="bg-popover border border-border rounded-md shadow-md py-1 min-w-56"
          itemClass="px-2.5 py-1 text-xs font-mono text-popover-foreground focus:bg-accent"
        />

        <Text class="text-xs text-muted-foreground">/</Text>

        <Select
          value={props.tab().endpoint.grpcMethod || null}
          placeholder="选择 Method"
          items={(selectedService()?.methods ?? []).map((m) => ({
            value: m.name ?? "",
            title: `${m.name} (${m.callType})`,
          }))}
          onChange={(e) => {
            if (!e.value) return;
            const m = (selectedService()?.methods ?? []).find((x) => x.name === e.value);
            updateTabDraft(props.tab().id, (ep) => ({
              ...ep,
              grpcMethod: e.value ?? "",
              grpcCallType: m?.callType ?? "unary",
              body: m?.sampleJson && !ep.body?.trim() ? m.sampleJson : ep.body,
            }));
          }}
          trigger={
            <View class="h-7 px-2 flex-row items-center gap-1 rounded bg-card border border-border">
              <Text class="text-[11px] font-mono text-primary font-semibold">
                {props.tab().endpoint.grpcMethod || "未选择 Method"} ▾
              </Text>
            </View>
          }
          popupClass="bg-popover border border-border rounded-md shadow-md py-1 min-w-56"
          itemClass="px-2.5 py-1 text-xs font-mono text-popover-foreground focus:bg-accent"
        />

        <View class="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30">
          <Text class="text-[10px] font-mono text-cyan-400">
            {props.tab().endpoint.grpcCallType || "unary"}
          </Text>
        </View>

        <If when={Boolean(selectedMethod()?.sampleJson)}>
          <Button
            onPress={() =>
              updateTabDraft(props.tab().id, (ep) => ({
                ...ep,
                body: selectedMethod()?.sampleJson ?? "{}",
              }))
            }
            class="px-2 py-0.5 rounded bg-secondary border border-border"
          >
            <Text class="text-[10px] text-secondary-foreground">生成 Proto 示例 JSON</Text>
          </Button>
        </If>

        <If when={props.showDocMeta() && Boolean(selectedMethod()?.docComment)}>
          <Text class="text-[11px] text-muted-foreground flex-1 line-clamp-1">
            📖 {selectedMethod()?.docComment}
          </Text>
        </If>
      </View>

      {/* Request Message / Metadata + Response */}
      <ResizablePanelGroup
        axis="vertical"
        class="flex-1"
        handleClass="bg-border group-hover:bg-primary"
      >
        <ResizablePanel size={250} minSize={130} class="flex-1 flex-col gap-1.5 pb-1.5">
          <View class="flex-row items-center justify-between border-b border-border pb-1">
            <Tabs orientation="horizontal" class="flex-row gap-1">
              <Tab
                selected={reqTab() === "message"}
                onPress={() => reqTab.set("message")}
                class="px-2.5 py-0.5 rounded selected:bg-primary/15"
              >
                <Text class="text-xs text-foreground">
                  Message JSON ({selectedMethod()?.inputType || "Protobuf"})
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

            <If when={!isUnary() && isStreamingActive()}>
              <View class="flex-row gap-1.5">
                <Button
                  onPress={() =>
                    void sendStreamMessage(props.tab().id, props.tab().endpoint.body ?? "{}")
                  }
                  class="px-2 py-0.5 rounded bg-primary"
                >
                  <Text class="text-[10px] text-primary-foreground">↗ 发送流消息</Text>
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
              value={() => props.tab().endpoint.body ?? "{}"}
              language={() => "json"}
              schemaFields={() => selectedMethod()?.inputFields ?? []}
              toolbarLabel="JSON 请求体 (Rust prost-reflect 实时转码为 Protobuf Wire 帧)"
              onChange={(val) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, body: val }))}
            />
          </If>

          <If when={reqTab() === "metadata"}>
            <UnifiedKvTable
              rows={() => props.tab().endpoint.headers ?? []}
              showDocMeta={props.showDocMeta}
              keyPlaceholder="authorization"
              emptyLabel="无 gRPC Initial Metadata"
              onChange={(rows, isSpec) =>
                updateTabDraft(props.tab().id, (ep) => ({ ...ep, headers: rows }), isSpec)
              }
            />
          </If>
        </ResizablePanel>

        <ResizablePanel size={310} minSize={150} class="flex-1 flex-col gap-1.5 pt-1.5">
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
                  emptyText="点击「启动流 ⌘↩」订阅 gRPC 服务端/双向 Protobuf 消息流"
                />
              </View>
            }
          >
            <If
              when={unaryRes()}
              else={
                <View class="flex-1 bg-card border border-border rounded-md items-center justify-center p-4">
                  <Text class="text-xs text-muted-foreground">
                    {props.tab().error || "点击「调用 Unary ⌘↩」通过 HTTP/2 动态调用 gRPC 方法"}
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
