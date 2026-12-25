import { computed, List, signal, Text, token, View } from "nsh";
import { Button, Input, Popover } from "nsh/base";
import { EngineApi, type GrpcMethodInfo, type GrpcServiceInfo } from "wiredeck-native";
import { tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import { discoverGrpcForTab, grpcMethodForTab, project, updateTabDraft, type OpenTab } from "../state/store";

function callLabel(type?: string) {
  switch (type) {
    case "server_streaming": return tr("服务端流", "Server stream");
    case "client_streaming": return tr("客户端流", "Client stream");
    case "bidi_streaming": return tr("双向流", "Bidi stream");
    default: return "Unary";
  }
}

type Row = { key: string; service: GrpcServiceInfo; method?: GrpcMethodInfo };

function methodRows(services: GrpcServiceInfo[], query: string, local: boolean) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  const rows: Row[] = [];
  for (const service of services) {
    const prefix = [service.fullName, service.docComment, local ? service.fileName : ""].join(" ");
    let first = true;
    for (const method of service.methods ?? []) {
      const key = service.fullName + "/" + method.name;
      const text = [prefix, key, method.inputType, method.outputType, method.docComment,
        method.callType, callLabel(method.callType)].join(" ").toLowerCase();
      if (!terms.every(term => text.includes(term))) continue;
      if (first) rows.push({ key: service.fullName!, service });
      rows.push({ key, service, method });
      first = false;
    }
  }
  return rows;
}

export function GrpcMethodPicker(props: { tab: () => OpenTab; disabled: boolean; compact: boolean }) {
  const ep = () => props.tab().endpoint;
  const local = () => ep().grpcSchemaMode !== "reflection";
  const discovery = () => props.tab().grpcDiscovery;
  const selected = computed(() => grpcMethodForTab(props.tab()));
  const hasPresetRpc = () => Boolean(ep().grpcService && ep().grpcMethod);
  const file = () => ep().grpcProtoFile || "";
  const fileLabel = () => file() || (project() ? tr("全部项目文件", "All project files") : tr("选择 .proto 文件", "Choose .proto file"));
  const open = signal(false);
  const picking = signal(false);
  const query = signal("");
  const files = signal<string[]>([]);
  const fileError = signal("");
  const listing = signal(false);
  const rows = computed(() => methodRows(props.tab().grpcServices, query(), local()));
  const rowsHeight = computed(() => {
    const height = rows().reduce((sum, row) => sum + (row.method ? (row.method.docComment ? 73 : 55) : 32), 0);
    return Math.min(288, Math.max(56, height + 4));
  });
  const filteredFiles = computed(() => files().filter(f => f.toLowerCase().includes(query().trim().toLowerCase())));
  let listingId = 0;

  async function showFiles() {
    const id = ++listingId;
    const p = project();
    query.set("");
    fileError.set("");
    picking.set(true);
    listing.set(true);
    try {
      const paths = p?.rootPath ? await EngineApi.listGrpcProtoFiles(p.rootPath, p.protoDirs ?? []) : [];
      if (id === listingId) files.set(paths);
    } catch (err) {
      if (id === listingId) fileError.set(String(err));
    } finally {
      if (id === listingId) listing.set(false);
    }
  }

  function chooseFile(path: string) {
    picking.set(false);
    query.set("");
    fileError.set("");
    const id = props.tab().id;
    if (path !== file()) updateTabDraft(id, e => ({ ...e, grpcProtoFile: path }));
    void discoverGrpcForTab(id);
  }

  async function browse() {
    const id = props.tab().id;
    try {
      const path = await EngineApi.pickGrpcProtoFile(project()?.rootPath ?? "");
      if (path && id === props.tab().id && local()) {
        open.set(true);
        chooseFile(path);
      }
    } catch (err) {
      fileError.set(String(err));
    }
  }

  function chooseMethod(row: Row) {
    const m = row.method;
    if (!m || props.disabled) return;
    open.set(false);
    if (ep().grpcService === row.service.fullName && ep().grpcMethod === m.name && ep().grpcCallType === m.callType) return;
    const sample = selected()?.sampleJson;
    updateTabDraft(props.tab().id, e => ({
      ...e,
      grpcService: row.service.fullName,
      grpcMethod: m.name,
      grpcCallType: m.callType,
      // An explicit server address is independent of the RPC path.
      path: e.path && !e.path.startsWith("/") && !e.path.endsWith(".proto") ? e.path : "/" + row.key,
      body: !e.body?.trim() || /^\{\s*\}$/.test(e.body) || e.body === sample ? m.sampleJson || "{}" : e.body,
    }));
  }

  function toggle(next: boolean) {
    open.set(next && !props.disabled);
    if (!open()) return;
    query.set("");
    picking.set(false);
    fileError.set("");
    if (local() && !file() && !project()) void showFiles();
    else if (!discovery() || discovery()?.error) void discoverGrpcForTab(props.tab().id);
  }

  return (
    <Popover open={open()} onOpenChange={e => toggle(e.open)} placement="bottom" align="start" offset={6}
      class="flex-1 min-w-0" popupClass="bg-popover border border-border rounded-xl shadow-xl"
      trigger={
        <View testID="grpc-method-picker" accessibilityLabel={tr("选择服务和方法", "Select service and method")}
          class="h-8 flex-row items-center gap-1.5 px-2.5 min-w-0 rounded-md border border-input bg-card hover:border-primary/60">
          <If when={!!selected() || hasPresetRpc()} else={
            <Text class={discovery()?.error ? "flex-1 text-xs text-destructive line-clamp-1" : "flex-1 text-xs text-muted-foreground line-clamp-1"}>
              {discovery()?.pending ? tr("正在加载方法…", "Loading methods…")
                : discovery()?.error ? tr("加载失败，点击重试", "Load failed · Retry")
                : tr("选择服务 / 方法", "Select service / method")}
            </Text>
          }>
            <If when={!props.compact}>
              <Text class="text-xs font-mono text-muted-foreground shrink min-w-0 max-w-[48%] line-clamp-1" style={{ textOverflow: "ellipsis-start" }}>
                {ep().grpcService}
              </Text>
              <Text class="text-xs text-muted-foreground">/</Text>
            </If>
            <Text class="text-xs font-mono font-semibold text-foreground flex-1 min-w-0 line-clamp-1">{ep().grpcMethod}</Text>
            <If when={!props.compact}>
              <If when={!selected() && !!discovery()?.pending} else={
                <If when={!selected() && !!discovery()?.error} else={
                  <Text class="text-[10px] font-medium text-primary bg-primary/10 px-1.5 py-0.5 rounded shrink-0">
                    {callLabel(selected()?.callType || ep().grpcCallType)}
                  </Text>
                }>
                  <Text class="text-[10px] font-medium text-destructive bg-destructive/10 px-1.5 py-0.5 rounded shrink-0">
                    {tr("重试", "Retry")}
                  </Text>
                </If>
              }>
                <Text class="text-[10px] font-medium text-muted-foreground bg-muted px-1.5 py-0.5 rounded shrink-0">
                  {tr("加载中…", "Loading…")}
                </Text>
              </If>
            </If>
          </If>
          <TitleIcon name="chevron" size={13} />
        </View>
      }>
      <View testID="grpc-method-popup" class="w-[460px] max-w-full p-2 gap-1.5">
        <View class="flex-row items-center gap-1.5">
          <View class="flex-1 min-w-0 flex-row items-center h-8 px-2 gap-2 rounded-md border border-input bg-background">
            <TitleIcon name="search" size={14} />
            <Input testID="grpc-search" value={query()} onChange={e => query.set(e.value)}
              placeholder={picking() ? tr("搜索 Proto 文件", "Search Proto files") : tr("搜索服务、方法、消息类型或说明", "Search services, methods, types or docs")}
              onSubmit={() => {
                if (picking() && filteredFiles().length === 1) chooseFile(filteredFiles()[0]);
                else if (!picking() && rows().length === 2) chooseMethod(rows()[1]);
              }}
              class="flex-1 min-w-0 h-7 text-xs text-foreground" />
            <If when={!!query()}>
              <Button testID="grpc-clear" onPress={() => query.set("")} class="p-1 rounded hover:bg-accent"><TitleIcon name="close" size={12} /></Button>
            </If>
          </View>
          <Button testID="grpc-reload" disabled={picking() ? listing() : discovery()?.pending}
            onPress={() => picking() ? void showFiles() : void discoverGrpcForTab(props.tab().id)}
            class="h-8 flex-row items-center gap-1 px-2 rounded-md hover:bg-accent disabled:opacity-50">
            <TitleIcon name="reload" size={14} />
            <Text class="text-xs text-popover-foreground">{tr("刷新", "Refresh")}</Text>
          </Button>
        </View>
        <If when={local()}>
          <View class="flex-row items-center gap-1.5">
            <Button testID="grpc-proto-switch" onPress={() => {
              if (!picking()) void showFiles();
              else { picking.set(false); query.set(""); }
            }} class="flex-1 min-w-0 flex-row items-center gap-1.5 h-8 px-2 rounded-md bg-muted/60 hover:bg-accent">
              <TitleIcon name={picking() ? "chevronUp" : "fileText"} size={14} />
              <Text class="flex-1 min-w-0 text-xs font-mono text-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
                {picking() ? tr("返回方法列表", "Back to methods") : fileLabel()}
              </Text>
              <If when={!picking()}><TitleIcon name="chevronRight" size={13} /></If>
            </Button>
            <Button testID="grpc-proto-browse" onPress={() => void browse()} class="flex-row items-center gap-1 h-8 px-2 rounded-md hover:bg-accent">
              <TitleIcon name="folderOpen" size={14} />
              <Text class="text-xs text-primary">{tr("浏览…", "Browse…")}</Text>
            </Button>
          </View>
        </If>
        <If when={!!fileError()}><Text class="text-xs text-destructive p-1">{fileError()}</Text></If>
        <If when={picking()}>
          <If when={!!project() && !query()}>
            <Button testID="grpc-proto-all" onPress={() => chooseFile("")} class="h-8 flex-row items-center px-2 gap-2 rounded hover:bg-accent">
              <TitleIcon name="layers" size={14} />
              <Text class="text-xs text-foreground flex-1">{tr("全部项目文件", "All project files")}</Text>
              <If when={!file()}><TitleIcon name="check" size={14} color={token("primary")} /></If>
            </Button>
          </If>
          <List each={filteredFiles()} keyExtractor={f => f} style={{ height: Math.max(56, Math.min(224, filteredFiles().length * 32)) }}
            empty={<Text class="text-xs text-center text-muted-foreground p-4">{listing() ? tr("正在读取…", "Loading…") : tr("没有匹配的文件，可从本机浏览", "No matching files. Browse local files instead.")}</Text>}>
            {f => (
              <Button testID={`grpc-file-${f()}`} onPress={() => chooseFile(f())} class="h-8 flex-row items-center gap-2 px-2 rounded hover:bg-accent">
                <TitleIcon name="fileText" size={14} />
                <Text class="text-xs font-mono text-foreground flex-1 min-w-0 line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>{f()}</Text>
                <If when={file() === f()}><TitleIcon name="check" size={14} color={token("primary")} /></If>
              </Button>
            )}
          </List>
        </If>
        <If when={!picking()}>
          <If when={!!discovery()?.error}><Text testID="grpc-discovery-error" class="p-2 text-xs text-destructive line-clamp-3">{discovery()?.error}</Text></If>
          <List each={rows()} keyExtractor={r => r.key} style={{ height: rowsHeight() }}
            empty={<Text class="text-xs text-center text-muted-foreground p-4">
              {discovery()?.pending ? tr("正在加载方法…", "Loading methods…") : discovery()?.error ? tr("检查来源后刷新", "Check the source and refresh")
                : query() ? tr("没有匹配的方法", "No matching methods") : tr("未发现可调用的方法", "No methods found")}
            </Text>}>
            {row => (
              <If when={!!row().method} else={
                <View class="flex-row items-center h-8 px-2 gap-2 border-b border-border/60">
                  <Text class="flex-1 min-w-0 text-xs font-semibold text-foreground line-clamp-1">{row().service.fullName}</Text>
                  <If when={local() && file() !== row().service.fileName}>
                    <Text class="max-w-[45%] text-[10px] font-mono text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-start" }}>{row().service.fileName}</Text>
                  </If>
                </View>
              }>
                <Button testID={`grpc-rpc-${row().key}`} onPress={() => chooseMethod(row())}
                  class={`p-2 my-0.5 rounded-md gap-1 hover:bg-accent ${row().service.fullName === ep().grpcService && row().method?.name === ep().grpcMethod ? "bg-primary/10" : ""}`}>
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs font-mono font-semibold text-foreground line-clamp-1 flex-1 min-w-0">{row().method?.name}</Text>
                    <Text class="text-[10px] font-medium text-primary">{callLabel(row().method?.callType)}</Text>
                    <If when={row().service.fullName === ep().grpcService && row().method?.name === ep().grpcMethod}>
                      <TitleIcon name="check" size={14} color={token("primary")} />
                    </If>
                  </View>
                  <Text class="text-[11px] text-muted-foreground font-mono line-clamp-1">{row().method?.inputType} → {row().method?.outputType}</Text>
                  <If when={!!row().method?.docComment}>
                    <Text class="text-[11px] text-muted-foreground line-clamp-1">{row().method?.docComment}</Text>
                  </If>
                </Button>
              </If>
            )}
          </List>
        </If>
      </View>
    </Popover>
  );
}
