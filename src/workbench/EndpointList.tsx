import { batch, computed, linkedSignal, List, signal, Text, View } from "nsh";
import { Button, Checkbox, Input } from "nsh/base";
import type { EndpointDoc, EndpointStatus } from "wiredeck-native";
import { AppSelect, type AppSelectOption } from "../editors/AppSelect";
import { tr } from "../i18n";
import { buildFolderTree, folderRows, hasSelectedAncestor, parentFolderPathOf } from "../state/folders";
import { protocolBadgeStyle } from "../shell/Sidebar";
import { TitleIcon } from "../shell/TitleIcon";
import {
  editEndpoints,
  editingEndpoints,
  openEndpointTab,
  openFolderSettingsTab,
  openNewFolderModal,
  requestFolderDeletion,
  project,
  type EndpointBatchAction,
} from "../state/store";
import { endpointStatusOptions } from "./endpointStatus";

function Check(props: {
  id: string;
  label: string;
  checked: boolean;
  partial?: boolean;
  disabled?: boolean;
  showLabel?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Checkbox
      testID={props.id}
      accessibilityLabel={props.label}
      disabled={props.disabled || editingEndpoints()}
      checked={props.checked}
      indeterminate={props.partial}
      onChange={(e) => props.onChange(e.checked)}
      class="h-7 flex-row items-center gap-1.5 shrink-0 disabled:opacity-50"
      hitSlop={4}
      indicatorClass="size-3.5 rounded border border-input bg-card items-center justify-center checked:bg-primary checked:border-primary indeterminate:bg-primary indeterminate:border-primary"
      indicator={
        <Text class="text-[10px] font-bold text-primary-foreground">
          {props.partial ? "−" : props.checked ? "✓" : ""}
        </Text>
      }
    >
      <If when={props.showLabel}>
        <Text class="text-xs text-muted-foreground">{props.label}</Text>
      </If>
    </Checkbox>
  );
}

function Dropdown(props: {
  id: string;
  label: string;
  options: AppSelectOption[];
  value?: string;
  onSelect: (value: string) => void;
}) {
  return (
    <AppSelect
      testID={props.id}
      value={props.value ?? null}
      options={props.options}
      disabled={editingEndpoints() || !props.options.length}
      onChange={(value) => { if (value !== null) props.onSelect(value); }}
      subtitleBelow={props.options.some((item) => Boolean(item.subtitle))}
      trigger={
        <View class={props.value === undefined
          ? "flex-row h-7 px-2 gap-1 items-center rounded-md hover:bg-primary/10"
          : "flex-row h-7 px-2 gap-2 items-center rounded-md bg-card border border-input hover:bg-accent/60"}>
          <Text class={props.value ? "text-xs font-medium text-primary" : "text-xs text-foreground"}>
            {props.options.find((item) => item.value === props.value)?.title ?? props.label}
          </Text>
          <TitleIcon name="chevron" size={12} />
        </View>
      }
    />
  );
}

function endpointPath(ep: EndpointDoc) {
  if (ep.kind === "mcp") return ep.mcpTransportType === "stdio" ? ep.mcpCommand : ep.mcpUrl;
  if (ep.kind === "grpc" && ep.grpcService) return `/${ep.grpcService}/${ep.grpcMethod ?? ""}`;
  return ep.path;
}

export function EndpointList(props: { endpoints: () => EndpointDoc[]; folder?: string }) {
  const query = signal("");
  const protocol = signal("");
  const status = signal("");
  const recursive = signal(true);
  const compact = signal(false);
  const statuses = computed(endpointStatusOptions);
  const statusLabel = (value?: EndpointStatus) =>
    statuses().find((s) => s.value === (value || "developing"))?.title;
  const folderNames = computed(() => new Map(
    (project()?.folders ?? []).map((f) => [f.relPath, f.name]),
  ));
  const folderLabel = (path: string) => {
    if (path === "collections") return tr("根目录", "Root");
    if (path === "mcp") return "MCP Servers";
    return folderNames().get(path) || path.split("/").pop() || path;
  };
  const managing = signal(false);
  const emptyOnly = linkedSignal(() => {
    managing();
    return false;
  });
  const canManage = () => !props.folder || props.folder === "collections" || props.folder.startsWith("collections/");
  const searchText = computed(() => query().trim().toLowerCase());
  const matchesFolder = (path: string, q: string) => {
    if (path.toLowerCase().includes(q)) return true;
    for (let dir = path; dir; dir = parentFolderPathOf(dir)) {
      if (folderLabel(dir).toLowerCase().includes(q)) return true;
    }
    return false;
  };
  const visible = computed(() => {
    if (managing()) return props.endpoints();
    const q = searchText();
    const kind = protocol();
    const state = status();
    return props.endpoints().filter((ep) => {
      if (props.folder && !recursive() && ep.folderPath !== props.folder) return false;
      if (kind && (ep.kind || "http") !== kind) return false;
      if (state && (ep.status || "developing") !== state) return false;
      return !q || matchesFolder(ep.folderPath ?? "", q) ||
        [ep.name, ep.method, ep.kind, endpointPath(ep), ep.relPath, ep.service, ...(ep.tags ?? [])]
          .join(" ").toLowerCase().includes(q);
    });
  });
  const tree = computed(() => buildFolderTree(
    project()?.folders ?? [], visible(), props.folder,
    (path) => managing() || (recursive() && !protocol() && !status() && matchesFolder(path, searchText())),
  ));
  const collapsed = linkedSignal(() => {
    tree();
    emptyOnly();
    return new Set<string>();
  });
  const rows = computed(() => folderRows(tree().root, collapsed(), managing(), emptyOnly()));
  const toggleFolder = (path: string) => {
    const next = new Set(collapsed());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    collapsed.set(next);
  };

  // In the default view a folder checkbox acts on matching endpoints only.
  // Folder management uses separate selection and always shows the complete subtree.
  const chosenFolders = linkedSignal(() => {
    tree();
    emptyOnly();
    return new Set<string>();
  });
  const folderSelected = (path: string) =>
    chosenFolders().has(path) || hasSelectedAncestor(path, chosenFolders());
  const manageable = computed(() => [...tree().nodes.values()]
    .filter((node) => node.path.startsWith("collections/") && (!emptyOnly() || !node.endpointPaths.length))
    .map((node) => node.path));
  const selectedFolderCount = computed(() => manageable().filter(folderSelected).length);
  const chooseAllFolders = (on: boolean) => {
    const paths = new Set(manageable());
    chosenFolders.set(new Set(on ? [...paths].filter((path) => !hasSelectedAncestor(path, paths)) : []));
  };
  const chooseFolder = (path: string, on: boolean) => {
    const next = new Set(chosenFolders());
    if (on) {
      for (const child of next) if (child.startsWith(path + "/")) next.delete(child);
      next.add(path);
    } else next.delete(path);
    chosenFolders.set(next);
  };

  // Selection is scoped to the current results. A filter change or project reload also
  // cancels any confirmation, so hidden rows can never be changed accidentally.
  const selected = linkedSignal(() => {
    visible();
    managing();
    return new Set<string>();
  });
  const selection = computed(() => visible().filter((ep) => selected().has(ep.relPath!)));
  const count = () => selected().size;
  const pending = linkedSignal<EndpointBatchAction | null>(() => {
    selected();
    return null;
  });
  const destinations = computed(() => {
    const p = project();
    const folders = new Set(["collections"]);
    for (const folder of p?.folders ?? []) if (folder.relPath) folders.add(folder.relPath);
    for (const ep of p?.endpoints ?? []) if (ep.folderPath) folders.add(ep.folderPath);
    const from = new Set(selection().map((ep) => ep.folderPath));
    const mcpOnly = selection().every((ep) => ep.kind === "mcp");
    return [...folders].sort().filter((path) => {
      if (from.size === 1 && from.has(path)) return false;
      return path === "collections" || path.startsWith("collections/") ||
        (mcpOnly && (path === "mcp" || path.startsWith("mcp/")));
    }).map((path) => ({ value: path, title: folderLabel(path), subtitle: path }));
  });
  const affected = computed(() => {
    const change = pending();
    return selection().filter((ep) => {
      if (change?.action === "move") return ep.folderPath !== change.value;
      if (change?.action === "status") return (ep.status ?? "developing") !== change.value;
      return true;
    });
  });
  const summary = computed(() => {
    const change = pending();
    const n = affected().length;
    if (change?.action === "delete") {
      return tr(`永久删除 ${n} 个接口及其用例？`, `Permanently delete ${n} endpoints and their cases?`);
    }
    if (!n) return tr("所选接口无需更改", "No changes needed");
    if (change?.action === "move") {
      return tr(`将 ${n} 个接口移至 ${change.value}`, `Move ${n} endpoints to ${change.value}`);
    }
    const label = statusLabel(change?.value);
    return tr(`将 ${n} 个接口设为「${label}」`, `Set ${n} endpoints to “${label}”`);
  });
  const confirm = async () => {
    const change = pending();
    if (!change || editingEndpoints() || !affected().length) return;
    if (await editEndpoints(affected().map((ep) => ep.relPath!), change)) {
      selected.set(new Set());
    }
  };
  const selectAll = (checked: boolean) =>
    selected.set(new Set(checked ? visible().map((ep) => ep.relPath!) : []));

  const indent = (depth: number) => Math.min(depth * 16, compact() ? 48 : 112);
  const renderEndpoint = (ep: () => EndpointDoc, depth: () => number) => {
    const path = () => ep().relPath!;
    const checked = () => selected().has(path());
    const badge = () => protocolBadgeStyle(ep().kind, ep().method);
    const folder = () => ep().folderPath || "collections";
    return (
      <View class={`flex-row items-center gap-3 px-3 border-b border-border/60 hover:bg-accent/40 ${checked() ? "bg-primary/5" : ""}`}>
        <Check id={`endpoint-check-${path()}`} label={ep().name || path()} checked={checked()}
          onChange={(on) => {
            const next = new Set(selected());
            if (on) next.add(path());
            else next.delete(path());
            selected.set(next);
          }} />
        <Button testID={`endpoint-open-${path()}`} disabled={editingEndpoints()}
          onPress={() => openEndpointTab(ep())}
          class={`flex-1 min-w-0 flex-row items-center gap-3 ${compact() ? "h-12" : "h-10"}`}>
          <View style={{ paddingLeft: indent(depth()) }} class="flex-1 min-w-0 flex-row items-center gap-2">
            <View style={{ backgroundColor: badge().color + "1a" }} class="w-11 py-0.5 rounded items-center shrink-0">
              <Text style={{ color: badge().color }} class="text-[10px] font-bold font-mono">{badge().label}</Text>
            </View>
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-xs font-medium text-foreground line-clamp-1">{ep().name || path()}</Text>
              <If when={compact()}>
                <Text class="text-[11px] text-muted-foreground line-clamp-1">
                  {folderLabel(folder())} · {endpointPath(ep()) || "—"}
                </Text>
              </If>
            </View>
          </View>
          <If when={!compact()}>
            <Text class="flex-1 min-w-0 text-[11px] font-mono text-muted-foreground line-clamp-1"
              style={{ textOverflow: "ellipsis-middle" }}>{endpointPath(ep()) || "—"}</Text>
            <Text class="w-36 text-xs text-muted-foreground line-clamp-1"
              style={{ textOverflow: "ellipsis-middle" }}>{folderLabel(folder())}</Text>
          </If>
          <View class="w-20 flex-row gap-1.5 items-center">
            <View class={`size-1.5 rounded-full ${ep().status === "released" ? "bg-primary"
              : ep().status === "deprecated" ? "bg-muted-foreground"
              : ep().status === "designing" ? "bg-violet-500" : "bg-amber-500"}`} />
            <Text class="text-[11px] text-muted-foreground">{statusLabel(ep().status)}</Text>
          </View>
        </Button>
      </View>
    );
  };

  return (
    <View
      testID="endpoint-list"
      class="flex-1 min-h-0 min-w-0 gap-2 overflow-hidden"
      onLayout={(e) => compact.set(e.bounds.size.width < 660)}
    >
      <View class="flex-row items-center gap-2 flex-wrap">
        <If when={!managing()}>
          <View class="flex-1 min-w-40 flex-row items-center gap-1.5 h-7 px-2 bg-card border border-input rounded-md">
            <TitleIcon name="search" size={14} />
            <Input
              testID="endpoint-search"
              value={query()}
              onChange={(e) => query.set(e.value)}
              placeholder={tr("搜索接口名称、路径、目录或标签", "Search name, path, folder or tag")}
              class="flex-1 min-w-0 h-7 text-xs text-foreground"
            />
            <If when={Boolean(query())}>
              <Button testID="endpoint-search-clear" onPress={() => query.set("")}
                accessibilityLabel={tr("清空搜索", "Clear search")} class="p-1 rounded hover:bg-accent">
                <TitleIcon name="close" size={12} />
              </Button>
            </If>
          </View>
          <Dropdown
            id="endpoint-protocol-filter"
            label={tr("全部协议", "All protocols")}
            value={protocol()}
            options={[
              { value: "", title: tr("全部协议", "All protocols") },
              { value: "http", title: "HTTP" }, { value: "ws", title: "WebSocket" },
              { value: "aisse", title: "AI SSE" }, { value: "grpc", title: "gRPC" },
              { value: "mcp", title: "MCP" },
            ]}
            onSelect={(value) => protocol.set(value)}
          />
          <Dropdown
            id="endpoint-status-filter"
            label={tr("全部状态", "All statuses")}
            options={[{ value: "", title: tr("全部状态", "All statuses") }, ...statuses()]}
            value={status()}
            onSelect={(value) => status.set(value)}
          />
          <If when={Boolean(props.folder)}>
            <Check id="endpoint-recursive" checked={recursive()} onChange={(v) => recursive.set(v)}
              showLabel={true} label={tr("包含子目录", "Include subfolders")} />
          </If>
        </If>
        <If when={managing()}>
          <Check id="folder-empty-only" checked={emptyOnly()} onChange={(on) => emptyOnly.set(on)}
            showLabel={true} label={tr("仅空目录", "Empty folders only")} />
          <Text class="flex-1 min-w-36 text-xs text-muted-foreground">
            {emptyOnly()
              ? tr("仅显示自身及子目录都没有接口的目录", "No endpoints in this folder or its subfolders")
              : tr("选中目录将包含所有子目录和接口", "Selecting a folder includes all its subfolders and endpoints")}
          </Text>
        </If>
        <If when={canManage() && !props.folder}>
          <Button testID="endpoint-new-folder" onPress={() => openNewFolderModal()}
            class="h-7 px-2 rounded-md flex-row items-center gap-1.5 hover:bg-accent">
            <TitleIcon name="folderPlus" size={14} />
            <Text class="text-xs text-foreground">{tr("新建目录", "New folder")}</Text>
          </Button>
        </If>
        <If when={canManage()}>
          <Button testID="endpoint-manage-folders" disabled={editingEndpoints()}
            onPress={() => managing.update((v) => !v)}
            class={`h-7 px-2.5 rounded-md justify-center ${managing() ? "bg-primary" : "border border-input bg-card hover:bg-accent"}`}>
            <Text class={`text-xs font-medium ${managing() ? "text-primary-foreground" : "text-foreground"}`}>
              {managing() ? tr("完成", "Done") : tr("管理目录", "Manage folders")}
            </Text>
          </Button>
        </If>
      </View>

      <View class="flex-1 min-h-0 min-w-0 rounded-lg border border-border bg-card overflow-hidden">
        <View class={(managing() ? selectedFolderCount() : count()) ? "min-h-9 flex-row items-center gap-3 px-3 bg-primary/10 border-b border-border"
          : "min-h-9 flex-row items-center gap-3 px-3 bg-muted/50 border-b border-border"}>
          <If when={managing()}>
            <Check id="folder-select-all" label={tr("全选目录", "Select all folders")}
              disabled={!manageable().length}
              checked={selectedFolderCount() > 0 && selectedFolderCount() === manageable().length}
              partial={selectedFolderCount() > 0 && selectedFolderCount() < manageable().length}
              onChange={chooseAllFolders} />
            <Text class="flex-1 text-xs font-semibold text-foreground">
              {selectedFolderCount()
                ? tr(`已选 ${selectedFolderCount()} 个目录`, `${selectedFolderCount()} folders selected`)
                : tr(`目录 (${manageable().length})`, `Folders (${manageable().length})`)}
            </Text>
            <Button testID="folder-batch-delete" disabled={!selectedFolderCount() || editingEndpoints()}
              onPress={() => requestFolderDeletion([...chosenFolders()])}
              class="h-7 px-2 rounded-md justify-center hover:bg-destructive/10 disabled:opacity-40">
              <Text class="text-xs text-destructive">{tr("删除所选目录", "Delete selected folders")}</Text>
            </Button>
          </If>
          <If when={!managing()}>
            <Check id="endpoint-select-all" label={tr("全选筛选结果", "Select all filtered endpoints")}
              checked={count() > 0 && count() === visible().length}
              partial={count() > 0 && count() < visible().length}
              disabled={!visible().length} onChange={selectAll} />
            <If when={!count()}>
              <View class="flex-1 flex-row gap-2 items-center">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  {tr(`接口 (${visible().length})`, `Endpoints (${visible().length})`)}
                </Text>
                <If when={tree().nodes.size > 0}>
                  <Button testID="endpoint-toggle-folders" class="px-1 h-6 justify-center rounded hover:bg-accent"
                    onPress={() => collapsed.set(collapsed().size ? new Set() : new Set(tree().nodes.keys()))}>
                    <Text class="text-[11px] text-primary">
                      {collapsed().size ? tr("全部展开", "Expand all") : tr("全部折叠", "Collapse all")}
                    </Text>
                  </Button>
                </If>
              </View>
              <If when={!compact()}>
                <Text class="flex-1 text-[11px] font-medium text-muted-foreground">{tr("请求路径", "Path")}</Text>
                <Text class="w-36 text-[11px] font-medium text-muted-foreground">{tr("所在目录", "Folder")}</Text>
              </If>
              <Text class="w-20 text-[11px] font-medium text-muted-foreground">{tr("状态", "Status")}</Text>
            </If>
            <If when={count() > 0 && !pending()}>
              <View class="flex-1 min-w-0 flex-row items-center gap-1 flex-wrap py-1">
                <Text testID="endpoint-selection-count" class="text-xs text-primary font-semibold mr-2">
                  {tr(`已选 ${count()} 项`, `${count()} selected`)}
                </Text>
                <Button testID="endpoint-batch-open" disabled={editingEndpoints()}
                  onPress={() => batch(() => selection().forEach((ep) => openEndpointTab(ep)))}
                  class="h-7 px-2 justify-center rounded-md hover:bg-primary/10">
                  <Text class="text-xs text-foreground">{tr("打开", "Open")}</Text>
                </Button>
                <Dropdown id="endpoint-batch-status" label={tr("修改状态", "Set status")}
                  options={statuses()}
                  onSelect={(value) => pending.set({ action: "status", value: value as EndpointStatus })} />
                <Dropdown id="endpoint-batch-move" label={tr("移动到", "Move to")}
                  options={destinations()} onSelect={(value) => pending.set({ action: "move", value })} />
                <Button testID="endpoint-batch-delete" disabled={editingEndpoints()}
                  onPress={() => pending.set({ action: "delete", value: "" })}
                  class="h-7 px-2 justify-center rounded-md hover:bg-destructive/10">
                  <Text class="text-xs text-destructive">{tr("删除接口", "Delete endpoints")}</Text>
                </Button>
                <View class="flex-1" />
                <Button testID="endpoint-clear-selection" onPress={() => selectAll(false)}
                  class="px-1 h-7 justify-center rounded-md hover:bg-primary/10">
                  <Text class="text-xs text-muted-foreground">{tr("取消选择", "Clear")}</Text>
                </Button>
              </View>
            </If>
            <If when={count() > 0 && Boolean(pending())}>
              <View class="flex-1 min-w-0 flex-row items-center gap-1.5 py-1">
                <Text testID="endpoint-batch-summary" class="flex-1 min-w-0 text-xs font-medium text-foreground">
                  {summary()}
                </Text>
                <Button testID="endpoint-batch-cancel" disabled={editingEndpoints()}
                  onPress={() => pending.set(null)} class="h-7 px-2 justify-center rounded-md hover:bg-primary/10">
                  <Text class="text-xs text-muted-foreground">{tr("取消", "Cancel")}</Text>
                </Button>
                <Button testID="endpoint-batch-confirm" disabled={editingEndpoints() || !affected().length}
                  onPress={() => void confirm()}
                  class={`h-7 px-2.5 justify-center rounded-md disabled:opacity-50 ${pending()?.action === "delete" ? "bg-destructive" : "bg-primary"}`}>
                  <Text class="text-xs font-medium text-primary-foreground">
                    {editingEndpoints() ? tr("处理中…", "Applying…") : pending()?.action === "delete"
                      ? tr("确认删除", "Delete") : tr("确认", "Confirm")}
                  </Text>
                </Button>
              </View>
            </If>
          </If>
        </View>
        <List
          each={rows()}
          keyExtractor={(row) => row.key}
          class="flex-1 min-h-0"
          footer={
            <If when={!managing() && !props.endpoints().length && rows().length > 0}>
              <Text class="p-4 text-xs text-muted-foreground">{tr("暂无接口", "No endpoints yet")}</Text>
            </If>
          }
          empty={
            <View testID="endpoint-list-empty" class="p-6 items-center justify-center">
              <Text class="text-xs text-muted-foreground">
                {emptyOnly() ? tr("没有空目录", "No empty folders") :
                  managing() ? tr("暂无可管理的目录", "No folders to manage") :
                  props.endpoints().length ? tr("没有匹配的接口", "No matching endpoints") : tr("暂无接口", "No endpoints yet")}
              </Text>
            </View>
          }
        >
          {(row) => (
            <If when={row().folder} else={
              <If when={row().endpoint}>
                {(ep) => renderEndpoint(ep, () => row().depth)}
              </If>
            }>
              {(node) => {
                const path = () => node().path;
                const closed = () => collapsed().has(path());
                const expandable = () => node().children.length > 0 || (!managing() && node().endpoints.length > 0);
                const matching = () => node().endpointPaths;
                const marked = () => matching().filter((id) => selected().has(id)).length;
                const chosen = () => managing() ? folderSelected(path()) : marked() > 0 && marked() === matching().length;
                const toggle = (on: boolean) => {
                  if (managing()) return chooseFolder(path(), on);
                  const next = new Set(selected());
                  for (const id of matching()) {
                    if (on) next.add(id);
                    else next.delete(id);
                  }
                  selected.set(next);
                };
                return (
                  <View class={`h-9 px-3 flex-row items-center gap-3 border-b border-border/70 ${chosen() ? "bg-primary/10" : "bg-muted/40"}`}>
                    <Check id={`folder-check-${path()}`}
                      label={managing() ? node().name : tr(`选择「${node().name}」下的接口`, `Select endpoints in ${node().name}`)}
                      checked={chosen()}
                      disabled={managing() ? hasSelectedAncestor(path(), chosenFolders()) : !matching().length}
                      partial={!managing() && marked() > 0 && !chosen()}
                      onChange={toggle} />
                    <Button
                      testID={`folder-toggle-${path()}`}
                      onPress={() => expandable() ? toggleFolder(path()) : openFolderSettingsTab(path(), "overview")}
                      style={{ paddingLeft: indent(row().depth) }}
                      class="flex-1 min-w-0 h-8 flex-row items-center gap-1.5 rounded hover:bg-accent/70"
                    >
                      <Text class="w-2.5 text-[11px] text-muted-foreground">
                        {expandable() ? (closed() ? "▸" : "▾") : ""}
                      </Text>
                      <TitleIcon name="folder" size={15} />
                      <Text class="text-xs font-semibold text-foreground line-clamp-1 shrink">{node().name}</Text>
                      <Text class="text-[11px] text-muted-foreground shrink-0">
                        {managing() ? tr(`${matching().length} 个接口`, `${matching().length} endpoints`) : `(${matching().length})`}
                      </Text>
                      <If when={!compact()}>
                        <Text class="flex-1 min-w-0 ml-1 text-[10px] font-mono text-muted-foreground line-clamp-1"
                          style={{ textOverflow: "ellipsis-middle" }}>{path()}</Text>
                      </If>
                    </Button>
                    <View class="flex-row items-center gap-1 shrink-0">
                      <If when={path().startsWith("collections/")}>
                        <Button testID={`folder-add-child-${path()}`}
                          accessibilityLabel={tr("新建子目录", "New subfolder")}
                          onPress={() => openNewFolderModal(path())}
                          class="h-7 px-1.5 rounded flex-row gap-1 items-center hover:bg-accent">
                          <TitleIcon name="folderPlus" size={14} />
                          <If when={!compact()}>
                            <Text class="text-[11px] text-muted-foreground">{tr("子目录", "Subfolder")}</Text>
                          </If>
                        </Button>
                      </If>
                      <Button testID={`folder-edit-${path()}`}
                        accessibilityLabel={tr("目录设置", "Folder settings")}
                        onPress={() => openFolderSettingsTab(path(), "overview")}
                        class="h-7 px-1.5 rounded flex-row gap-1 items-center hover:bg-accent">
                        <TitleIcon name="sliders" size={13} />
                        <If when={!compact()}>
                          <Text class="text-[11px] text-muted-foreground">{tr("设置", "Settings")}</Text>
                        </If>
                      </Button>
                      <If when={managing()}>
                        <Button testID={`folder-remove-${path()}`}
                          onPress={() => requestFolderDeletion([path()])}
                          class="h-7 px-1.5 rounded justify-center hover:bg-destructive/10">
                          <Text class="text-[11px] text-destructive">{tr("删除", "Delete")}</Text>
                        </Button>
                      </If>
                    </View>
                  </View>
                );
              }}
            </If>
          )}
        </List>
      </View>
    </View>
  );
}
