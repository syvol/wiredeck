import { colorScheme, computed, linkedSignal, Scroll, Text, token, View } from "nsh";
import { Button, Popover, Tooltip } from "nsh/base";
import { tr } from "../i18n";
import {
  activeEnvId,
  activeEnvironment,
  envModalOpen,
  project,
  switchEnvironment,
  workspaceKey,
} from "../state/store";
import { TitleIcon } from "./TitleIcon";

export function StatusDot(props: { color?: string }) {
  return (
    <View class="w-[13px] h-[13px] items-center justify-center shrink-0">
      <View
        class="absolute inset-0 rounded-full opacity-[0.14]"
        style={{ backgroundColor: props.color || "#64748b" }}
      />
      <View class="w-[7px] h-[7px] rounded-full" style={{ backgroundColor: props.color || "#64748b" }} />
    </View>
  );
}

export function EnvironmentSwitcher() {
  const open = linkedSignal<boolean>(() => {
    workspaceKey();
    return false;
  });
  const label = computed(() => activeEnvironment()?.name || activeEnvId() || tr("无环境", "No Env"));
  const manage = () => {
    open.set(false);
    envModalOpen.set(true);
  };

  return (
    <View testID="workbench-environment" class="shrink-0">
      <Popover
        open={open()}
        onOpenChange={(e) => open.set(e.open)}
        placement="bottom"
        align="end"
        offset={7}
        popupClass="bg-popover border border-border/70 rounded-xl shadow-xl"
        trigger={
          <View
            testID="env-switcher"
            accessibilityLabel={`${tr("切换环境", "Switch environment")}，${label()}`}
            class="h-[30px] flex-row items-center pl-2.5 pr-8 gap-2 rounded-md bg-card border border-border/80 hover:border-primary/50 focus-visible:border-primary"
          >
            <Text
              class={/^(prod|production)$/i.test(activeEnvId())
                ? "text-xs font-semibold text-destructive line-clamp-1 max-w-[168px]"
                : "text-xs font-semibold text-foreground line-clamp-1 max-w-[168px]"}
            >
              {label()}
            </Text>
            <TitleIcon testID="env-chevron" name="chevron" size={14} />
          </View>
        }
      >
        <View testID="env-switcher-popover" class="w-60 p-1.5">
          <Scroll class="max-h-[380px]">
            <Each of={project()?.environments ?? []} key={(env) => env.id ?? ""}>
              {(env) => (
                <Button
                  testID={`switch-env-${env().id}`}
                  onPress={() => {
                    const target = env().id;
                    open.set(false);
                    if (target && target !== activeEnvId()) void switchEnvironment(target);
                  }}
                  selected={env().id === activeEnvId()}
                  class="px-2 h-9 rounded-md hover:bg-accent selected:bg-primary/10 flex-row items-center gap-2"
                >
                  <StatusDot color={env().color} />
                  <Text class="text-xs font-medium text-foreground min-w-0 flex-1 line-clamp-1">{env().name || env().id}</Text>
                  <If when={env().id === activeEnvId()}><TitleIcon name="check" size={15} color={token("primary")} /></If>
                </Button>
              )}
            </Each>
          </Scroll>
          <View class="h-px bg-border/60 mx-1 my-1" />
          <Button onPress={manage} class="h-8 px-2 flex-row gap-2 items-center rounded-md hover:bg-accent">
            <TitleIcon name="key" />
            <Text class="text-xs font-medium text-foreground">
              {tr("管理环境与密钥…", "Manage Environments & Secrets…")}
            </Text>
          </Button>
        </View>
      </Popover>
      <Button
        testID="env-manager-btn"
        accessibilityLabel={tr("环境与密钥", "Environments & Secrets")}
        tooltip={
          <Tooltip placement="bottom" class="bg-popover border border-border px-2 py-1 rounded-md shadow-md">
            <Text class="text-xs text-popover-foreground">{tr("环境与密钥", "Environments & Secrets")}</Text>
          </Tooltip>
        }
        onPress={manage}
        class="absolute right-1 top-[3px] size-6 items-center justify-center rounded hover:bg-cyan-500/10 focus-visible:bg-cyan-500/10"
      >
        <TitleIcon name="key" size={16} color={colorScheme() === "dark" ? "#58d8f4" : "#0891b2"} />
      </Button>
    </View>
  );
}
