import { List, Text, View } from "nsh";
import { Button, Dialog } from "nsh/base";
import { tr } from "../i18n";
import { confirmFolderDeletion, folderDeletion } from "../state/store";

export function FolderDeleteModal() {
  const cancel = () => folderDeletion.set(null);
  const folders = () => folderDeletion()?.folders.size ?? 0;
  const endpoints = () => folderDeletion()?.endpoints.length ?? 0;
  return (
    <Dialog
      open={Boolean(folderDeletion())}
      onOpenChange={(e) => { if (!e.open) cancel(); }}
      backdropClass="bg-black/50"
      class="w-full h-full items-center justify-center p-8"
      style={{ pointerEvents: "box-none" }}
    >
      <View testID="folder-delete-dialog" style={{ pointerEvents: "auto" }}
        class="w-[460px] max-w-[95%] bg-card border border-border rounded-xl shadow-2xl p-4 gap-3">
        <Text class="text-sm font-bold text-foreground">
          {tr(`永久删除 ${folders()} 个目录和 ${endpoints()} 个接口？`,
            `Permanently delete ${folders()} folders and ${endpoints()} endpoints?`)}
        </Text>
        <List
          each={folderDeletion()?.roots ?? []}
          keyExtractor={(path) => path}
          style={{ height: Math.min(6, folderDeletion()?.roots.length ?? 0) * 26 }}
          class="bg-muted/60 rounded-md"
        >
          {(path) => (
            <View class="h-[26px] px-2 justify-center">
              <Text class="text-xs font-mono text-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
                {path()}
              </Text>
            </View>
          )}
        </List>
        <Text class="text-xs text-muted-foreground">
          {tr("这些目录及其子目录、目录设置、接口和用例都会从磁盘删除。此操作无法撤销。",
            "This removes these folders, subfolders, settings, endpoints and cases from disk. This cannot be undone.")}
        </Text>
        <View class="flex-row justify-end gap-2">
          <Button testID="folder-delete-cancel-btn" onPress={cancel}
            class="h-8 px-3 justify-center rounded-md bg-secondary hover:bg-accent border border-border">
            <Text class="text-xs text-foreground">{tr("取消", "Cancel")}</Text>
          </Button>
          <Button testID="folder-delete-confirm-btn" onPress={() => void confirmFolderDeletion()}
            class="h-8 px-3 justify-center rounded-md bg-destructive">
            <Text class="text-xs text-white font-semibold">{tr("确认删除", "Delete permanently")}</Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}
