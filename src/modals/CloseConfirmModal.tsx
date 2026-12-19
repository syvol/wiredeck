//! Progressive Close Confirmation Dialog (`Cmd+W` Step 2 & Step 3):
//! - Step 1: closes active tab directly (handled in `handleProgressiveClose`)
//! - Step 2: when all tabs are closed, asks confirmation before closing the active project
//! - Step 3: when no project is open, asks confirmation before quitting Wiredeck

import { Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import { Application, isAvailable } from "nsh/desktop";
import { closeConfirmKind, closeCurrentProject, project } from "../state/store";

export function CloseConfirmModal() {
  const dismiss = () => closeConfirmKind.set(null);

  return (
    <Dialog
      open={closeConfirmKind() !== null}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) dismiss();
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="close-confirm-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[440px] max-w-[90%] bg-card border border-border rounded-xl shadow-2xl p-4 gap-3"
      >
        <If when={closeConfirmKind() === "project"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">确认关闭当前项目？</Text>
            <Text class="text-xs text-muted-foreground">
              即将关闭项目「{project()?.name ?? "当前项目"}」。已保存的 YAML 资产与本地 SQLite 调试草稿均已安全持久化，随时可在项目中心重新打开。
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismiss}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">取消</Text>
            </Button>
            <Button
              testID="close-confirm-project-btn"
              onPress={() => closeCurrentProject()}
              class="h-8 px-4 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs font-semibold text-white">确认关闭项目</Text>
            </Button>
          </View>
        </If>

        <If when={closeConfirmKind() === "app"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">确认退出 Wiredeck？</Text>
            <Text class="text-xs text-muted-foreground">
              当前所有标签页与项目均已关闭，确认退出 Wiredeck 应用吗？
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismiss}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">取消</Text>
            </Button>
            <Button
              testID="close-confirm-quit-btn"
              onPress={() => {
                dismiss();
                if (isAvailable) Application.quit();
              }}
              class="h-8 px-4 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs font-semibold text-white">确认退出应用</Text>
            </Button>
          </View>
        </If>
      </View>
    </Dialog>
  );
}
