//! Code editor wrapper around NSH native `<Editor>` providing:
//! - Live `{{var}}` environment/secret/runtime variable autocomplete (with source layer & preview)
//! - Dynamic template functions (`{{$uuid}}`, `{{$timestamp}}`, `{{$hmacSha256}}`, ...)
//! - Live `EditorDecoration[]` highlighting defined `{{var}}`, built-in `{{$fn}}`, and undefined variables (red underline)
//! - Hover preview (`onHover`) showing resolved variable source/value and Schema/Proto field descriptions
//! - Real-time JSON Schema validation diagnostics

import { computed, effect, signal, Text, View } from "nsh";
import {
  Button,
  Editor,
  type EditorCompletionItem,
  type EditorCompletionRequest,
  type EditorDecoration,
  type EditorDiagnostic,
  type EditorHoverEvent,
  type EditorRef,
} from "nsh/base";
import type { KvParam, SchemaDiagnostic } from "wiredeck-native";
import { project } from "../state/store";

export interface SmartCodeEditorProps {
  testID?: string;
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
  // Let the native editor own typing and selection. Echoing a previous change
  // through a controlled value can overwrite keystrokes queued in the same frame.
  const initialValue = props.value();
  let editorValue = initialValue;
  effect(() => {
    const next = props.value();
    if (!props.readOnly && next !== editorValue && editorRef) {
      editorValue = next;
      editorRef.setValue(next);
    }
  });
  const hoverHint = signal<string>("");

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

  // Live `{{var}}` semantic decorations (M2: highlight defined, built-in, and undefined vars)
  const editorDecorations = computed<EditorDecoration[]>(() => {
    const text = props.value() ?? "";
    if (!text.includes("{{")) return [];
    const resolvedMap = new Set(
      (project()?.resolvedVariables ?? []).map((rv) => rv.key ?? "").filter(Boolean),
    );
    const out: EditorDecoration[] = [];
    const lines = text.split("\n");
    const re = /\{\{([^}]+)\}\}/g;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const line = lines[lineIdx];
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        const inner = (m[1] ?? "").trim();
        const startCol = m.index;
        const endCol = m.index + m[0].length;
        const isBuiltin = inner.startsWith("$");
        const isDefined = resolvedMap.has(inner);
        out.push({
          range: {
            start: { line: lineIdx, column: startCol },
            end: { line: lineIdx, column: endCol },
          },
          class: isBuiltin
            ? "text-emerald-500 font-semibold"
            : isDefined
              ? "text-primary font-semibold"
              : "text-destructive underline font-semibold",
        });
      }
    }
    return out;
  });

  const handleHover = (ev: EditorHoverEvent) => {
    const text = props.value() ?? "";
    const lines = text.split("\n");
    const lineText = lines[ev.position.line] ?? "";
    const col = ev.position.column;

    // 1. Check if pointer rests inside a `{{...}}` template token
    const varRe = /\{\{([^}]+)\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = varRe.exec(lineText)) !== null) {
      if (col >= m.index && col <= m.index + m[0].length) {
        const inner = (m[1] ?? "").trim();
        if (inner.startsWith("$")) {
          hoverHint.set(`⚡ 动态函数 {{${inner}}}（发包时由 Rust 引擎实时计算）`);
          return;
        }
        const found = (project()?.resolvedVariables ?? []).find((rv) => rv.key === inner);
        if (found) {
          const valPreview = found.secret ? "•••••••• (已隐藏)" : (found.value ?? "");
          hoverHint.set(`变量 {{${inner}}} → [${found.source}] ${valPreview}`);
        } else {
          hoverHint.set(`⚠️ 未定义变量 {{${inner}}}（可在「环境与密钥」中添加）`);
        }
        return;
      }
    }

    // 2. Check if pointer rests on a JSON Schema / `.proto` field name
    const fields = props.schemaFields ? props.schemaFields() : [];
    if (fields.length > 0) {
      const startCol = ev.range.start.column;
      const endCol = ev.range.end.column;
      const word = lineText.slice(startCol, endCol).replace(/^"+|"+$/g, "");
      const matched = fields.find((f) => f.key === word);
      if (matched) {
        hoverHint.set(
          `📖 字段 ${matched.key} (${matched.paramType || "string"}${matched.required ? " *必填" : ""})${matched.description ? ` — ${matched.description}` : ""}`,
        );
        return;
      }
    }

    if (ev.diagnostics.length > 0) {
      hoverHint.set(`⚠️ ${ev.diagnostics[0].message}`);
      return;
    }
    hoverHint.set("");
  };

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
            <If when={Boolean(hoverHint())}>
              <Text class="text-[10px] font-mono text-primary line-clamp-1">
                {hoverHint()}
              </Text>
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
        testID={props.testID}
        ref={(r) => {
          editorRef = r;
        }}
        value={props.readOnly ? props.value() : undefined}
        defaultValue={props.readOnly ? undefined : initialValue}
        language={props.language ? props.language() : "json"}
        readOnly={props.readOnly ?? false}
        placeholder={
          props.placeholder ??
          (props.readOnly ? "暂无内容" : "输入内容，键入 {{ 触发环境变量与函数自动补全...")
        }
        lineNumbers={true}
        folding={true}
        softWrap={true}
        fontSize={12.5}
        lineHeight={19}
        completion={!props.readOnly}
        completionTriggerCharacters={["{", "\""]}
        diagnostics={editorDiagnostics()}
        decorations={editorDecorations()}
        onHover={handleHover}
        onHoverEnd={() => hoverHint.set("")}
        onCompletionRequest={handleCompletionRequest}
        onChange={(e) => {
          if (e.value === editorValue) return;
          editorValue = e.value;
          if (!props.readOnly && props.onChange) {
            props.onChange(e.value);
          }
        }}
        class="flex-1 bg-card"
      />
    </View>
  );
}
