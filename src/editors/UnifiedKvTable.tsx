//! Mode-aware unified KV Parameter table:
//! - Blended mode (`showDocMeta = true`): renders Debug columns (`✓`, `Key`, `Value` with automatic `<Select>` for enum params + custom value override)
//!   side-by-side with Spec documentation columns (`类型/必填`, `说明与枚举`).
//! - Zen Debug / Split-Right mode (`showDocMeta = false`): compact Key/Value editor only.
//! - Body forms share the same grid, with text/file values and draft-only field metadata.
//! - Prominent top/empty/inline `+ 添加` actions and `批量编辑` (`key: value`) for effortless custom Query/Header authoring.

import { computed, type InputRef, Scroll, signal, Text, View, type ViewStyle } from "nsh";
import { Button, Checkbox, Input } from "nsh/base";
import type { KvParam } from "wiredeck-native";
import { tr } from "../i18n";
import type { InheritedKvRow } from "../state/store";
import { AppSelect } from "./AppSelect";
import { FileButton, type FileValue } from "./FileButton";

export interface KvTableRow extends KvParam {
  file?: FileValue;
}

export interface UnifiedKvTableProps {
  rows: () => KvTableRow[];
  formMode?: "multipart" | "urlencoded";
  inheritedRows?: () => InheritedKvRow[];
  showDocMeta: () => boolean;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  emptyLabel?: string;
  addLabel?: string;
  testIDPrefix?: string;
  onChange: (nextRows: KvTableRow[], editedSpecMeta: boolean) => void;
}

export function UnifiedKvTable(props: UnifiedKvTableProps) {
  const bulkMode = signal(false);
  const bulkText = signal("");
  const showInherited = signal(true);
  const customEnumRows = signal<Record<number, boolean>>({});

  const keyInputs: InputRef[] = [];
  let focusOnMount = -1;
  const rowID = (field: string, index: number) =>
    props.testIDPrefix ? `${props.testIDPrefix}-${field}-${index}` : undefined;
  const isFile = (row: KvTableRow) => props.formMode === "multipart" && !!row.file;
  const newRow = (key = "", value = "", enabled = true): KvTableRow =>
    props.formMode
      ? { key, value, enabled }
      : { key, value, enabled, paramType: "string", required: false, description: "", example: "", enumValues: [] };

  const updateRow = (
    idx: number,
    patch: Partial<KvTableRow>,
    isSpecMeta: boolean,
  ) => {
    const next = props.rows().map((row, i) =>
      i === idx ? { ...row, ...patch } : row,
    );
    props.onChange(next, isSpecMeta);
  };

  const typeOptions = computed(() => props.formMode ? [
    { value: "text", title: tr("文本", "Text") },
    { value: "file", title: tr("文件", "File") },
  ] : ["string", "integer", "number", "boolean", "enum"].map((value) => ({ value, title: value })));
  const rowType = (row: KvTableRow) => {
    if (!props.formMode) return row.paramType || "string";
    return isFile(row) ? "file" : "text";
  };
  const changeType = (idx: number, value: string | null) => {
    if (!value || value === rowType(props.rows()[idx])) return;
    if (props.formMode === "multipart") {
      const file = value === "file" ? { name: "", type: "", size: 0, base64: "" } : undefined;
      updateRow(idx, { file }, false);
    } else {
      updateRow(idx, { paramType: value }, true);
    }
  };

  const removeRow = (idx: number) => {
    const next = props.rows().filter((_, i) => i !== idx);
    props.onChange(next, false);
  };

  const addRow = () => {
    if (props.formMode) focusOnMount = props.rows().length;
    bulkMode.set(false);
    props.onChange([...props.rows(), newRow()], false);
  };

  const openBulkEditor = () => {
    const lines = props.rows().filter((row) => !isFile(row)).map((r) => {
      const prefix = r.enabled === false ? "# " : "";
      return `${prefix}${r.key ?? ""}: ${r.value ?? ""}`;
    });
    bulkText.set(lines.join("\n"));
    bulkMode.set(true);
  };

  const applyBulkEditor = () => {
    // Repeated keys are valid. Match their metadata in order, independently of files.
    const existingByKey = new Map<string, KvTableRow[]>();
    const files: [number, KvTableRow][] = [];
    props.rows().forEach((row, index) => {
      if (isFile(row)) {
        files.push([index, row]);
      } else if (row.key) {
        const entries = existingByKey.get(row.key) ?? [];
        entries.push(row);
        existingByKey.set(row.key, entries);
      }
    });
    const parsed: KvTableRow[] = [];
    for (const rawLine of bulkText().split("\n")) {
      const trimmed = rawLine.trimStart();
      const enabled = !trimmed.startsWith("#");
      const line = enabled ? trimmed : trimmed.slice(1).trimStart();
      const sep = line.search(/[:=]/);
      const key = (sep < 0 ? line : line.slice(0, sep)).trim();
      if (!key) continue;
      const rawValue = sep < 0 ? "" : line.slice(sep + 1);
      const value = props.formMode ? rawValue.replace(/^ /, "") : rawValue.trim();
      const prev = existingByKey.get(key)?.shift();
      parsed.push(prev ? { ...prev, value, enabled } : newRow(key, value, enabled));
    }
    for (const [index, row] of files) parsed.splice(index, 0, row);
    props.onChange(parsed, false);
    bulkMode.set(false);
  };

  const addButtonLabel = () => props.addLabel ?? tr("+ 添加参数", "+ Add Param");
  const showDocColumns = () => props.showDocMeta() && !bulkMode();
  const tableWidth = signal(0);
  const compactHeader = () => tableWidth() < 800;
  const wrapForm = () => !!props.formMode && tableWidth() > 0 && tableWidth() < 645;
  const stackForm = () => wrapForm() && tableWidth() < 475;
  // Keep the same inputs mounted when a split pane is resized.
  const rowLayout = (): ViewStyle | undefined => wrapForm() ? {
    display: "grid",
    gridTemplateColumns: stackForm()
      ? "24px minmax(0, 1fr) 100px 28px"
      : "24px minmax(0, 1fr) minmax(0, 1fr) 112px 28px",
    rowGap: 4,
  } : undefined;
  const actionWidth = signal(0);
  const lastHeading = () => {
    if (!showDocColumns()) return compactHeader() ? tr("值", "Value") : tr("调试值 (Value)", "Value");
    if (props.formMode) return tr("说明", "Description");
    return compactHeader() ? tr("说明", "Docs") : tr("文档说明与枚举", "Description & Enum");
  };

  return (
    <View class="flex-1 flex-col bg-card border border-border rounded-md overflow-hidden">
      {/* Header Row with Always-Visible Bulk Edit + Add Custom Parameter Actions */}
      <View
        onLayout={(e) => tableWidth.set(e.bounds.size.width)}
        class="flex-row items-center bg-muted/60 border-b border-border px-2 py-1 gap-2"
      >
        <View class="w-6 items-center shrink-0">
          <Text class="text-[11px] font-semibold text-muted-foreground">✓</Text>
        </View>
        <View class="flex-1 min-w-0">
          <Text class="text-[11px] font-semibold text-muted-foreground line-clamp-1">
            {tr("参数名 (Key)", "Key")}
          </Text>
        </View>
        <If when={showDocColumns() && !stackForm()}>
          <View class="flex-1 min-w-0">
            <Text class="text-[11px] font-semibold text-muted-foreground line-clamp-1">
              {tr("调试值 (Value)", "Value")}
            </Text>
          </View>
        </If>
        <If when={showDocColumns() && !wrapForm()}>
          <View class="w-28 shrink-0">
            <Text class="text-[11px] font-semibold text-muted-foreground line-clamp-1">
              {tr("类型 / 必填", "Type / Req")}
            </Text>
          </View>
        </If>
        {/* Last heading shares the row's remove gutter (w-7 + gap-2) with the actions. */}
        <View
          class="flex-row items-center justify-end gap-1"
          style={wrapForm()
            ? { minWidth: stackForm() ? 0 : 148 }
            : { flex: "1 1 36px", minWidth: actionWidth() + 40 }}
        >
          <If when={!wrapForm()}>
            <Text class="flex-1 min-w-0 text-[11px] font-semibold text-muted-foreground line-clamp-1">
              {lastHeading()}
            </Text>
          </If>
          <View class="flex-row items-center gap-1 shrink-0" onLayout={(e) => actionWidth.set(e.bounds.size.width)}>
            <If when={(props.inheritedRows?.() ?? []).length > 0}>
              <Button
                testID={props.testIDPrefix ? `${props.testIDPrefix}-toggle-inherited-btn` : undefined}
                onPress={() => showInherited.update((v) => !v)}
                class={
                  showInherited()
                    ? "px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 items-center justify-center"
                    : "px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                }
              >
                <Text
                  class={
                    showInherited()
                      ? "text-[10px] font-medium text-sky-600 dark:text-sky-400"
                      : "text-[10px] text-muted-foreground"
                  }
                >
                  {tr(
                    `继承 (${(props.inheritedRows?.() ?? []).length})`,
                    `Inherited (${(props.inheritedRows?.() ?? []).length})`,
                  )}
                </Text>
              </Button>
            </If>
            <Button
              testID={props.testIDPrefix ? `${props.testIDPrefix}-bulk-btn` : undefined}
              onPress={() => (bulkMode() ? applyBulkEditor() : openBulkEditor())}
              class={
                bulkMode()
                  ? "px-2 py-0.5 rounded bg-primary items-center justify-center"
                  : "px-2 py-0.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
              }
            >
              <Text
                class={
                  bulkMode()
                    ? "text-[10px] font-semibold text-primary-foreground"
                    : "text-[10px] text-secondary-foreground"
                }
              >
                {bulkMode() ? tr("应用表格", "Apply") : tr("批量编辑", "Bulk Edit")}
              </Text>
            </Button>
            <Button
              testID={props.testIDPrefix ? `${props.testIDPrefix}-add-btn` : undefined}
              accessibilityLabel={addButtonLabel()}
              onPress={addRow}
              class="px-2 py-0.5 rounded bg-primary/15 hover:bg-primary/25 border border-primary/40 items-center justify-center"
            >
              <Text class="text-[10px] font-semibold text-primary">
                {compactHeader() ? tr("+ 添加", "+ Add") : addButtonLabel()}
              </Text>
            </Button>
          </View>
        </View>
      </View>

      <If
        when={!bulkMode()}
        else={
          <View class="flex-1 flex-col p-2 gap-1.5 min-h-0">
            <Input
              testID={props.testIDPrefix ? `${props.testIDPrefix}-bulk-input` : undefined}
              multiline={true}
              value={bulkText()}
              placeholder={tr(
                "每行一组 key: value（以 # 开头表示禁用该行）\n例如：\nX-Trace-Id: {{$uuid}}\nchannel: web",
                "One key: value pair per line (prefix with # to disable)\nExample:\nX-Trace-Id: {{$uuid}}\nchannel: web",
              )}
              onChange={(e) => bulkText.set(e.value)}
              class="flex-1 p-2 text-xs font-mono bg-background text-foreground border border-input rounded"
            />
            <View class="flex-row items-center justify-between gap-2">
              <Text class="flex-1 min-w-0 text-[10px] text-muted-foreground">
                {props.rows().some(isFile)
                  ? tr("仅编辑文本参数，文件行将保留", "Only text fields are editable. File rows will be kept.")
                  : tr(
                    "支持 `key: value` 或 `key=value`，以 `#` 开头保留为禁用项",
                    "Supports `key: value` or `key=value`; lines starting with `#` stay disabled",
                  )}
              </Text>
              <View class="flex-row items-center gap-1.5 shrink-0">
                <Button
                  testID={props.testIDPrefix ? `${props.testIDPrefix}-bulk-cancel` : undefined}
                  onPress={() => bulkMode.set(false)}
                  class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border"
                >
                  <Text class="text-[11px] text-secondary-foreground">{tr("取消", "Cancel")}</Text>
                </Button>
                <Button
                  onPress={applyBulkEditor}
                  class="px-3 py-1 rounded bg-primary"
                >
                  <Text class="text-[11px] font-semibold text-primary-foreground">
                    {tr("应用到表格", "Apply to Table")}
                  </Text>
                </Button>
              </View>
            </View>
          </View>
        }
      >
        <Scroll class="flex-1">
          {/* Read-only Inherited Rows (Project / Ancestor Folders) with 1-click provenance jump */}
          <If when={showInherited() && (props.inheritedRows?.() ?? []).length > 0}>
            <View class="bg-muted/25 border-b border-border/80">
              <Each of={props.inheritedRows?.() ?? []} key={(r) => `${r.sourceKind}:${r.folderPath ?? ""}:${r.key}`}>
                {(item, idx) => (
                  <View
                    testID={
                      props.testIDPrefix
                        ? `${props.testIDPrefix}-inherited-${idx()}`
                        : undefined
                    }
                    class="flex-row items-center border-b border-border/40 px-2 py-1 gap-2"
                  >
                    <View class="w-6 items-center justify-center shrink-0">
                      <Text class="text-[10px] text-muted-foreground">
                        {item().overridden ? "—" : "↳"}
                      </Text>
                    </View>
                    <View class="flex-1 min-w-28">
                      <Text
                        class={
                          item().overridden
                            ? "text-xs font-mono text-muted-foreground line-through line-clamp-1"
                            : "text-xs font-mono text-muted-foreground line-clamp-1"
                        }
                      >
                        {item().key}
                      </Text>
                    </View>
                    <View class="flex-1 min-w-36">
                      <Text
                        class={
                          item().overridden
                            ? "text-xs font-mono text-muted-foreground/70 line-through line-clamp-1"
                            : "text-xs font-mono text-muted-foreground line-clamp-1"
                        }
                      >
                        {item().value}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1 shrink-0">
                      <If when={item().overridden}>
                        <View class="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30">
                          <Text class="text-[10px] text-amber-600 dark:text-amber-400">
                            {tr("已覆盖", "Overridden")}
                          </Text>
                        </View>
                      </If>
                      <Button
                        testID={
                          props.testIDPrefix
                            ? `${props.testIDPrefix}-inherited-jump-${idx()}`
                            : undefined
                        }
                        onPress={() => item().onJump()}
                        class="px-1.5 py-0.5 rounded bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/30"
                      >
                        <Text class="text-[10px] font-medium text-sky-600 dark:text-sky-400">
                          {item().sourceLabel} ↗
                        </Text>
                      </Button>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If
            when={props.rows().length > 0}
            else={
              <View class="px-3 py-6 items-center justify-center gap-2.5">
                <Text class="text-xs text-muted-foreground">
                  {props.emptyLabel ?? tr("暂无参数", "No parameters")}
                </Text>
                <Button
                  testID={props.testIDPrefix ? `${props.testIDPrefix}-empty-add-btn` : undefined}
                  onPress={addRow}
                  class="px-3 py-1.5 rounded-md bg-primary/15 hover:bg-primary/25 border border-primary/40 items-center justify-center"
                >
                  <Text class="text-xs font-semibold text-primary">{addButtonLabel()}</Text>
                </Button>
              </View>
            }
          >
            <View>
              <Each of={props.rows()} key="index">
                {(row, idx) => {
                  let valueInput: InputRef | undefined;
                  const nextKey = () => {
                    if (idx() + 1 < props.rows().length) keyInputs[idx() + 1]?.focus();
                    else if (row().key || row().value || row().file) addRow();
                  };
                  const hasEnums = () => !props.formMode && (row().enumValues ?? []).length > 0;
                  const useCustomVal = () => Boolean(customEnumRows()[idx()]);
                  return (
                    <View class="flex-row items-center border-b border-border/60 px-2 py-1 gap-2" style={rowLayout()}>
                      <View class="w-6 items-center justify-center shrink-0">
                        <Checkbox
                          testID={rowID("enabled", idx())}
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

                      <View class={wrapForm() ? "min-w-0" : "flex-1 min-w-28"}>
                        <Input
                          testID={rowID("key", idx())}
                          ref={(input) => {
                            keyInputs[idx()] = input;
                            if (focusOnMount === idx()) {
                              focusOnMount = -1;
                              input.focus();
                            }
                          }}
                          autoCorrect={false}
                          autoCapitalize="none"
                          submitBehavior={props.formMode ? "submit" : undefined}
                          onSubmit={props.formMode ? () => isFile(row()) ? nextKey() : valueInput?.focus() : undefined}
                          value={row().key ?? ""}
                          placeholder={props.keyPlaceholder ?? "key"}
                          onChange={(e) => updateRow(idx(), { key: e.value }, false)}
                          class="h-7 px-2 text-xs font-mono text-foreground bg-background border border-border rounded"
                        />
                      </View>

                      <View
                        class={wrapForm() ? "min-w-0 flex-row items-center gap-1" : "flex-1 min-w-36 flex-row items-center gap-1"}
                        style={stackForm() ? { gridColumn: "2 / -1", gridRow: 2 } : undefined}
                      >
                        <If when={isFile(row())}>
                          <FileButton
                            inline
                            id={rowID("file", idx())}
                            file={row().file}
                            onPick={(file) => updateRow(idx(), { file }, false)}
                          />
                        </If>
                        <If when={!isFile(row()) && (!hasEnums() || useCustomVal())}>
                          <Input
                            testID={rowID(props.formMode ? "value" : "val", idx())}
                            ref={(input) => { valueInput = input; }}
                            value={row().value ?? ""}
                            placeholder={row().example || props.valuePlaceholder || "{{var}}"}
                            autoCorrect={false}
                            autoCapitalize="none"
                            submitBehavior={props.formMode ? "submit" : undefined}
                            onSubmit={props.formMode ? nextKey : undefined}
                            onChange={(e) => updateRow(idx(), { value: e.value }, false)}
                            class="flex-1 h-7 px-2 text-xs font-mono text-foreground bg-background border border-border rounded"
                          />
                        </If>
                        <If when={hasEnums() && !useCustomVal()}>
                          <View class="flex-1 min-w-0">
                            <AppSelect
                              value={row().value || null}
                              options={(row().enumValues ?? []).map((v) => ({ value: v, title: v }))}
                              onChange={(val) => {
                                if (val !== null) updateRow(idx(), { value: val }, false);
                              }}
                              popupClass="min-w-40"
                              trigger={
                                <View class="h-7 px-2 flex-row items-center justify-between bg-background border border-primary/50 hover:bg-accent/50 rounded">
                                  <Text class="text-xs font-mono text-foreground line-clamp-1">
                                    {row().value || row().enumValues?.[0] || tr("选择枚举", "Select enum")}
                                  </Text>
                                  <Text class="text-xs text-muted-foreground shrink-0">▾</Text>
                                </View>
                              }
                            />
                          </View>
                        </If>
                        <If when={hasEnums()}>
                          <Button
                            onPress={() => {
                              const i = idx();
                              customEnumRows.update((prev) => ({ ...prev, [i]: !prev[i] }));
                            }}
                            class="h-7 px-1.5 rounded bg-muted hover:bg-accent border border-border items-center justify-center shrink-0"
                          >
                            <Text class="text-[10px] text-muted-foreground">
                              {useCustomVal() ? tr("枚举", "Enum") : tr("自定义", "Custom")}
                            </Text>
                          </Button>
                        </If>
                      </View>

                      <If when={props.showDocMeta()}>
                        <View class={stackForm() ? "flex-row items-center gap-1" : "w-28 flex-row items-center gap-1 shrink-0"}>
                          <If when={props.formMode === "urlencoded"}>
                            <Text class="px-1.5 text-[11px] font-mono text-muted-foreground">{tr("文本", "Text")}</Text>
                          </If>
                          <If when={props.formMode !== "urlencoded"}>
                            <AppSelect
                              testID={rowID("type", idx())}
                              value={rowType(row())}
                              options={typeOptions()}
                              onChange={(value) => changeType(idx(), value)}
                              popupClass="min-w-32"
                              trigger={
                                <View class="h-7 px-1.5 flex-row items-center gap-1 bg-muted/60 hover:bg-accent border border-border rounded">
                                  <Text class="text-[11px] font-mono text-foreground">
                                    {typeOptions().find((option) => option.value === rowType(row()))?.title ?? rowType(row())}
                                  </Text>
                                  <Text class="text-[10px] text-muted-foreground">▾</Text>
                                </View>
                              }
                            />
                          </If>
                          <Button
                            testID={rowID("required", idx())}
                            onPress={() =>
                              updateRow(idx(), { required: !(row().required ?? false) }, true)
                            }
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
                              {row().required ? tr("*必填", "*Req") : tr("选填", "Opt")}
                            </Text>
                          </Button>
                        </View>

                        <View
                          class={wrapForm() ? "min-w-0" : "flex-1 min-w-32"}
                          style={wrapForm() ? {
                            gridRow: stackForm() ? 3 : 2,
                            gridColumn: stackForm() ? "2 / -1" : "2 / -2",
                          } : undefined}
                        >
                          <Input
                            testID={rowID("description", idx())}
                            value={row().description ?? ""}
                            placeholder={props.formMode ? tr("参数说明", "Description") : tr("字段说明 / 业务约束", "Description / constraints")}
                            submitBehavior={props.formMode ? "submit" : undefined}
                            onSubmit={props.formMode ? nextKey : undefined}
                            onChange={(e) => updateRow(idx(), { description: e.value }, true)}
                            class="h-7 px-2 text-xs text-muted-foreground bg-background/70 border border-border/70 rounded"
                          />
                        </View>
                      </If>

                      <View class="w-7 items-center justify-center shrink-0">
                        <Button
                          testID={rowID("remove", idx())}
                          accessibilityLabel={tr("删除参数", "Delete parameter")}
                          onPress={() => removeRow(idx())}
                          class="size-6 rounded hover:bg-destructive/15 items-center justify-center"
                        >
                          <Text class="text-xs text-muted-foreground">×</Text>
                        </Button>
                      </View>
                    </View>
                  );
                }}
              </Each>

              {/* Inline Row Appender directly beneath existing rows */}
              <View class="px-2 py-1.5">
                <Button
                  testID={props.testIDPrefix ? `${props.testIDPrefix}-inline-add-btn` : undefined}
                  onPress={addRow}
                  class="h-7 px-2.5 rounded border border-dashed border-border hover:border-primary/50 hover:bg-accent/40 flex-row items-center justify-center"
                >
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {tr("+ 添加一行自定义参数", "+ Add Custom Parameter")}
                  </Text>
                </Button>
              </View>
            </View>
          </If>
        </Scroll>
      </If>
    </View>
  );
}
