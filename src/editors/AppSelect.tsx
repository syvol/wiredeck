//! Unified desktop `<Select>` wrapper (`AppSelect`):
//! - Always opens cleanly below/beside its trigger (`cover={false}`) rather than covering it on macOS
//! - Single-line rich row rendering with optional color dot, muted subtitle, and `group-selected:` checkmark
//! - Distinct popover surface, crisp border, and visible hover/keyboard-focus highlight in Dark & Light modes

import { Text, View, type JSX } from "nsh";
import { Select, type Align, type Placement, type SelectEntry } from "nsh/base";

export interface AppSelectOption {
  value: string;
  title: string;
  subtitle?: string;
  dotColor?: string;
  badgeColor?: string;
  disabled?: boolean;
}

export interface AppSelectProps {
  testID?: string;
  value?: string | null;
  placeholder?: string;
  options: AppSelectOption[];
  placement?: Placement;
  align?: Align;
  offset?: number;
  margin?: number;
  subtitleBelow?: boolean;
  popupClass?: string;
  listClass?: string;
  disabled?: boolean;
  trigger: JSX.Element;
  onChange: (value: string | null) => void;
}

export function AppSelect(props: AppSelectProps) {
  const optionLookup = (val: string) => props.options.find((o) => o.value === val);

  return (
    <Select
      testID={props.testID}
      value={props.value ?? null}
      placeholder={props.placeholder}
      disabled={props.disabled}
      cover={false}
      placement={props.placement ?? "bottom"}
      align={props.align ?? "start"}
      offset={props.offset ?? 6}
      margin={props.margin ?? 10}
      items={props.options.map((o) => ({
        value: o.value,
        title: o.title,
        disabled: o.disabled,
      }))}
      onChange={(e) => props.onChange(e.value)}
      trigger={props.trigger}
      popupClass={`bg-popover border border-border rounded-lg shadow-2xl p-1 ${props.popupClass ?? "min-w-48"}`}
      listClass={props.listClass ?? "max-h-72 gap-0.5"}
      itemClass="group px-2.5 py-1.5 rounded-md focus:bg-accent selected:bg-primary/15"
      renderItem={(entry: SelectEntry) => {
        const meta = optionLookup(entry.value);
        if (props.subtitleBelow && Boolean(meta?.subtitle)) {
          return (
            <View class="flex-row items-center justify-between w-full gap-3 min-w-0 py-0.5">
              <View class="flex-col gap-0.5 flex-1 min-w-0">
                <View class="flex-row items-center gap-2 min-w-0">
                  <If when={Boolean(meta?.dotColor)}>
                    <View
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: meta?.dotColor || "#3b82f6",
                      }}
                      class="shrink-0"
                    />
                  </If>
                  <Text class="text-xs font-medium text-popover-foreground group-selected:text-primary group-selected:font-semibold line-clamp-1">
                    {entry.title}
                  </Text>
                </View>
                <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
                  {meta?.subtitle}
                </Text>
              </View>
              <Text class="text-xs font-bold text-primary opacity-0 group-selected:opacity-100 shrink-0">
                ✓
              </Text>
            </View>
          );
        }
        return (
          <View class="flex-row items-center justify-between w-full gap-3 min-w-0">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <If when={Boolean(meta?.dotColor)}>
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: meta?.dotColor || "#3b82f6",
                  }}
                  class="shrink-0"
                />
              </If>
              <Text
                style={meta?.badgeColor ? { color: meta.badgeColor } : undefined}
                class={
                  meta?.badgeColor
                    ? "text-xs font-bold font-mono shrink-0"
                    : "text-xs font-medium text-popover-foreground group-selected:text-primary group-selected:font-semibold shrink-0"
                }
              >
                {entry.title}
              </Text>
              <If when={Boolean(meta?.subtitle)}>
                <Text class="text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1">
                  {meta?.subtitle}
                </Text>
              </If>
            </View>
            <Text class="text-xs font-bold text-primary opacity-0 group-selected:opacity-100 shrink-0">
              ✓
            </Text>
          </View>
        );
      }}
    />
  );
}
