import { batch, computed, fontScale, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import type { KvParam } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { FileButton, type FileValue } from "../editors/FileButton";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { UnifiedKvTable, type KvTableRow } from "../editors/UnifiedKvTable";
import { tr } from "../i18n";
import { type OpenTab, updateTabDraft } from "../state/store";
import { BODY_TYPES, bodyType, type BodyType } from "./bodyTypes";

type BodyProps = { tab: () => OpenTab };

export function BodyTypeSelector(props: BodyProps) {
  const type = () => bodyType(props.tab().endpoint.bodyType);
  const width = signal(0);
  const availableWidth = () => width() / Math.max(1, fontScale());
  const compact = () => availableWidth() < 660;
  const label = (kind: BodyType, name: string) => kind === "none" ? tr("无", "None") : name;
  const select = (kind: BodyType) => {
    if (type() !== kind) updateTabDraft(props.tab().id, (ep) => ({ ...ep, bodyType: kind }));
  };
  // In a split pane keep the active format visible, even when picked from More.
  const visible = computed(() => {
    const w = availableWidth();
    if (!w || w >= 600) return BODY_TYPES;
    if (w < 350) return [];
    const count = w >= 530 ? 7 : w >= 480 ? 6 : w >= 420 ? 4 : 3;
    const items = BODY_TYPES.slice(0, count);
    if (!items.some(([kind]) => kind === type())) {
      items[items.length - 1] = BODY_TYPES.find(([kind]) => kind === type())!;
    }
    return items;
  });
  const options = computed(() => BODY_TYPES
    .filter((entry) => !visible().includes(entry))
    .map(([kind, name]) => ({ value: kind, title: label(kind, name) })));

  return (
    <View
      testID="body-type-bar"
      class="flex-1 min-w-0 h-8 flex-row items-center"
      onLayout={(e) => width.set(e.bounds.size.width)}
    >
      <Each of={visible()} key={([kind]) => kind}>
        {(entry) => {
          const selected = () => type() === entry()[0];
          return (
            <Button
              testID={`body-type-${entry()[0]}`}
              selected={selected()}
              onPress={() => select(entry()[0])}
              class={`h-8 ${compact() ? "px-1.5" : "px-[9px]"} items-center justify-center shrink-0 rounded hover:bg-accent/60 focus-visible:bg-accent`}
            >
              <Text class={selected() ? "text-xs font-semibold text-primary" : "text-xs font-medium text-muted-foreground"}>
                {label(entry()[0], entry()[1])}
              </Text>
              <If when={selected()}>
                <View class="absolute left-1 right-1 bottom-0 h-0.5 bg-primary rounded-full" />
              </If>
            </Button>
          );
        }}
      </Each>
      <If when={options().length > 0}>
        <AppSelect
          testID="body-type-more"
          align={visible().length ? "end" : "start"}
          popupClass={visible().length ? "min-w-32" : "min-w-56"}
          options={options()}
          value={visible().length ? null : type()}
          onChange={(value) => { if (value) select(bodyType(value)); }}
          trigger={
            <View class="h-7 flex-row items-center px-2 gap-1 rounded hover:bg-accent">
              <Text class={visible().length ? "text-xs font-medium text-muted-foreground" : "text-xs font-semibold text-primary"}>
                {visible().length ? tr("更多", "More") : options().find((entry) => entry.value === type())?.title}
              </Text>
              <Text class="text-[10px] text-muted-foreground">▾</Text>
            </View>
          }
        />
      </If>
    </View>
  );
}

function formRows(body: string): KvTableRow[] {
  if (!body) return [];
  if (body.trimStart().startsWith("[")) {
    try {
      const rows = JSON.parse(body);
      if (Array.isArray(rows)) return rows.filter((row) => row && typeof row.key === "string");
    } catch {
      return [];
    }
  }
  // Earlier projects stored form data as a single encoded string.
  const decode = (s: string) => {
    try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; }
  };
  return body.split("&").filter(Boolean).map((pair) => {
    const [key, ...values] = pair.split("=");
    return { key: decode(key), value: decode(values.join("=")) };
  });
}

function FormEditor(props: BodyProps) {
  const saved = computed(() => formRows(props.tab().endpoint.body ?? ""));
  // Empty rows created by Add or Enter are UI state until the user edits them.
  const pending = signal<KvTableRow[]>([]);
  const rows = computed(() => [...saved(), ...pending()]);
  const replace = (next: KvTableRow[]) => batch(() => {
    let end = next.length;
    while (end > 0) {
      const last = next[end - 1];
      if (last.key || last.value || last.file || last.description || last.required || last.enabled === false) break;
      end--;
    }
    pending.set(next.slice(end));
    const fields = next.slice(0, end);
    if (fields.length === saved().length && fields.every((row, i) => row === saved()[i])) return;
    updateTabDraft(props.tab().id, (ep) => ({ ...ep, body: fields.length ? JSON.stringify(fields) : "" }));
  });

  return (
    <View testID="body-form-editor" class="flex-1 min-h-0 overflow-hidden">
      <UnifiedKvTable
        rows={rows}
        formMode={bodyType(props.tab().endpoint.bodyType) === "form-data" ? "multipart" : "urlencoded"}
        showDocMeta={() => true}
        testIDPrefix="body-field"
        keyPlaceholder={tr("参数名", "Key")}
        valuePlaceholder={tr("参数值", "Value")}
        emptyLabel={tr("暂无表单参数", "No form parameters")}
        onChange={replace}
      />
      <If when={rows().some((row) => row.file?.name)}>
        <Text class="px-2 py-1.5 text-[11px] text-muted-foreground">
          {tr("保存用例或同步文档时，文件内容也会写入 YAML。", "File contents are also saved to YAML when saving a case or syncing to spec.")}
        </Text>
      </If>
    </View>
  );
}

function GraphqlEditor(props: BodyProps) {
  const variables = signal(false);
  const payload = computed(() => {
    const body = props.tab().endpoint.body ?? "";
    try {
      const data = JSON.parse(body);
      if (typeof data?.query === "string") return data;
    } catch {
      // A raw GraphQL document is also valid.
    }
    return { query: body };
  });
  const update = (key: string, value: string) =>
    updateTabDraft(props.tab().id, (ep) => ({ ...ep, body: JSON.stringify({ ...payload(), [key]: value }) }));
  return (
    <View testID="body-graphql-editor" class="flex-1 min-h-0 gap-1.5">
      <View class="flex-row items-center gap-1.5">
        {["Query", "Variables"].map((label, i) => (
          <Button
            testID={`graphql-${label.toLowerCase()}`}
            selected={variables() === (i === 1)}
            onPress={() => variables.set(i === 1)}
            class="h-6 px-2 justify-center rounded hover:bg-accent selected:bg-primary/10"
          >
            <Text class="text-[11px] font-medium text-foreground">{label}</Text>
          </Button>
        ))}
        <Input
          testID="graphql-operation-name"
          placeholder={tr("operationName（可选）", "operationName (optional)")}
          value={payload().operationName ?? ""}
          onChange={(e) => update("operationName", e.value)}
          class="h-6 px-2 rounded border border-input bg-card text-xs text-foreground flex-1 min-w-0"
        />
      </View>
      <If when={variables()} else={
        <SmartCodeEditor
          testID="graphql-query-editor" language={() => "graphql"} showToolbar={false}
          placeholder="query { ... }" value={() => payload().query}
          onChange={(value) => update("query", value)}
        />
      }>
        <SmartCodeEditor
          testID="graphql-variables-editor" language={() => "json"} toolbarLabel="Variables"
          placeholder="{}"
          value={() => {
            const value = payload().variables;
            if (value == null) return "";
            return typeof value === "string" ? value : JSON.stringify(value, null, 2);
          }}
          onChange={(value) => update("variables", value)}
        />
      </If>
    </View>
  );
}

function BinaryEditor(props: BodyProps) {
  const file = computed<FileValue | undefined>(() => {
    const body = props.tab().endpoint.body;
    if (!body) return;
    try { return JSON.parse(body); } catch { return; }
  });
  const setBody = (body: string) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, body }));
  return (
    <View testID="body-binary-editor" class="flex-1 px-3 items-center justify-center gap-3 rounded-md bg-card border border-border">
      <View class="flex-row items-center gap-2 max-w-full">
        <FileButton id="body-binary-file" file={file()} onPick={(picked) => setBody(JSON.stringify(picked))} />
        <If when={props.tab().endpoint.body}>
          <Button testID="body-binary-remove" onPress={() => setBody("")} class="px-2 py-1 rounded hover:bg-accent">
            <Text class="text-xs text-muted-foreground">{tr("移除", "Remove")}</Text>
          </Button>
        </If>
      </View>
      <Text class="text-[11px] text-muted-foreground">
        {tr(
          "默认以 application/octet-stream 发送原始字节，保存用例或同步文档时文件内容会写入 YAML。",
          "Raw bytes are sent as application/octet-stream by default; file contents are written to YAML when saving a case or syncing to spec.",
        )}
      </Text>
    </View>
  );
}

export function RequestBodyEditor(props: BodyProps & { schemaFields: () => KvParam[] }) {
  const kind = () => bodyType(props.tab().endpoint.bodyType);
  return (
    <Each of={[`${props.tab().id}:${props.tab().activeCaseId}:${kind()}`]} key={(id) => id}>
      {() => (
        <View class="flex-1 min-w-0 min-h-0">
          <If when={kind() === "none"}>
            <View testID="body-none" class="flex-1 rounded-md border border-border items-center justify-center">
              <Text class="text-xs text-muted-foreground">
                {tr("此请求不发送 Body", "This request does not have a body")}
              </Text>
            </View>
          </If>
          <If when={kind() === "form-data" || kind() === "x-www-form-urlencoded"}><FormEditor tab={props.tab} /></If>
          <If when={kind() === "binary"}><BinaryEditor tab={props.tab} /></If>
          <If when={kind() === "graphql"}><GraphqlEditor tab={props.tab} /></If>
          <If when={["json", "xml", "text", "msgpack"].includes(kind())}>
            <SmartCodeEditor
              testID={`body-editor-${kind()}`}
              value={() => props.tab().endpoint.body ?? ""}
              language={() => kind() === "msgpack" ? "json" : kind()}
              toolbarLabel={
                kind() === "msgpack"
                  ? tr("JSON 输入 · 发送时编码为 MessagePack", "JSON Input · Encoded as MessagePack on Send")
                  : kind().toUpperCase()
              }
              diagnostics={() => props.tab().diagnostics}
              schemaFields={props.schemaFields}
              onChange={(body) => updateTabDraft(props.tab().id, (ep) => ({ ...ep, body }))}
            />
          </If>
        </View>
      )}
    </Each>
  );
}
