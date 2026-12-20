//! Progressive Close Confirmation Dialog (`Cmd+W` Step 2 & Step 3):
//! - Step 1: closes active tab directly (handled in `handleProgressiveClose`)
//! - Step 2: confirms the selected project (including a background project)
//! - Step 3: confirms quitting Wiredeck from the home page

import { Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import { Application, isAvailable } from "nsh/desktop";
import {
  closeConfirmKind,
  closingProject,
  closingSchema,
  discardSchemaTab,
  confirmCloseProject,
  dismissClose,
  hasScratchpads,
  openProjects,
} from "../state/store";

export function CloseConfirmModal() {
  return (
    <Dialog
      open={closeConfirmKind() !== null}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) dismissClose();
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
        <If when={closeConfirmKind() === "schema"}>
          <Text class="text-sm font-semibold text-foreground">放弃对「{closingSchema()?.schema.name}」的修改？</Text>
          <Text class="text-xs text-muted-foreground">模型尚未保存。取消后可以继续编辑或按 ⌘S 保存。</Text>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button testID="close-confirm-cancel-btn" onPress={dismissClose} class="h-8 px-3 rounded bg-secondary items-center justify-center">
              <Text class="text-xs text-foreground">取消</Text>
            </Button>
            <Button testID="discard-schema-btn" onPress={discardSchemaTab} class="h-8 px-3 rounded bg-destructive items-center justify-center">
              <Text class="text-xs text-white">放弃并关闭</Text>
            </Button>
          </View>
        </If>

        <If when={closeConfirmKind() === "project"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">确认关闭项目？</Text>
            <Text class="text-[11px] font-mono text-muted-foreground">{closingProject()?.rootPath}</Text>
            <Text class="text-xs text-muted-foreground">
              关闭「{closingProject()?.name}」会断开该项目的连接，并丢弃未归档的速调请求和未保存的文档修改。已保存的文件和本地调试草稿会保留。
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">取消</Text>
            </Button>
            <Button
              testID="close-confirm-project-btn"
              onPress={confirmCloseProject}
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
              {openProjects().length || hasScratchpads()
                ? "退出会断开所有项目的连接，并丢弃未归档的速调请求和未保存的文档修改。"
                : "当前所有标签页与项目均已关闭，确认退出 Wiredeck 应用吗？"}
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">取消</Text>
            </Button>
            <Button
              testID="close-confirm-quit-btn"
              onPress={() => {
                dismissClose();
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
