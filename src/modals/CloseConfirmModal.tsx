//! Progressive Close Confirmation Dialog (`Cmd+W` & Unsaved Tab Guards):
//! - Request tab: prompts when closing an unsaved/unarchived endpoint tab
//! - Schema tab: prompts when closing an unsaved schema model tab
//! - Project: confirms closing the selected project (including background projects)
//! - App: confirms quitting Wiredeck from the home page or window close button

import { Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import { Application, isAvailable } from "nsh/desktop";
import { tr } from "../i18n";
import {
  closeConfirmKind,
  closingProject,
  closingRequest,
  closingSchema,
  closingSettingsTab,
  confirmCloseProject,
  confirmCloseSecondaryWindow,
  discardRequestTab,
  discardSchemaTab,
  discardSettingsTab,
  dismissClose,
  hasScratchpads,
  isProjectSettingsTab,
  openProjects,
  saveAndCloseRequestTab,
  saveAndCloseSettingsTab,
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
        class="w-[460px] max-w-[90%] bg-card border border-border rounded-xl shadow-2xl p-4 gap-3"
      >
        <If when={closeConfirmKind() === "request"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">
              {closingRequest()?.isScratchpad
                ? tr(
                    `关闭未保存的速调请求「${closingRequest()?.endpoint.name || "速调请求"}」？`,
                    `Close unsaved scratchpad "${closingRequest()?.endpoint.name || "Scratchpad"}"?`,
                  )
                : tr(
                    `放弃对「${closingRequest()?.endpoint.name || "未命名接口"}」的未保存修改？`,
                    `Discard unsaved changes to "${closingRequest()?.endpoint.name || "Endpoint"}"?`,
                  )}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {closingRequest()?.isScratchpad
                ? tr(
                    "该速调请求尚未归档至项目 YAML，直接关闭将丢失请求内容。你可以先归档至项目，或直接放弃并关闭。",
                    "This scratchpad request has not been archived to a project YAML. Closing it directly will discard its contents.",
                  )
                : closingRequest()?.hasSpecEdits
                  ? tr(
                      "当前接口包含未同步的文档规范修改，你可以先保存并关闭，或放弃本次草稿。",
                      "This endpoint has unsaved spec edits. Save them before closing or discard the draft.",
                    )
                  : tr(
                      "当前接口包含未保存的调试草稿，关闭前可选择保存并关闭，或放弃本次草稿恢复磁盘 YAML 状态。",
                      "This endpoint has an unsaved working draft. Save before closing or discard to restore the YAML on disk.",
                    )}
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
            </Button>
            <Button
              testID="discard-request-btn"
              onPress={discardRequestTab}
              class="h-8 px-3 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs font-semibold text-white">
                {tr("放弃并关闭", "Discard & Close")}
              </Text>
            </Button>
            <Button
              testID="save-close-request-btn"
              onPress={() => void saveAndCloseRequestTab()}
              class="h-8 px-3.5 rounded bg-primary items-center justify-center"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {closingRequest()?.isScratchpad
                  ? tr("归档至项目…", "Archive to Project…")
                  : tr("保存并关闭", "Save & Close")}
              </Text>
            </Button>
          </View>
        </If>

        <If when={closeConfirmKind() === "schema"}>
          <Text class="text-sm font-semibold text-foreground">
            {tr(
              `放弃对「${closingSchema()?.schema.name}」的修改？`,
              `Discard changes to "${closingSchema()?.schema.name}"?`,
            )}
          </Text>
          <Text class="text-xs text-muted-foreground">
            {tr(
              "模型尚未保存。取消后可以继续编辑或按 ⌘S 保存。",
              "This model has unsaved changes. Cancel to keep editing or press ⌘S to save.",
            )}
          </Text>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary items-center justify-center"
            >
              <Text class="text-xs text-foreground">{tr("取消", "Cancel")}</Text>
            </Button>
            <Button
              testID="discard-schema-btn"
              onPress={discardSchemaTab}
              class="h-8 px-3 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs text-white">{tr("放弃并关闭", "Discard & Close")}</Text>
            </Button>
          </View>
        </If>

        <If when={closeConfirmKind() === "settings-tab"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">
              {(() => {
                const st = closingSettingsTab();
                if (!st) return tr("放弃未保存的设置修改？", "Discard unsaved settings?");
                if (isProjectSettingsTab(st)) {
                  return tr(
                    `放弃对项目设置「${st.settings.name || "project.yaml"}」的修改？`,
                    `Discard unsaved changes to project "${st.settings.name || "project.yaml"}"?`,
                  );
                }
                return tr(
                  `放弃对目录设置「${st.folder.name || st.folderPath}」的修改？`,
                  `Discard unsaved changes to folder "${st.folder.name || st.folderPath}"?`,
                );
              })()}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {tr(
                "当前 YAML 设置标签页包含尚未落盘的修改，可先保存并关闭，或放弃本次修改。",
                "This YAML settings tab has unsaved changes. Save before closing or discard your edits.",
              )}
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
            </Button>
            <Button
              testID="discard-settings-tab-btn"
              onPress={discardSettingsTab}
              class="h-8 px-3 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs font-semibold text-white">
                {tr("放弃并关闭", "Discard & Close")}
              </Text>
            </Button>
            <Button
              testID="save-close-settings-tab-btn"
              onPress={() => void saveAndCloseSettingsTab()}
              class="h-8 px-3.5 rounded bg-primary items-center justify-center"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {tr("保存并关闭", "Save & Close")}
              </Text>
            </Button>
          </View>
        </If>

        <If when={closeConfirmKind() === "project"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">
              {tr("确认关闭项目？", "Close project?")}
            </Text>
            <Text class="text-[11px] font-mono text-muted-foreground">
              {closingProject()?.rootPath}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {tr(
                `关闭「${closingProject()?.name}」会断开该项目的连接，并丢弃未归档的速调请求和未保存的文档修改。已保存的文件和本地调试草稿会保留。`,
                `Closing "${closingProject()?.name}" disconnects active streams and discards unarchived scratchpads and unsaved spec edits. Saved files and local drafts remain intact.`,
              )}
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
            </Button>
            <Button
              testID="close-confirm-project-btn"
              onPress={confirmCloseProject}
              class="h-8 px-4 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs font-semibold text-white">
                {tr("确认关闭项目", "Close Project")}
              </Text>
            </Button>
          </View>
        </If>

        <If when={closeConfirmKind() === "window"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">
              {tr("确认关闭此窗口？", "Close this window?")}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {tr(
                "关闭此窗口会断开其中的活动连接，并丢弃未归档的速调请求和未保存的文档修改。其他窗口不受影响。",
                "Closing this window disconnects its active streams and discards unarchived scratchpads and unsaved spec edits. Other windows remain open.",
              )}
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
            </Button>
            <Button
              testID="close-confirm-window-btn"
              onPress={() => confirmCloseSecondaryWindow()}
              class="h-8 px-4 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs font-semibold text-white">
                {tr("确认关闭窗口", "Close Window")}
              </Text>
            </Button>
          </View>
        </If>

        <If when={closeConfirmKind() === "app"}>
          <View class="gap-1.5">
            <Text class="text-sm font-bold text-foreground">
              {tr("确认退出 Wiredeck？", "Quit Wiredeck?")}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {openProjects().length || hasScratchpads()
                ? tr(
                    "退出会断开所有项目的连接，并丢弃未归档的速调请求和未保存的文档修改。",
                    "Quitting disconnects all projects and discards unarchived scratchpads and unsaved spec edits.",
                  )
                : tr(
                    "当前所有标签页与项目均已关闭，确认退出 Wiredeck 应用吗？",
                    "All tabs and projects are closed. Quit Wiredeck now?",
                  )}
            </Text>
          </View>
          <View class="flex-row items-center justify-end gap-2 pt-1">
            <Button
              testID="close-confirm-cancel-btn"
              onPress={dismissClose}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
            </Button>
            <Button
              testID="close-confirm-quit-btn"
              onPress={() => {
                dismissClose();
                if (isAvailable) Application.quit();
              }}
              class="h-8 px-4 rounded bg-destructive items-center justify-center"
            >
              <Text class="text-xs font-semibold text-white">
                {tr("确认退出应用", "Quit Wiredeck")}
              </Text>
            </Button>
          </View>
        </If>
      </View>
    </Dialog>
  );
}
