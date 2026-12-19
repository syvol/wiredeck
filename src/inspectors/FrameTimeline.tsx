//! Reusable virtualized `<DataTable>` stream frame timeline + payload decoder
//! shared across WebSocket, AI SSE Raw Events, MCP JSON-RPC, and gRPC Streaming.

import { computed, signal, Text, View } from "nsh";
import { Button, DataTable, Input, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import type { WireFrame } from "wiredeck-native";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";

export interface FrameTimelineProps {
  frames: () => WireFrame[];
  emptyText?: string;
}

function toHexDump(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const slice = bytes.slice(i, i + 16);
    const hex = Array.from(slice)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(" ");
    const ascii = Array.from(slice)
      .map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : "."))
      .join("");
    lines.push(`${i.toString(16).padStart(4, "0")}  ${hex.padEnd(48, " ")}  ${ascii}`);
  }
  return lines.join("\n");
}

export function FrameTimeline(props: FrameTimelineProps) {
  const filterText = signal("");
  const selectedIdx = signal<number>(0);
  const formatMode = signal<"json" | "text" | "hex" | "base64">("json");

  const filtered = computed<WireFrame[]>(() => {
    const q = filterText().trim().toLowerCase();
    const all = props.frames();
    if (!q) return all;
    return all.filter(
      (f) =>
        (f.summary ?? "").toLowerCase().includes(q) ||
        (f.channel ?? "").toLowerCase().includes(q) ||
        (f.matchedEvent ?? "").toLowerCase().includes(q),
    );
  });

  const tableRows = computed(() =>
    filtered().map((f) => ({
      seq: `#${f.seq ?? 0}`,
      dir:
        f.direction === "outgoing"
          ? "↗ 发送"
          : f.direction === "incoming"
            ? "↙ 接收"
            : "• 系统",
      channel: f.matchedEvent ? `${f.channel} (${f.matchedEvent})` : (f.channel ?? ""),
      delta: `+${((f.deltaUs ?? 0) / 1000).toFixed(1)}ms`,
      size: `${f.sizeBytes ?? 0}B`,
      summary: f.summary ?? "",
    })),
  );

  const selectedFrame = computed<WireFrame | null>(() => {
    const list = filtered();
    if (list.length === 0) return null;
    const idx = Math.min(selectedIdx(), list.length - 1);
    return list[Math.max(0, idx)] ?? null;
  });

  const formattedPayload = computed<string>(() => {
    const frame = selectedFrame();
    if (!frame) return "";
    const raw = frame.payload ?? "";
    const mode = formatMode();
    if (mode === "json") {
      try {
        return JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        return raw;
      }
    }
    if (mode === "hex") return toHexDump(raw);
    if (mode === "base64") {
      try {
        return btoa(raw);
      } catch {
        return raw;
      }
    }
    return raw;
  });

  return (
    <View class="flex-1 flex-col gap-1.5 overflow-hidden">
      <View class="flex-row items-center justify-between gap-2">
        <Input
          value={filterText()}
          placeholder="过滤帧内容 / channel / 匹配事件名..."
          onChange={(e) => filterText.set(e.value)}
          class="flex-1 h-7 px-2 text-xs bg-background text-foreground border border-border rounded"
        />
        <Text class="text-[11px] font-mono text-muted-foreground">
          {filtered().length} / {props.frames().length} 帧
        </Text>
      </View>

      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1 min-h-0 border border-border rounded-md overflow-hidden"
        handleClass="bg-border group-hover:bg-primary"
      >
        <ResizablePanel size={480} minSize={240} class="flex-col min-w-0 min-h-0 overflow-hidden bg-card">
          <DataTable
            class="flex-1"
            rowHeight={28}
            headerHeight={28}
            fontSize={12}
            stripe={true}
            columns={[
              { key: "seq", title: "#", width: 52, align: "center" },
              { key: "dir", title: "方向", width: 68 },
              { key: "channel", title: "通道 / 事件", width: 148 },
              { key: "delta", title: "间隔", width: 76, align: "center" },
              { key: "summary", title: "载荷摘要", width: 260, grow: 1 },
            ]}
            data={tableRows()}
            onSelectionChange={(e) => {
              if (e.selection?.row != null) {
                selectedIdx.set(e.selection.row);
              }
            }}
            empty={
              <View class="p-6 items-center justify-center">
                <Text class="text-xs text-muted-foreground">
                  {props.emptyText ?? "等待连接或消息帧..."}
                </Text>
              </View>
            }
          />
        </ResizablePanel>

        <ResizablePanel minSize={220} class="flex-col min-w-0 min-h-0 overflow-hidden bg-card p-2 gap-1.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs font-semibold text-foreground">
              {selectedFrame()
                ? `帧 #${selectedFrame()?.seq} · ${selectedFrame()?.channel}`
                : "选择帧查看详情"}
            </Text>
            <View class="flex-row gap-1">
              {(["json", "text", "hex", "base64"] as const).map((m) => (
                <Button
                  onPress={() => formatMode.set(m)}
                  class={
                    formatMode() === m
                      ? "px-1.5 py-0.5 rounded bg-primary/20 border border-primary/50"
                      : "px-1.5 py-0.5 rounded bg-muted border border-border"
                  }
                >
                  <Text class="text-[10px] font-mono text-foreground">{m.toUpperCase()}</Text>
                </Button>
              ))}
            </View>
          </View>
          <SmartCodeEditor
            value={formattedPayload}
            language={() => (formatMode() === "json" ? "json" : "text")}
            readOnly={true}
            placeholder="选择左侧消息帧查看格式化载荷 (JSON / TEXT / HEX / BASE64)..."
            showToolbar={false}
          />
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  );
}
