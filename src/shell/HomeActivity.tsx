import { colorScheme, computed, signal, Text, token, View } from "nsh";
import { Button, Tooltip } from "nsh/base";
import type { ProtocolKind } from "wiredeck-native";
import { tr } from "../i18n";
import {
  homeHistory,
  homeScratchpads,
  openScratchpadFromHome,
  replayFromHome,
  type OpenTab,
} from "../state/store";
import { protocolBadgeStyle } from "./Sidebar";
import { TitleIcon } from "./TitleIcon";

export function relativeTime(timestamp: number | undefined, now: number): string {
  if (!timestamp) return "";
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  if (minutes < 1) return tr("刚刚", "Just now");
  if (minutes < 60) return tr(`${minutes} 分钟前`, `${minutes}m ago`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr(`${hours} 小时前`, `${hours}h ago`);
  const days = Math.floor(hours / 24);
  if (days < 7) return tr(`${days} 天前`, `${days}d ago`);
  const date = new Date(timestamp);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

// Omit userinfo, query values and fragments from the dashboard preview.
function compactTarget(raw: string): string {
  return raw.trim().replace(/^(?:https?|wss?):\/\/(?:[^/?#]*@)?/i, "").split(/[?#]/)[0].replace(/\/+$/, "");
}

export function compactScratchTarget(tab: OpenTab): string {
  const ep = tab.endpoint;
  return compactTarget((ep.kind === "mcp" && (ep.mcpUrl || ep.mcpCommand)) || tab.resolvedUrl || ep.path || ep.name || "");
}

function ActivityRow(props: {
  id: string;
  kind?: ProtocolKind;
  method?: string;
  target: string;
  meta: string;
  environment?: string;
  status?: number;
  onOpen: () => void;
  onSend: () => void;
}) {
  const badge = computed(() => protocolBadgeStyle(props.kind, props.method));
  const success = () => props.kind === "grpc" ? props.status === 0 : (props.status ?? 0) < 400;
  const action = () => props.environment
    ? tr(`重新发送 · ${props.environment}`, `Send again · ${props.environment}`)
    : tr("重新发送", "Send again");
  return (
    <View class="group flex-row items-center rounded-lg hover:bg-muted gap-1">
      <Button
        testID={props.id}
        accessibilityLabel={tr(`查看 ${badge().label} ${props.target}`, `Open ${badge().label} ${props.target}`)}
        class="flex-1 min-w-0 h-9 flex-row items-center gap-3 rounded-lg focus-visible:bg-accent"
        onPress={props.onOpen}
      >
        <View class="w-[52px] h-[22px] rounded-md items-center justify-center shrink-0">
          <View class="absolute inset-0 rounded-md opacity-[0.12]" style={{ backgroundColor: badge().color }} />
          <Text
            class="text-[11px] font-mono font-bold"
            style={{ color: badge().color, filter: colorScheme() === "dark" ? "brightness(1.25)" : "brightness(0.72)" }}
          >
            {badge().label}
          </Text>
        </View>
        <Text class="flex-1 min-w-0 text-xs font-mono text-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
          {props.target}
        </Text>
        <If when={props.environment}>
          <Text class="text-[11px] text-muted-foreground max-w-[18%] line-clamp-1">{props.environment}</Text>
        </If>
        <If when={props.status !== undefined}>
          <Text class={`text-xs font-medium font-mono shrink-0 ${success() ? "text-primary" : "text-destructive"}`}>{props.status}</Text>
        </If>
        <Text class="text-[11px] text-muted-foreground line-clamp-1 max-w-[35%]">{props.meta}</Text>
      </Button>
      <Button
        testID={`${props.id}-send`}
        accessibilityLabel={`${action()} ${badge().label} ${props.target}`}
        onPress={props.onSend}
        tooltip={
          <Tooltip placement="top" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
            <Text class="text-xs text-popover-foreground">{action()}</Text>
          </Tooltip>
        }
        class="size-7 rounded-md hover:bg-accent focus-visible:bg-accent items-center justify-center shrink-0"
      >
        <TitleIcon name="play" size={14} color={token("primary")} />
      </Button>
    </View>
  );
}

export function HomeActivity(props: { now: number }) {
  const selected = signal<"history" | "scratchpads" | null>(null);
  const showTabs = computed(() => selected() ? selected() === "scratchpads" : !homeHistory().length && !!homeScratchpads().length);
  return (
    <View testID="home-activity" class="min-w-0 p-5 gap-0.5 bg-card rounded-2xl border border-border/60" style={{ flex: 1.25 }}>
      <View class="flex-row items-center gap-2 h-6 mb-3">
        <TitleIcon name="pulse" size={18} color={token("primary")} />
        <Text class="text-[15px] font-semibold text-foreground">{tr("最近调试", "Recent Activity")}</Text>
        <View class="flex-1" />
        <View class="flex-row bg-secondary/70 p-[3px] gap-0.5 rounded-lg">
          {(["history", "scratchpads"] as const).map((mode) => {
            const active = () => (mode === "scratchpads") === showTabs();
            return (
              <Button
                testID={`home-activity-${mode}`}
                selected={active()}
                onPress={() => selected.set(mode)}
                class={`rounded-md px-2.5 h-6 items-center justify-center focus-visible:bg-accent ${active() ? "bg-card shadow-sm" : "hover:bg-card/60"}`}
              >
                <Text class={`text-xs font-medium ${active() ? "text-foreground" : "text-muted-foreground"}`}>
                  {mode === "history" ? tr("请求记录", "History") : tr(`速调标签 ${homeScratchpads().length}`, `Scratchpads ${homeScratchpads().length}`)}
                </Text>
              </Button>
            );
          })}
        </View>
      </View>
      <If when={showTabs()} else={
        <Each of={homeHistory()} key={(h) => h.id ?? ""}>
          {(entry, i) => (
            <ActivityRow
              id={`home-history-${i()}`}
              kind={entry().protocol}
              method={entry().methodOrRpc}
              target={compactTarget(entry().targetUrl ?? "") || entry().methodOrRpc || ""}
              status={entry().statusCode}
              environment={entry().projectId ? entry().envName : undefined}
              meta={`${entry().durationMs ?? 0} ms  ·  ${relativeTime(entry().createdAt, props.now)}`}
              onOpen={() => void replayFromHome(entry())}
              onSend={() => void replayFromHome(entry(), true)}
            />
          )}
        </Each>
      }>
        <Each of={homeScratchpads().slice(0, 4)} key={(item) => item.tab.id}>
          {(item, i) => (
            <ActivityRow
              id={`home-scratchpad-${i()}`}
              kind={item().tab.endpoint.kind}
              method={item().tab.endpoint.method}
              target={compactScratchTarget(item().tab)}
              meta={item().projectName || tr("速调", "Scratchpad")}
              onOpen={() => openScratchpadFromHome(item().tab.id, item().workspace)}
              onSend={() => openScratchpadFromHome(item().tab.id, item().workspace, true)}
            />
          )}
        </Each>
      </If>
      <If when={showTabs() ? !homeScratchpads().length : !homeHistory().length}>
        <View class="flex-1 min-h-[126px] items-center justify-center gap-2">
          <View class="size-10 bg-secondary/70 rounded-full items-center justify-center">
            <TitleIcon name={showTabs() ? "quick" : "pulse"} size={20} />
          </View>
          <Text class="text-[13px] font-medium text-foreground">
            {showTabs() ? tr("暂无速调标签", "No open scratchpads") : tr("暂无调试记录", "No recent requests")}
          </Text>
          <Text class="text-xs text-muted-foreground">
            {showTabs() ? tr("点击上方协议卡片新建速调标签", "Choose a protocol above to start a scratchpad") : tr("从上方发送请求，在这里查看结果或重新发送", "Send a request above to see it here and replay it")}
          </Text>
        </View>
      </If>
    </View>
  );
}
