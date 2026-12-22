import { signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { VisualSchemaEditor } from "../editors/VisualSchemaTree";
import { editSchemaTab, saveSchemaTab, type SchemaTab } from "../state/store";

export function SchemaEditor(props: { tab: () => SchemaTab }) {
  const schema = () => props.tab().schema;
  const showRawJson = signal(false);

  return (
    <View testID="schema-editor" class="flex-1 min-h-0 min-w-0 gap-2.5 p-3 bg-background">
      <View class="flex-row items-center gap-2">
        <View class="bg-violet-500/10 rounded-md px-2 py-1">
          <Text class="text-xs font-semibold text-violet-600 dark:text-violet-400">模型</Text>
        </View>
        <Input
          testID="schema-name-input"
          value={schema().name ?? ""}
          placeholder="模型名称"
          onChange={(e) => editSchemaTab(props.tab().id, { name: e.value })}
          class="flex-1 min-w-0 h-8 px-2 rounded-md border border-input bg-card text-foreground text-sm font-semibold"
        />
        <Button
          testID="schema-raw-toggle-btn"
          onPress={() => showRawJson.update((v) => !v)}
          class={
            showRawJson()
              ? "h-8 px-2.5 items-center justify-center rounded-md bg-primary/15 border border-primary/40 shrink-0"
              : "h-8 px-2.5 items-center justify-center rounded-md bg-secondary hover:bg-accent border border-border shrink-0"
          }
        >
          <Text
            class={
              showRawJson()
                ? "text-xs font-medium text-primary"
                : "text-xs text-secondary-foreground"
            }
          >
            {showRawJson() ? "可视化字段" : "JSON 源码"}
          </Text>
        </Button>
        <Button
          testID="schema-save-btn"
          disabled={props.tab().saving || !props.tab().hasDraft}
          onPress={() => void saveSchemaTab(props.tab().id)}
          class="h-8 px-3 items-center justify-center rounded-md bg-primary disabled:opacity-50 shrink-0"
        >
          <Text class="text-xs font-semibold text-primary-foreground">
            {props.tab().saving ? "保存中…" : "保存 YAML  ⌘S"}
          </Text>
        </Button>
      </View>
      <Input
        testID="schema-description-input"
        value={schema().description ?? ""}
        placeholder="模型描述（可选）"
        onChange={(e) => editSchemaTab(props.tab().id, { description: e.value })}
        class="h-8 px-2 rounded-md bg-card border border-input text-xs text-foreground"
      />
      <If when={props.tab().error}>
        <Text class="text-xs text-destructive line-clamp-2">{props.tab().error}</Text>
      </If>
      <If
        when={showRawJson()}
        else={
          <VisualSchemaEditor
            schemaJson={() => schema().schemaJson ?? "{}"}
            onChange={(schemaJson) => editSchemaTab(props.tab().id, { schemaJson })}
          />
        }
      >
        <SmartCodeEditor
          testID="schema-json-editor"
          value={() => schema().schemaJson ?? "{}"}
          language={() => "json"}
          toolbarLabel="JSON Schema"
          onChange={(schemaJson) => editSchemaTab(props.tab().id, { schemaJson })}
        />
      </If>
      <View class="flex-row items-center gap-2">
        <Text class="text-[11px] text-muted-foreground font-mono flex-1 line-clamp-1">
          {schema().relPath || "新模型 · schemas/"}
        </Text>
        <Text class="text-[11px] text-muted-foreground">{props.tab().hasDraft ? "未保存" : "已保存"}</Text>
      </View>
    </View>
  );
}
