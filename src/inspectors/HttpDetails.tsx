import { Scroll, Text, View } from "nsh";
import type { UnaryResult } from "wiredeck-native";
import { tr } from "../i18n";

type ResponseProps = { response: () => UnaryResult };

export function ResponseHeaders(props: ResponseProps) {
  return (
    <Scroll class="flex-1 bg-card border border-border rounded-md p-2">
      <View class="gap-1">
        <Each of={props.response().headers ?? []} key="index">
          {(header) => (
            <View class="flex-row gap-2 py-0.5 border-b border-border/50">
              <Text class="w-48 text-xs font-mono font-semibold text-foreground">{header().key}</Text>
              <Text class="flex-1 text-xs font-mono text-muted-foreground">{header().value}</Text>
            </View>
          )}
        </Each>
      </View>
    </Scroll>
  );
}

export function ResponseTiming(props: ResponseProps) {
  const stages = [
    [tr("DNS 解析", "DNS Lookup"), "dnsUs", "#38bdf8"],
    [tr("TCP 握手", "TCP Handshake"), "tcpUs", "#22c55e"],
    [tr("TLS 握手", "TLS Handshake"), "tlsUs", "#a855f7"],
    [tr("TTFB 首包", "TTFB"), "ttfbUs", "#f59e0b"],
    [tr("正文下载", "Download"), "downloadUs", "#3b82f6"],
  ] as const;
  return (
    <Scroll class="flex-1 bg-card border border-border rounded-md p-3">
      <View class="gap-2">
        <Text class="text-xs font-semibold text-foreground">
          {tr("请求阶段耗时", "Request Timing Breakdown")} · {props.response().remoteAddr} · {props.response().tlsSummary}
        </Text>
        {stages.map(([label, key, color]) => {
          const duration = () => props.response().timing?.[key] ?? 0;
          const percent = () => Math.max(2, Math.min(100, Math.round(duration() * 100 / Math.max(props.response().timing?.totalUs ?? 1, 1))));
          return (
            <View class="flex-row items-center gap-2">
              <Text class="w-20 text-xs text-muted-foreground">{label}</Text>
              <View class="flex-1 h-3 rounded bg-muted overflow-hidden">
                <View style={{ width: `${percent()}%`, height: "100%", backgroundColor: color }} />
              </View>
              <Text class="w-20 text-right text-xs font-mono text-foreground">{(duration() / 1000).toFixed(2)} ms</Text>
            </View>
          );
        })}
      </View>
    </Scroll>
  );
}
