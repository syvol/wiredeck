//! Code editor wrapper around NSH native `<Editor>` providing:
//! - Live `{{var}}` environment/secret/runtime variable autocomplete (with source layer & preview)
//! - Dynamic template functions (`{{$uuid}}`, `{{$timestamp}}`, `{{$hmacSha256}}`, ...)
//! - JSON Schema & gRPC `.proto` field completions
//! - Real-time JSON Schema validation diagnostics

import { computed, Text, View } from "nsh";
import {
  Button,
  Editor,
  type EditorCompletionItem,
  type EditorCompletionRequest,
  type EditorDiagnostic,
  type EditorRef,
} from "nsh/base";
import type { KvParam, SchemaDiagnostic } from "wiredeck-native";
import { project } from "../state/store";

export interface SmartCodeEditorProps {
  value: () => string;
  language?: () => string;
  readOnly?: boolean;
  placeholder?: string;
  diagnostics?: () => SchemaDiagnostic[];
  schemaFields?: () => KvParam[];
  onChange?: (val: string) => void;
  showToolbar?: boolean;
  toolbarLabel?: string;
}

const BUILTIN_TEMPLATE_FUNCS: EditorCompletionItem[] = [
  { label: "{{$uuid}}", kind: "function", detail: "UUID v4", insertText: "{{$uuid}}" },
  { label: "{{$timestamp}}", kind: "function", detail: "Unix 秒", insertText: "{{$timestamp}}" },
  { label: "{{$timestampMs}}", kind: "function", detail: "Unix 毫秒", insertText: "{{$timestampMs}}" },
  { label: "{{$isoTimestamp}}", kind: "function", detail: "ISO-8601 UTC", insertText: "{{$isoTimestamp}}" },
  { label: "{{$randomInt(1,100)}}", kind: "function", detail: "随机整数", insertText: "{{$randomInt(1,100)}}" },
  { label: "{{$randomEmail}}", kind: "function", detail: "随机邮箱", insertText: "{{$randomEmail}}" },
  { label: "{{$base64(text)}}", kind: "function", detail: "Base64 编码", insertText: "{{$base64(text)}}" },
  { label: "{{$hmacSha256(msg,secret)}}", kind: "function", detail: "HMAC-SHA256", insertText: "{{$hmacSha256(msg,secret)}}" },
];

export function SmartCodeEditor(props: SmartCodeEditorProps) {
  let editorRef: EditorRef | null = null;

  const editorDiagnostics = computed<EditorDiagnostic[]>(() => {
    const raw = props.diagnostics ? props.diagnostics() : [];
    return raw.map((d) => ({
      range: {
        start: { line: d.line ?? 0, column: d.column ?? 0 },
        end: { line: d.line ?? 0, column: (d.column ?? 0) + 12 },
      },
      severity: d.severity === "error" ? "error" : "warning",
      message: d.message ?? "Schema issue",
      source: "wiredeck-schema",
    }));
  });

  const handleCompletionRequest = (req: EditorCompletionRequest) => {
    if (!editorRef) return;
    const items: EditorCompletionItem[] = [];

    // 1. Live 4-layer resolved variables
    const resolvedVars = project()?.resolvedVariables ?? [];
    for (const rv of resolvedVars) {
      if (!rv.key) continue;
      const preview = rv.secret ? "•••••••• (secret)" : (rv.value ?? "");
      items.push({
        label: `{{${rv.key}}}`,
        kind: "variable",
        detail: `[${rv.source}] ${preview}`,
        documentation: `Source: ${rv.source}\nValue: ${preview}`,
        insertText: req.character === "{" ? `{${rv.key}}}` : `{{${rv.key}}}`,
      });
    }

    // 2. Dynamic template helpers
    for (const fnItem of BUILTIN_TEMPLATE_FUNCS) {
      items.push(fnItem);
    }

    // 3. Schema / Proto fields
    const fields = props.schemaFields ? props.schemaFields() : [];
    for (const f of fields) {
      if (!f.key) continue;
      items.push({
        label: f.key,
        kind: "property",
        detail: `${f.paramType || "string"}${f.required ? " *必填" : ""}`,
        documentation: f.description || undefined,
        insertText: `"${f.key}": `,
      });
    }

    editorRef.presentCompletions(req.id, items, false);
  };

  const formatJson = () => {
    if (props.readOnly || !props.onChange) return;
    try {
      const parsed = JSON.parse(props.value());
      props.onChange(JSON.stringify(parsed, null, 2));
    } catch {
      // keep raw text when invalid JSON
    }
  };

  return (
    <View class="flex-1 flex-col bg-card border border-border rounded-md overflow-hidden">
      <If when={props.showToolbar !== false}>
        <View class="flex-row items-center justify-between px-2.5 py-1 bg-muted/40 border-b border-border">
          <View class="flex-row items-center gap-2">
            <Text class="text-[11px] font-mono text-muted-foreground">
              {props.toolbarLabel ?? (props.language ? props.language() : "json")}
            </Text>
            <If when={editorDiagnostics().length > 0}>
              <View class="px-1.5 py-0.5 rounded bg-destructive/15">
                <Text class="text-[10px] font-medium text-destructive">
                  {editorDiagnostics().length} 处校验提示
                </Text>
              </View>
            </If>
          </View>
          <If when={!props.readOnly && (props.language ? props.language() : "json") === "json"}>
            <Button
              onPress={formatJson}
              class="px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border"
            >
              <Text class="text-[10px] text-secondary-foreground">格式化 JSON</Text>
            </Button>
          </If>
        </View>
      </If>

      <Editor
        ref={(r) => {
          editorRef = r;
        }}
        value={props.value()}
        language={props.language ? props.language() : "json"}
        readOnly={props.readOnly ?? false}
        placeholder={props.placeholder ?? "输入内容，键入 {{ 触发环境变量与函数自动补全..."}
        lineNumbers={true}
        folding={true}
        softWrap={true}
        fontSize={12.5}
        lineHeight={19}
        completion={!props.readOnly}
        completionTriggerCharacters={["{", "\""]}
        diagnostics={editorDiagnostics()}
        onCompletionRequest={handleCompletionRequest}
        onChange={(e) => {
          if (!props.readOnly && props.onChange) {
            props.onChange(e.value);
          }
        }}
        class="flex-1 bg-card"
      />
    </View>
  );
}
