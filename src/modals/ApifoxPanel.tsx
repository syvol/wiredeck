import { cleanup, computed, Scroll, signal, Text, View, type Signal } from "nsh";
import { Button, Checkbox, Input, Switch } from "nsh/base";
import { InteropApi } from "wiredeck-native";
import { createCatalog, importResult } from "../apifox/catalog";
import { createApifoxCredentials } from "../apifox/credentials";
import { buildImport, type ExportOptions } from "../apifox/payload";
import { indexProject, selection } from "../apifox/selection";
import { AppSelect, type AppSelectOption } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { tr } from "../i18n";
import { TitleIcon, type TitleIconName } from "../shell/TitleIcon";
import { exportModalOpen, importExportFolder, project, sidebarState } from "../state/store";
import { ApifoxTree } from "./ApifoxTree";

function Field(props: {
  id: string; label: string; value: string; icon?: TitleIconName; disabled?: boolean;
  options: AppSelectOption[]; onSelect: (id: string) => void;
}) {
  return (
    <View class="flex-1 min-w-0 gap-1">
      <If when={!!props.label}><Text class="text-xs text-muted-foreground">{props.label}</Text></If>
      <AppSelect testID={`apifox-${props.id}`} value={props.value} options={props.options} disabled={props.disabled}
        popupClass={["team", "endpoints", "schemas"].includes(props.id) ? "min-w-64" : undefined}
        onChange={v => { if (v !== null && v !== props.value) props.onSelect(v); }}
        trigger={
          <View class={`h-8 px-2 rounded-md border border-input flex-row gap-1.5 items-center ${props.disabled ? "bg-muted/50 opacity-60" : "bg-card hover:bg-accent/50"}`}>
            <TitleIcon name={props.icon || "folder"} size={14} />
            <Text class="flex-1 min-w-0 text-xs text-foreground line-clamp-1">
              {props.options.find(item => item.value === props.value)?.title
                || (props.id === "team" ? tr("选择团队", "Choose team") : tr("选择项目", "Choose project"))}
            </Text>
            <TitleIcon name="chevron" size={13} />
          </View>
        } />
    </View>
  );
}

function Summary(props: { label: string; value: string }) {
  return (
    <View class="flex-row items-center gap-2 border-b border-border/50 pb-2">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text class="text-xs text-right text-foreground flex-1">{props.value}</Text>
    </View>
  );
}

function Setting(props: { id: string; label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <View class={`flex-row gap-2 items-center min-h-7 ${props.disabled ? "opacity-50" : ""}`}>
      <Text class="flex-1 text-xs text-foreground">{props.label}</Text>
      <Switch testID={`apifox-${props.id}`} accessibilityLabel={props.label} checked={props.checked && !props.disabled}
        disabled={props.disabled} onChange={e => props.onChange(e.checked)}
        trackClass="w-8 h-[18px] rounded-full bg-border checked:bg-primary p-0.5 justify-center"
        thumbClass="size-3.5 rounded-full bg-white shadow-sm checked:translate-x-[14px] transition-transform" />
    </View>
  );
}

function Action(props: { id: string; label: string; primary?: boolean; disabled?: boolean; onPress: () => void }) {
  return (
    <Button testID={`apifox-${props.id}`} onPress={props.onPress} disabled={props.disabled}
      class={`h-8 px-3 rounded-md flex-row items-center justify-center gap-1.5 disabled:opacity-45 ${props.primary
        ? "bg-primary hover:bg-primary/90" : "border border-input bg-card hover:bg-accent"}`}>
      <Text class={props.primary ? "text-xs font-semibold text-primary-foreground" : "text-xs font-medium text-foreground"}>
        {props.label}
      </Text>
    </Button>
  );
}

const title = (options: AppSelectOption[], id: string) => options.find(o => o.value === id)?.title || "";

export function ApifoxPanel(props: { sending: Signal<boolean> }) {
  // Snapshot the project and Runner input together, so a background reload cannot
  // replace the content between selection, review and submission.
  const index = indexProject(project()!, importExportFolder());
  const dataset = index.folder ? "" : sidebarState.runnerDatasetText().trim();
  const keys = signal(index.initial);
  const picked = computed(() => selection(index, keys()));
  const options = signal<ExportOptions>({ generate: true, security: true, rootAuth: false, conflict: "merge" });
  const client = createCatalog();
  const credentials = createApifoxCredentials(session => { void client.connect(session); });
  const manual = signal(false);
  const remember = signal(false);
  const useSaved = () => !!credentials.saved() && !manual();
  const checking = () => credentials.store() === "loading";
  cleanup(() => client.disconnect());
  const { connected, target, destinations, setField, teamId, projectId } = client;
  const busy = () => client.busy() || credentials.pending();
  const create = signal(false);
  const error = signal("");
  const preview = signal("");
  const result = signal("");
  const canSelect = () => !!projectId() && !busy();
  const hasApis = () => picked().endpoints.length > 0;
  const hasModels = () => picked().schemas.length > 0;
  const hasAuth = () => ["apiKey", "bearer", "basic"].includes(index.project.auth?.authType || "");
  const duplicate = () => create() && client.modules().some(m => m.title === target().newModule.trim());
  const disabled = () => busy() || (!hasApis() && !hasModels() && !picked().dataset)
    || (create() && (!target().newModule.trim() || duplicate()));
  const conflicts = () => [
    { value: "merge", title: tr("自动合并", "Merge") }, { value: "ignore", title: tr("跳过已有项", "Skip existing") },
    { value: "overwrite", title: tr("覆盖已有项", "Overwrite") },
  ];
  const count = () => {
    const n = picked().endpoints.length;
    const c = picked().cases + (options().generate ? n : 0);
    const m = picked().schemas.length;
    return tr(`${n} 个接口 · ${m} 个模型 · ${c} 个用例`, `${n} endpoints · ${m} models · ${c} cases`)
      + (picked().dataset ? tr(" · 1 份测试数据", " · 1 dataset") : "");
  };
  const resetTarget = () => {
    create.set(false);
    options.set({ ...options(), rootAuth: false });
    error.set("");
  };
  function changeToken(input: boolean) {
    if (client.busy()) client.disconnect();
    credentials.draft.set("");
    credentials.error.set("");
    client.warning.set("");
    remember.set(false);
    manual.set(input);
  }
  function connect() {
    if (busy()) return;
    const saved = credentials.saved();
    if (saved && !manual()) void client.connect(saved);
    else void credentials.useDraft(remember(), client.connect);
  }
  function review() {
    if (disabled()) return;
    error.set("");
    try {
      const rows = picked().dataset ? JSON.parse(InteropApi.apifoxDataset(dataset)) : undefined;
      const body = buildImport(index, keys(), target(), options(), rows);
      const secrets = Object.values(index.project.localSecrets || {}).filter(v => v.length >= 8);
      const json = JSON.stringify(body, (_, value) => {
        if (typeof value !== "string") return value;
        return secrets.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), value);
      }, 2);
      preview.set(json);
    } catch (err) { error.set(String(err)); }
  }
  async function send() {
    if (!preview() || !canSelect() || props.sending() || result()) return;
    error.set("");
    props.sending.set(true);
    try {
      const response = await client.submit(preview());
      result.set(importResult(response));
    } catch (err) {
      error.set(String(err) + tr("。重试前请核对远端结果。", ". Check the remote result before retrying."));
    } finally { props.sending.set(false); }
  }
  const changeMode = (next: boolean) => {
    if (next === create()) return;
    create.set(next);
    void setField("newModule", "");
    options.set({ ...options(), rootAuth: false });
  };

  return (
    <View testID="apifox-panel" class="flex-1 min-h-0">
      <If when={!preview()}>
        <View class="flex-1 min-h-0 flex-row">
          <ApifoxTree index={index} keys={keys} selected={picked} hasDataset={!!dataset} />
          <Scroll class="w-[48%] min-h-0">
            <View class="px-4 py-3 gap-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-sm font-semibold text-foreground">{tr("导出目标", "Destination")}</Text>
                <If when={connected()}>
                  <Button testID="apifox-disconnect" disabled={credentials.pending()} class="py-0.5"
                    onPress={() => { resetTarget(); client.disconnect(); changeToken(false); }}>
                    <Text class="text-[11px] text-primary">{credentials.pending() ? tr("正在保存…", "Saving…") : tr("已连接 · 断开", "Connected · Disconnect")}</Text>
                  </Button>
                </If>
                <If when={!connected() && !!credentials.saved()}>
                  <Button testID="apifox-switch-token" disabled={credentials.pending()} class="py-0.5" onPress={() => {
                    changeToken(!manual());
                    if (useSaved()) connect();
                  }}>
                    <Text class="text-[11px] text-primary">{manual() ? tr("使用已保存令牌", "Use saved token") : tr("使用其他令牌", "Use another token")}</Text>
                  </Button>
                </If>
                <If when={!connected() && !useSaved() && credentials.store() === "ready"}>
                  <Checkbox testID="apifox-remember" checked={remember()} disabled={busy()} onChange={e => remember.set(e.checked)}
                    class="flex-row gap-1.5 items-center py-0.5"
                    indicatorClass="size-3.5 rounded border border-input bg-card items-center justify-center checked:bg-primary checked:border-primary"
                    indicator={<Text class="text-[10px] font-bold text-primary-foreground">{remember() ? "✓" : ""}</Text>}>
                    <Text class="text-[11px] text-muted-foreground">{credentials.saved() ? tr("替换已保存令牌", "Replace saved token") : tr("记住令牌", "Remember token")}</Text>
                  </Checkbox>
                </If>
              </View>
              <If when={checking()}><Text class="h-8 text-xs text-muted-foreground">{tr("正在读取令牌…", "Loading token…")}</Text></If>
              <If when={!connected() && !checking()}>
                <View class="flex-row items-center gap-2">
                  <If when={useSaved()} else={
                    <Input testID="apifox-token" value={credentials.draft()} masked={true} disabled={busy()}
                      onChange={e => { credentials.draft.set(e.value); client.warning.set(""); if (credentials.store() === "ready") credentials.error.set(""); }}
                      placeholder={tr("Apifox 账号设置 → API 访问令牌", "Apifox Account Settings → API access token")}
                      class="h-8 flex-1 min-w-0 border border-input rounded-md px-2 text-xs text-foreground" />
                  }>
                    <View testID="apifox-token-saved" class="h-8 flex-1 min-w-0 flex-row items-center px-2 gap-1.5 rounded-md bg-muted/60">
                      <TitleIcon name="key" size={14} />
                      <Text class="text-xs text-foreground">{tr("已保存令牌", "Saved token")}</Text>
                      <Text class="text-[11px] text-muted-foreground line-clamp-1">{tr("全局设置 → 访问令牌", "Settings → Access Tokens")}</Text>
                    </View>
                  </If>
                  <Action id="connect" label={busy() ? tr("连接中…", "Connecting…") : tr("连接", "Connect")}
                    onPress={connect} disabled={(!useSaved() && !credentials.draft().trim()) || busy()} />
                </View>
              </If>
              <If when={!!credentials.error()}>
                <Text testID="apifox-token-error" class="text-xs text-destructive">
                  {connected() ? tr("令牌未保存，本次连接仍可使用。", "Token not saved. This connection is still active. ") : ""}{credentials.error()}
                </Text>
              </If>
              <If when={!!client.warning()}>
                <Text class="text-xs text-destructive">{client.warning()}</Text>
              </If>
              <View class="flex-row gap-2">
                <Field id="team" icon="users" label={tr("Apifox 团队", "Team")} options={client.teams()}
                  disabled={!connected()} value={teamId()} onSelect={v => { resetTarget(); client.chooseTeam(v); }} />
                <Field id="project" icon="box" label={tr("Apifox 项目", "Apifox project")} options={client.projects()}
                  disabled={!connected() || !teamId()} value={projectId()} onSelect={v => { resetTarget(); void client.chooseProject(v); }} />
                <Field id="branch" icon="network" label={tr("目标分支", "Branch")} options={client.branches()}
                  disabled={!canSelect()} value={target().branch} onSelect={v => { resetTarget(); void setField("branch", v); }} />
              </View>
              <View class="gap-1">
                <View class="flex-row items-center gap-3">
                  <Text class="text-xs text-muted-foreground">{tr("目标模块", "Module")}</Text>
                  <Each of={[false, true]}>
                    {(isNew) => (
                      <Button testID={isNew() ? "apifox-new" : "apifox-existing"} selected={create() === isNew()}
                        onPress={() => changeMode(isNew())} class="flex-row gap-1 items-center h-5">
                        <View class={create() === isNew() ? "size-3 rounded-full border border-primary items-center justify-center" : "size-3 rounded-full border border-input"}>
                          <If when={create() === isNew()}><View class="size-1.5 rounded-full bg-primary" /></If>
                        </View>
                        <Text class="text-xs text-foreground">{isNew() ? tr("新建模块", "Create new") : tr("已有模块", "Existing")}</Text>
                      </Button>
                    )}
                  </Each>
                </View>
                <If when={create()} else={
                  <View class="flex-row">
                    <Field id="module" icon="layers" label="" options={client.modules()} value={target().module}
                      disabled={!canSelect()} onSelect={v => { resetTarget(); void setField("module", v); }} />
                  </View>
                }>
                  <Input testID="apifox-module-name" placeholder={tr("输入新模块名称", "New module name")}
                    value={target().newModule} onChange={e => void setField("newModule", e.value)}
                    class="h-8 px-2 text-xs text-foreground border border-input rounded-md" />
                  <If when={duplicate()}><Text class="text-xs text-destructive">{tr("模块名称已存在", "Module name already exists")}</Text></If>
                </If>
              </View>
              <View class="flex-row gap-2">
                <Field id="endpoints" label={tr("接口目录", "Endpoint folder")} value={target().endpoints}
                  disabled={!canSelect() || create() || !hasApis()} options={destinations().endpoints}
                  onSelect={v => void setField("endpoints", v)} />
                <Field id="schemas" label={tr("数据模型目录", "Model folder")} value={target().schemas}
                  disabled={!canSelect() || create() || !hasModels()} options={destinations().schemas}
                  onSelect={v => void setField("schemas", v)} />
              </View>
              <View class="flex-row gap-2">
                <If when={!index.folder}>
                  <Field id="datasets" label={dataset ? tr("测试数据目录", "Test data folder") : tr("测试数据目录（无运行器数据）", "Test data folder (no data)")} value={target().datasets}
                    disabled={!canSelect() || !picked().dataset} options={destinations().datasets} onSelect={v => void setField("datasets", v)} />
                </If>
                <Field id="conflict" label={tr("冲突处理", "Conflicts")} value={options().conflict}
                  icon="split" options={conflicts()} onSelect={v => options.set({ ...options(), conflict: v as ExportOptions["conflict"] })} />
              </View>
              <View class="border-t border-border/70 pt-2 mt-1">
                <Text class="text-xs font-semibold text-foreground mb-1">{tr("导出选项", "Export options")}</Text>
                <Setting id="generate" label={tr("为每个接口自动生成一个调试用例", "Generate one case per endpoint")}
                  checked={options().generate} disabled={!hasApis()} onChange={v => options.set({ ...options(), generate: v })} />
                <Setting id="security" label={tr("导出鉴权方案（Security Scheme）", "Export security schemes")}
                  checked={options().security} disabled={!hasApis()} onChange={v => options.set({ ...options(), security: v, rootAuth: false })} />
                <View class="pl-4">
                  <Setting id="root-auth" label={hasAuth() ? tr("将全局鉴权应用到根目录", "Apply project auth to root") : tr("根目录鉴权（项目未设置）", "Root auth (unset in project)")}
                    checked={options().rootAuth} disabled={!options().security || !hasAuth() || !hasApis()}
                    onChange={v => options.set({ ...options(), rootAuth: v })} />
                </View>
              </View>
            </View>
          </Scroll>
        </View>
      </If>
      <If when={!!preview()}>
        <View testID="apifox-review" class="flex-1 flex-row min-h-0">
          <Scroll class="w-[40%] border-r border-border">
            <View class="p-4 gap-3">
              <Text class="text-sm font-semibold text-foreground">{tr("确认导出", "Review export")}</Text>
              <View class="bg-primary/10 rounded-md gap-1 px-3 py-2">
                <Text class="text-xs text-primary font-semibold">{index.project.name} → Apifox</Text>
                <Text class="text-xs text-foreground">
                  {projectId() ? `${title(client.teams(), teamId())} / ${title(client.projects(), projectId())} #${projectId()} / ${title(client.branches(), target().branch)}`
                    : tr("离线预览 · 返回连接 Apifox 后可导出", "Offline preview · Go back and connect to export")}
                </Text>
              </View>
              <Summary label={tr("目标模块", "Module")} value={create() ? target().newModule.trim() + tr("（新建）", " (new)") : title(client.modules(), target().module)} />
              <If when={hasApis()}>
                <Summary label={tr("接口目录", "Endpoints")} value={title(destinations().endpoints, target().endpoints)} />
                <Summary label={tr("调试用例", "Cases")} value={tr(
                  `已选 ${picked().cases} · 自动生成 ${options().generate ? picked().endpoints.length : 0}`,
                  `${picked().cases} selected · ${options().generate ? picked().endpoints.length : 0} generated`)} />
              </If>
              <If when={hasModels()}>
                <Summary label={tr("数据模型目录", "Models")} value={title(destinations().schemas, target().schemas)} />
              </If>
              <If when={picked().dataset}>
                <Summary label={tr("测试数据目录", "Test data")} value={title(destinations().datasets, target().datasets)} />
              </If>
              <Summary label={tr("冲突处理", "Conflicts")} value={title(conflicts(), options().conflict)} />
              <If when={hasApis()}>
                <Summary label={tr("鉴权方案", "Auth")} value={!options().security ? tr("不导出", "Excluded")
                  : options().rootAuth ? tr("导出并更新根目录", "Export and update root") : tr("导出，保留根目录设置", "Export, keep root settings")} />
              </If>
              <If when={options().rootAuth && hasApis()}>
                <Text class="text-xs text-destructive">{tr("修改根目录鉴权会影响继承该配置的其他接口。", "Root authentication changes affect other inheriting endpoints.")}</Text>
              </If>
              <If when={options().conflict === "overwrite"}>
                <Text class="text-xs text-destructive">{tr("将覆盖目标中匹配的内容，未匹配的资源会保留。", "Matching resources will be overwritten. Other resources are kept.")}</Text>
              </If>
              <Text class="text-xs text-muted-foreground">
                {tr("仅发送右侧内容。未展开环境变量，请核对正文和示例中的敏感信息。", "Only the payload shown will be sent. Variables are not expanded. Check examples and body text for secrets.")}
              </Text>
            </View>
          </Scroll>
          <View class="flex-1 min-w-0 min-h-0 p-3 gap-2">
            <Text class="text-xs font-semibold text-foreground">{tr("请求内容", "Request payload")} · JSON</Text>
            <View class="flex-1 min-h-0 border border-border rounded-md overflow-hidden">
              <SmartCodeEditor testID="apifox-payload" value={preview} language={() => "json"} readOnly={true} showToolbar={false} />
            </View>
          </View>
        </View>
      </If>
      <If when={!!error()}><Text testID="apifox-error" class="px-4 py-2 text-xs text-destructive line-clamp-3">{error()}</Text></If>
      <View class="flex-row items-center px-4 py-2.5 gap-2 bg-muted/40 border-t border-border">
        <Text class="flex-1 min-w-0 text-xs font-medium text-primary" testID="apifox-count">{result() || count()}</Text>
        <If when={!result()} else={<Action id="done" label={tr("完成", "Done")} onPress={() => exportModalOpen.set(false)} />}>
          <Action id="back" label={preview() ? tr("返回修改", "Back") : tr("取消", "Cancel")} disabled={props.sending()}
            onPress={() => { if (!preview()) exportModalOpen.set(false); preview.set(""); error.set(""); }} />
          <If when={!!preview()} else={<Action id="preview" primary label={tr("预览导出", "Preview export")} disabled={disabled()} onPress={review} />}>
            <Action id="submit" primary label={props.sending() ? tr("正在导出…", "Exporting…") : tr("导出到 Apifox", "Export to Apifox")}
              disabled={!canSelect() || props.sending()} onPress={send} />
          </If>
        </If>
      </View>
    </View>
  );
}
