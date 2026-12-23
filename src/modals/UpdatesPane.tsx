import { appInfo, computed, Text, View } from "nsh";
import { Button, Checkbox } from "nsh/base";
import { appLanguage, tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import { globalSettings, hasWorkInProgress, updateGlobalSettings } from "../state/store";
import { updates } from "../state/updates";

function UpdateButton(props: { id: string; label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Button
      testID={props.id}
      onPress={props.onPress}
      class={props.primary
        ? "h-8 px-3 rounded-md items-center justify-center bg-primary hover:bg-primary/90"
        : "h-8 px-3 rounded-md items-center justify-center bg-secondary border border-border hover:bg-accent"}
    >
      <Text class={props.primary ? "text-xs font-medium text-primary-foreground" : "text-xs font-medium text-foreground"}>
        {props.label}
      </Text>
    </Button>
  );
}

export function UpdatesPane() {
  const autoCheck = () => globalSettings().checkUpdatesOnStartup !== false;
  const version = updates.version ?? appInfo().version;
  const phase = () => updates.state().phase;
  const release = computed(() => {
    const state = updates.state();
    return "update" in state ? state.update : null;
  });
  const progress = computed(() => {
    const state = updates.state();
    if (state.phase !== "downloading") return null;
    const { received, total } = state.progress;
    return total ? Math.min(100, Math.floor(received * 100 / total)) : null;
  });
  const status = computed(() => {
    const state = updates.state();
    switch (state.phase) {
      case "development": return tr("开发模式下不检查更新", "Update checks are disabled in development.");
      case "idle": return tr("从 GitHub Releases 检查正式版", "Check GitHub Releases for stable versions.");
      case "checking": return tr("正在检查更新…", "Checking for updates…");
      case "current": return tr("已是最新版本", "Wiredeck is up to date.");
      case "available": return tr("发现新版本 ", "New version available · ") + state.update.version;
      case "downloading": {
        const amount = progress() === null
          ? (state.progress.received / 1048576).toFixed(1) + " MB"
          : progress() + "%";
        return tr("正在下载 ", "Downloading ") + state.update.version + " · " + amount;
      }
      case "ready": return state.update.version + tr(" 已下载并通过校验", " is ready to install.");
      case "installing": return tr("正在准备安装…", "Preparing to install…");
      case "scheduled": return tr("将在退出时安装 ", "Will install on quit · ") + state.update.version;
    }
  });

  return (
    <View class="gap-4">
      <View class="p-4 rounded-xl bg-background border border-border gap-3">
        <View class="flex-row items-center gap-3">
          <TitleIcon testID="updates-brand-icon" name="brand" size={32} />
          <View class="flex-1 gap-0.5">
            <Text class="text-sm font-bold text-foreground">Wiredeck {version}</Text>
            <Text testID="update-status" class="text-xs text-muted-foreground">{status()}</Text>
          </View>
          <If when={phase() === "idle" || phase() === "current" || phase() === "available"}>
            <UpdateButton id="update-check" label={tr("检查更新", "Check for Updates")}
              primary={!release()} onPress={() => void updates.check(appLanguage())} />
          </If>
        </View>
        <If when={progress() !== null}>
          <View class="h-1 bg-secondary rounded-full overflow-hidden">
            <View class="h-full bg-primary" style={{ width: `${progress() ?? 0}%` }} />
          </View>
        </If>
        <If when={phase() === "available" && release()?.canInstall === false}>
          <Text class="text-xs text-muted-foreground">
            {tr("当前安装位置不可写，请从发布页下载适合本机的安装包。", "This installation is read-only. Download an installer from the release page.")}
          </Text>
        </If>
        <If when={phase() === "ready" && hasWorkInProgress()}>
          <Text class="text-xs text-muted-foreground">
            {tr("请先保存所有项目中的修改并结束正在执行的请求，或选择退出时安装。", "Save changes and finish running requests in all projects, or install on quit.")}
          </Text>
        </If>
        <If when={Boolean(updates.error())}>
          <Text class="text-xs text-destructive">{tr("更新操作失败 · ", "Update failed · ")}{updates.error()}</Text>
        </If>
        <View class="flex-row items-center gap-2">
          <Button testID="update-release-page" class="h-8 justify-center" onPress={() => void updates.openRelease()}>
            <Text class="text-xs font-medium text-primary">{tr("查看 GitHub 发布页", "View GitHub Release")}</Text>
          </Button>
          <View class="flex-1" />
          <If when={phase() === "available" && release()?.canInstall}>
            <UpdateButton id="update-download" label={tr("下载更新", "Download Update")} primary onPress={() => void updates.download()} />
          </If>
          <If when={phase() === "downloading"}>
            <UpdateButton id="update-cancel" label={tr("取消下载", "Cancel Download")} onPress={updates.cancel} />
          </If>
          <If when={phase() === "ready"}>
            <UpdateButton id="update-on-quit" label={tr("退出时安装", "Install on Quit")} onPress={() => void updates.install("quit")} />
            <If when={!hasWorkInProgress()}>
              <UpdateButton id="update-restart" label={tr("安装并重启", "Install and Restart")} primary
                onPress={() => { if (!hasWorkInProgress()) void updates.install("restart"); }} />
            </If>
          </If>
        </View>
        <If when={Boolean(release()?.notes)}>
          <View class="bg-sidebar p-3 rounded-lg gap-1">
            <Text class="text-xs font-medium text-foreground">{tr("更新内容", "Release notes")}</Text>
            <Text class="text-xs text-muted-foreground">{release()?.notes}</Text>
          </View>
        </If>
      </View>
      <Checkbox
        testID="settings-update-startup"
        checked={autoCheck()}
        onChange={(e) => updateGlobalSettings((s) => ({ ...s, checkUpdatesOnStartup: e.checked }))}
        class="flex-row items-center gap-2"
        indicatorClass="size-4 rounded border border-input bg-card checked:bg-primary items-center justify-center"
        indicator={<If when={autoCheck()}><Text class="text-[10px] text-primary-foreground">✓</Text></If>}
      >
        <Text class="text-xs font-medium text-foreground">
          {tr("启动时自动检查更新", "Automatically check for updates on startup")}
        </Text>
      </Checkbox>
    </View>
  );
}
