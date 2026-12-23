import { Buffer } from "buffer";
import { cleanup, computed, type InputRef, Picker, Scroll, signal, Text, View } from "nsh";
import { Button, Checkbox, Input } from "nsh/base";
import type { KvParam } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { tr } from "../i18n";
import { notify, type OpenTab, updateTabDraft, workspaceKey } from "../state/store";
import { BODY_TYPES, bodyType } from "./bodyTypes";

interface FileValue {
  name: string;
  type: string;
  size: number;
  base64: string;
}

interface FormRow {
  key: string;
  value: string;
  description?: string;
  enabled?: boolean;
  file?: FileValue;
}

type BodyProps = { tab: () => OpenTab };

export function BodyTypeSelector(props: BodyProps) {
  const type = () => bodyType(props.tab().endpoint.bodyType);
  const compact = signal(false);
  return (
    <Scroll
      horizontal={true}
      scrollbar={false}
      class="flex-1 min-w-0 h-7"
      onLayout={(e) => compact.set(e.bounds.size.width < 610)}
    >
      <View class="flex-row items-center gap-0.5 h-7">
        {BODY_TYPES.map(([kind, label]) => (
          <Button
            testID={`body-type-${kind}`}
            selected={type() === kind}
            onPress={() => {
              if (type() !== kind) updateTabDraft(props.tab().id, (ep) => ({ ...ep, bodyType: kind }));
            }}
            class={`h-6 ${compact() ? "px-1" : "px-2"} rounded-full items-center justify-center shrink-0 ${type() === kind ? "bg-primary" : "hover:bg-accent"}`}
          >
            <Text class={`${compact() ? "text-[11px]" : "text-xs"} ${type() === kind ? "text-primary-foreground font-medium" : "text-foreground"}`}>
              {label}
            </Text>
          </Button>
        ))}
      </View>
    </Scroll>
  );
}

// Only read bytes from an explicit system picker selection. The payload stays
// portable across machines and never resolves paths found in imported projects.
function FileButton(props: { id: string; file?: FileValue; inline?: boolean; onPick: (value: FileValue) => void }) {
  let mounted = true;
  cleanup(() => { mounted = false; });
  const pick = async () => {
    const workspace = workspaceKey();
    try {
      const [picked] = await Picker.pickFiles({ multiple: false });
      if (!picked || !mounted) return;
      if (!picked.file) throw new Error(tr("所选文件过大，无法读取", "Selected file is too large to read"));
      const base64 = Buffer.from(await picked.file.arrayBuffer()).toString("base64");
      if (!mounted || workspace !== workspaceKey()) return;
      props.onPick({ name: picked.name, type: picked.type, size: picked.size, base64 });
    } catch (err) {
      notify(tr(`选择文件失败 · ${String(err)}`, `Failed to pick file · ${String(err)}`), "error");
    }
  };
  return (
    <Button
      testID={props.id}
      onPress={() => void pick()}
      class={props.inline
        ? "h-7 px-2 flex-row gap-2 items-center rounded hover:bg-accent"
        : "h-7 px-2.5 flex-row gap-2 items-center rounded-md border border-input bg-card hover:bg-accent"}
    >
      <Text class="text-xs text-primary font-medium">
        {props.file?.name ? tr("更换文件", "Replace File") : tr("选择文件", "Choose File")}
      </Text>
      <If when={props.file?.name}>
        <Text class="text-xs text-foreground min-w-0 shrink line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
          {props.file?.name}
        </Text>
        <Text class="text-[11px] text-muted-foreground shrink-0">{props.file?.size} B</Text>
      </If>
    </Button>
  );
}

function trimEmptyTail(rows: FormRow[]) {
  while (rows.length) {
    const last = rows[rows.length - 1];
    if (last.key || last.value || last.file || last.description) break;
    rows.pop();
  }
  return rows;
}

function formRows(body: string): FormRow[] {
  if (!body) return [];
  if (body.trimStart().startsWith("[")) {
    try {
      const rows = JSON.parse(body);
      if (Array.isArray(rows)) return trimEmptyTail(rows.filter((row) => row && typeof row.key === "string"));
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

// Header and cells use the same proportions, including in the split workbench.
const formColumns = [
  { zh: "参数名", en: "Key", flex: 21 },
  { zh: "参数值", en: "Value", flex: 28 },
  { zh: "类型", en: "Type", flex: 15 },
  { zh: "说明", en: "Description", flex: 36 },
];

function FormEditor(props: BodyProps) {
  const multipart = () => bodyType(props.tab().endpoint.bodyType) === "form-data";
  const rows = computed(() => formRows(props.tab().endpoint.body ?? ""));
  // Render one extra input without writing a placeholder into the request.
  // Keeping the input keyed by position preserves its caret as the first character turns it into a row.
  const visibleRows = computed<FormRow[]>(() => [...rows(), { key: "", value: "", enabled: true }]);
  const names: InputRef[] = [];
  const replace = (next: FormRow[]) => {
    trimEmptyTail(next);
    updateTabDraft(props.tab().id, (ep) => ({ ...ep, body: next.length ? JSON.stringify(next) : "" }));
  };
  const patch = (index: number, change: Partial<FormRow>) => {
    const next = [...rows()];
    next[index] = { ...visibleRows()[index], ...change };
    replace(next);
  };

  return (
    <View testID="body-form-editor" class="flex-1 min-h-0 overflow-hidden">
      <View class="h-8 flex-row items-center border-b border-border/60">
        <View class="w-9 shrink-0" />
        {formColumns.map((column) => (
          <View class="min-w-0" style={{ flex: column.flex }}>
            <Text class="px-2 text-[13px] font-medium text-muted-foreground">{tr(column.zh, column.en)}</Text>
          </View>
        ))}
        <View class="w-8 shrink-0" />
      </View>
      <Scroll class="flex-1 min-h-0">
        <Each of={visibleRows()} key="index">
          {(row, index) => {
            const existing = () => index() < rows().length;
            const nextName = () => names[index() + 1]?.focus();
            let valueInput: InputRef | undefined;
            return (
              <View class="h-[33px] flex-row items-center border-b border-border/60 hover:bg-muted/30">
                <View class="w-9 shrink-0 items-center">
                  <If when={existing()}>
                    <Checkbox
                      testID={`body-field-enabled-${index()}`}
                      checked={row().enabled !== false}
                      onChange={(e) => patch(index(), { enabled: e.checked })}
                      indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary checked:border-primary items-center justify-center"
                      indicator={<If when={row().enabled !== false}><Text class="text-[10px] text-primary-foreground">✓</Text></If>}
                    />
                  </If>
                </View>
                <View class="min-w-0" style={{ flex: formColumns[0].flex }}>
                  <Input
                    testID={`body-field-key-${index()}`}
                    ref={(input) => { names[index()] = input; }}
                    value={row().key}
                    onChange={(e) => patch(index(), { key: e.value })}
                    placeholder={existing() ? tr("参数名", "Key") : tr("添加参数", "Add parameter")}
                    autoCorrect={false}
                    autoCapitalize="none"
                    submitBehavior="submit"
                    onSubmit={() => {
                      if (!existing()) return;
                      if (multipart() && row().file) nextName();
                      else valueInput?.focus();
                    }}
                    class="h-8 px-2 text-[13px] text-foreground rounded focus:bg-primary/5"
                  />
                </View>
                <If when={existing()}>
                  <View class="min-w-0" style={{ flex: formColumns[1].flex }}>
                    <If when={multipart() && row().file} else={
                      <Input
                        testID={`body-field-value-${index()}`}
                        ref={(input) => { valueInput = input; }}
                        value={row().value ?? ""}
                        onChange={(e) => patch(index(), { value: e.value })}
                        placeholder={tr("参数值", "Value")}
                        autoCorrect={false}
                        autoCapitalize="none"
                        submitBehavior="submit"
                        onSubmit={nextName}
                        class="h-8 px-2 text-[13px] text-foreground rounded focus:bg-primary/5"
                      />
                    }>
                      <FileButton inline id={`body-field-file-${index()}`} file={row().file} onPick={(file) => patch(index(), { file })} />
                    </If>
                  </View>
                  <View class="min-w-0" style={{ flex: formColumns[2].flex }}>
                    <If when={multipart()} else={<Text class="px-2 text-xs text-muted-foreground">{tr("文本", "Text")}</Text>}>
                      <AppSelect
                        testID={`body-field-type-${index()}`}
                        value={row().file ? "file" : "text"}
                        options={[
                          { value: "text", title: tr("文本", "Text") },
                          { value: "file", title: tr("文件", "File") },
                        ]}
                        onChange={(value) => {
                          if (value === "text") patch(index(), { file: undefined });
                          if (value === "file" && !row().file) patch(index(), { file: { name: "", type: "", size: 0, base64: "" } });
                        }}
                        trigger={
                          <View class="h-7 px-2 justify-center rounded hover:bg-accent">
                            <Text class="text-xs text-foreground">
                              {row().file ? tr("文件 ▾", "File ▾") : tr("文本 ▾", "Text ▾")}
                            </Text>
                          </View>
                        }
                      />
                    </If>
                  </View>
                  <View class="min-w-0" style={{ flex: formColumns[3].flex }}>
                    <Input
                      testID={`body-field-description-${index()}`}
                      value={row().description ?? ""}
                      onChange={(e) => patch(index(), { description: e.value })}
                      placeholder={tr("说明", "Description")}
                      submitBehavior="submit"
                      onSubmit={nextName}
                      class="h-8 px-2 text-[13px] text-foreground rounded focus:bg-primary/5"
                    />
                  </View>
                  <Button
                    accessibilityLabel={tr("删除参数", "Delete parameter")}
                    testID={`body-field-remove-${index()}`}
                    onPress={() => replace(rows().filter((_, i) => i !== index()))}
                    class="size-8 rounded hover:bg-destructive/10 items-center justify-center"
                  >
                    <Text class="text-sm text-muted-foreground">×</Text>
                  </Button>
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>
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
