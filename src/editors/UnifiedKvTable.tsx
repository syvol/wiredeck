//! Mode-aware unified KV Parameter table:
//! - Blended mode (`showDocMeta = true`): renders Debug columns (`✓`, `Key`, `Value` with automatic `<Select>` for enum params)
//!   side-by-side with Spec documentation columns (`类型/必填`, `说明与枚举`).
//! - Zen Debug / Split-Right mode (`showDocMeta = false`): compact Key/Value editor only.

import { Scroll, Text, View } from "nsh";
import { Button, Checkbox, Input, Select } from "nsh/base";
import type { KvParam } from "wiredeck-native";

export interface UnifiedKvTableProps {
  rows: () => KvParam[];
  showDocMeta: () => boolean;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  emptyLabel?: string;
  onChange: (nextRows: KvParam[], editedSpecMeta: boolean) => void;
}

export function UnifiedKvTable(props: UnifiedKvTableProps) {
  const updateRow = (
    idx: number,
    patch: Partial<KvParam>,
    isSpecMeta: boolean,
  ) => {
    const next = props.rows().map((row, i) =>
      i === idx ? { ...row, ...patch } : row,
    );
    props.onChange(next, isSpecMeta);
  };

  const removeRow = (idx: number) => {
    const next = props.rows().filter((_, i) => i !== idx);
    props.onChange(next, false);
  };

  const addRow = () => {
    const next: KvParam[] = [
      ...props.rows(),
      {
        key: "",
        value: "",
        enabled: true,
        paramType: "string",
        required: false,
        description: "",
        example: "",
        enumValues: [],
      },
    ];
    props.onChange(next, false);
  };

  return (
    <View class="flex-1 flex-col bg-card border border-border rounded-md overflow-hidden">
      {/* Header Row */}
      <View class="flex-row items-center bg-muted/60 border-b border-border px-2 py-1.5 gap-2">
        <View class="w-6 items-center">
          <Text class="text-[11px] font-semibold text-muted-foreground">✓</Text>
        </View>
        <View class="flex-1 min-w-28">
          <Text class="text-[11px] font-semibold text-muted-foreground">参数名 (Key)</Text>
        </View>
        <View class="flex-1 min-w-36">
          <Text class="text-[11px] font-semibold text-muted-foreground">调试值 (Value)</Text>
        </View>
        <If when={props.showDocMeta()}>
          <View class="w-28">
            <Text class="text-[11px] font-semibold text-muted-foreground">类型 / 必填</Text>
          </View>
          <View class="flex-1 min-w-40">
            <Text class="text-[11px] font-semibold text-muted-foreground">文档说明与枚举 (Spec)</Text>
          </View>
        </If>
        <View class="w-7" />
      </View>

      <Scroll class="flex-1">
        <If
          when={props.rows().length > 0}
          else={
            <View class="px-3 py-4 items-center justify-center">
              <Text class="text-xs text-muted-foreground">
                {props.emptyLabel ?? "暂无参数，点击下方添加"}
              </Text>
            </View>
          }
        >
          <Each of={props.rows()} key="index">
            {(row, idx) => (
              <View class="flex-row items-center border-b border-border/60 px-2 py-1 gap-2">
                <View class="w-6 items-center justify-center">
                  <Checkbox
                    checked={row().enabled ?? true}
                    onChange={(e) => updateRow(idx(), { enabled: e.checked }, false)}
                    class="items-center justify-center"
                    indicatorClass="size-4 rounded border border-input bg-background checked:bg-primary checked:border-primary items-center justify-center"
                    indicator={
                      <If when={row().enabled ?? true}>
                        <Text class="text-[10px] font-bold text-primary-foreground">✓</Text>
                      </If>
                    }
                  />
                </View>

                <View class="flex-1 min-w-28">
                  <Input
                    value={row().key ?? ""}
                    placeholder={props.keyPlaceholder ?? "key"}
                    onChange={(e) => updateRow(idx(), { key: e.value }, false)}
                    class="h-7 px-2 text-xs font-mono text-foreground bg-background border border-border rounded"
                  />
                </View>

                <View class="flex-1 min-w-36">
                  <If
                    when={(row().enumValues ?? []).length > 0}
                    else={
                      <Input
                        value={row().value ?? ""}
                        placeholder={row().example || props.valuePlaceholder || "{{var}}"}
                        onChange={(e) => updateRow(idx(), { value: e.value }, false)}
                        class="h-7 px-2 text-xs font-mono text-foreground bg-background border border-border rounded"
                      />
                    }
                  >
                    <Select
                      value={row().value || null}
                      items={(row().enumValues ?? []).map((v) => ({ value: v, title: v }))}
                      onChange={(e) => {
                        if (e.value !== null) updateRow(idx(), { value: e.value }, false);
                      }}
                      trigger={
                        <View class="h-7 px-2 flex-row items-center justify-between bg-background border border-primary/50 rounded">
                          <Text class="text-xs font-mono text-foreground">
                            {row().value || row().enumValues?.[0] || "选择枚举"}
                          </Text>
                          <Text class="text-[10px] text-muted-foreground">▾</Text>
                        </View>
                      }
                      popupClass="bg-popover border border-border rounded-md shadow-md py-1"
                      listClass="max-h-48"
                      itemClass="px-2.5 py-1 text-xs font-mono text-popover-foreground focus:bg-accent selected:text-primary"
                    />
                  </If>
                </View>

                <If when={props.showDocMeta()}>
                  <View class="w-28 flex-row items-center gap-1">
                    <Select
                      value={row().paramType || "string"}
                      items={[
                        { value: "string", title: "string" },
                        { value: "integer", title: "integer" },
                        { value: "number", title: "number" },
                        { value: "boolean", title: "boolean" },
                        { value: "enum", title: "enum" },
                      ]}
                      onChange={(e) => {
                        if (e.value) updateRow(idx(), { paramType: e.value }, true);
                      }}
                      trigger={
                        <View class="h-7 px-1.5 flex-row items-center bg-muted/50 border border-border rounded">
                          <Text class="text-[11px] font-mono text-foreground">
                            {row().paramType || "string"}
                          </Text>
                        </View>
                      }
                      popupClass="bg-popover border border-border rounded-md shadow-md py-1"
                      itemClass="px-2 py-1 text-xs font-mono text-popover-foreground focus:bg-accent"
                    />
                    <Button
                      onPress={() => updateRow(idx(), { required: !(row().required ?? false) }, true)}
                      class={
                        row().required
                          ? "h-6 px-1.5 rounded bg-destructive/15 border border-destructive/40 items-center justify-center"
                          : "h-6 px-1.5 rounded bg-muted border border-border items-center justify-center"
                      }
                    >
                      <Text
                        class={
                          row().required
                            ? "text-[10px] font-semibold text-destructive"
                            : "text-[10px] text-muted-foreground"
                        }
                      >
                        {row().required ? "*必填" : "选填"}
                      </Text>
                    </Button>
                  </View>

                  <View class="flex-1 min-w-40">
                    <Input
                      value={row().description ?? ""}
                      placeholder="字段说明 / 业务约束"
                      onChange={(e) => updateRow(idx(), { description: e.value }, true)}
                      class="h-7 px-2 text-xs text-muted-foreground bg-background/70 border border-border/70 rounded"
                    />
                  </View>
                </If>

                <View class="w-7 items-center justify-center">
                  <Button
                    onPress={() => removeRow(idx())}
                    class="size-6 rounded hover:bg-destructive/15 items-center justify-center"
                  >
                    <Text class="text-xs text-muted-foreground">×</Text>
                  </Button>
                </View>
              </View>
            )}
          </Each>
        </If>
      </Scroll>

      <View class="flex-row items-center justify-between px-2 py-1 bg-muted/30 border-t border-border">
        <Button
          onPress={addRow}
          class="px-2 py-1 rounded bg-secondary hover:bg-accent border border-border"
        >
          <Text class="text-[11px] font-medium text-secondary-foreground">+ 添加参数</Text>
        </Button>
        <If when={props.showDocMeta()}>
          <Text class="text-[10px] text-muted-foreground">
            修改 Value 仅存本地草稿 · 修改类型/说明将标记为文档 Spec 变更
          </Text>
        </If>
      </View>
    </View>
  );
}
