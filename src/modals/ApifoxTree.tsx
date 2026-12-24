import { computed, List, signal, Text, View, type Signal } from "nsh";
import { Button, Checkbox, Input } from "nsh/base";
import { exportRows, selection, toggleRow, type Index } from "../apifox/selection";
import { tr } from "../i18n";
import { ProtocolBadge, protocolBadgeStyle } from "../shell/Sidebar";
import { TitleIcon } from "../shell/TitleIcon";

export function ApifoxTree(props: {
  index: Index;
  keys: Signal<Set<string>>;
  selected: () => ReturnType<typeof selection>;
  hasDataset: boolean;
}) {
  const query = signal("");
  const collapsed = signal(new Set(["models", ...props.index.endpoints.map(e => e.relPath!)]));
  const expandedSearch = signal(new Set<string>());
  const folds = () => query().trim() ? expandedSearch : collapsed;
  const rows = computed(() => exportRows(props.index, query(), folds()(), props.hasDataset));
  const toggle = (id: string) => {
    const next = new Set(folds()());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    folds().set(next);
  };
  const excluded = (props.index.project.endpoints?.length || 0) - props.index.endpoints.length;

  return (
    <View testID="apifox-tree" class="flex-1 min-w-0 min-h-0 px-3 pt-3 border-r border-border">
      <View class="flex-row items-center gap-2 mb-2">
        <Text class="text-sm font-semibold text-foreground">{tr("导出范围", "Export scope")}</Text>
        <View class="flex-1" />
        <TitleIcon name="folder" size={14} />
        <Text class="text-xs text-muted-foreground line-clamp-1 max-w-[60%]">{props.index.project.name}</Text>
      </View>
      <View class="flex-row items-center gap-2 h-8 px-2 rounded-md bg-card border border-input mb-1.5">
        <TitleIcon name="search" size={14} />
        <Input testID="apifox-search" value={query()} placeholder={tr("搜索接口、目录、路径或模型", "Search endpoints, folders, paths or models")}
          onChange={e => { query.set(e.value); expandedSearch.set(new Set()); }} class="flex-1 min-w-0 h-7 text-xs text-foreground" />
        <If when={!!query()}>
          <Button testID="apifox-clear" onPress={() => query.set("")} class="p-1 hover:bg-accent rounded">
            <TitleIcon name="close" size={13} />
          </Button>
        </If>
      </View>
      <List each={rows()} keyExtractor={r => r.id} class="flex-1 min-h-0"
        empty={<Text class="text-xs p-5 text-center text-muted-foreground">{tr("没有匹配的内容", "No matching items")}</Text>}>
        {(row) => {
          const count = () => row().items.filter(id => props.keys().has(id) || props.selected().required.has(id)).length;
          const locked = () => row().items.every(id => props.selected().locked.has(id) ||
            (props.selected().required.has(id) && !props.keys().has(id)));
          const full = () => count() === row().items.length;
          const group = () => row().kind === "group" || row().kind === "folder";
          const badge = () => protocolBadgeStyle(row().ep?.kind, row().ep?.method);
          const toggleCheck = (checked: boolean) => {
            if (!locked()) props.keys.set(toggleRow(props.index, props.keys(), row(), checked));
          };
          return (
            <View class={row().kind === "group" ? "flex-row items-center h-9 border-b border-border/50" : "flex-row items-center h-8 rounded hover:bg-accent/50"}
              style={{ paddingLeft: Math.min(6, row().depth) * 13 }}>
              <If when={row().expandable} else={<View class="w-5 shrink-0" />}>
                <Button testID={`apifox-expand-${row().id}`} onPress={() => toggle(row().id)}
                  accessibilityLabel={row().name} class="w-5 h-7 shrink-0 items-center justify-center rounded hover:bg-accent">
                  <TitleIcon name={folds()().has(row().id) ? "chevronRight" : "chevron"} size={13} />
                </Button>
              </If>
              <Checkbox testID={`apifox-check-${row().id}`} accessibilityLabel={row().name} disabled={locked()}
                checked={full()} indeterminate={count() > 0 && !full()} onChange={e => toggleCheck(e.checked)}
                class="h-7 w-5 shrink-0 justify-center items-center disabled:opacity-60"
                indicatorClass="size-3.5 rounded border border-input bg-card items-center justify-center checked:bg-primary checked:border-primary indeterminate:bg-primary indeterminate:border-primary"
                indicator={<Text class="text-[10px] font-bold text-primary-foreground">{full() ? "✓" : count() ? "−" : ""}</Text>} />
              <Button class="flex-1 min-w-0 flex-row items-center h-7 pl-1 pr-1.5 gap-1.5" onPress={() => toggleCheck(!full())}>
                <If when={row().ep} else={
                  <TitleIcon size={14} name={row().kind === "folder" ? "folder" : row().kind === "case" ? "play"
                    : row().id === "endpoints" ? "network" : row().kind === "dataset" ? "layers" : "box"} />
                }>
                  <ProtocolBadge label={badge().label} color={badge().color} />
                </If>
                <Text class={group() ? "flex-1 text-xs font-semibold text-foreground line-clamp-1" : "max-w-[65%] text-xs text-foreground line-clamp-1"}>
                  {row().name}
                </Text>
                <If when={group()} else={
                  <Text class="flex-1 min-w-0 text-[11px] font-mono text-right text-muted-foreground line-clamp-1">
                    {row().ep?.path || (locked() ? tr("引用 · 必选", "Required") : row().kind === "case" ? tr("调试用例", "Case") : "")}
                  </Text>
                }>
                  <Text class="text-[11px] text-muted-foreground">{count()} / {row().items.length}</Text>
                </If>
              </Button>
            </View>
          );
        }}
      </List>
      <If when={excluded > 0}>
        <Text class="text-[11px] text-muted-foreground py-2">
          {tr(`仅支持 HTTP 和 SSE，已排除 ${excluded} 个其他协议接口`, `HTTP and SSE only · ${excluded} other endpoints excluded`)}
        </Text>
      </If>
    </View>
  );
}
