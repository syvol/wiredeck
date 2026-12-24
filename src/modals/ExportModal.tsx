import { Clipboard, computed, signal, Text, token, View } from "nsh";
import { Button, Dialog, Tab, Tabs } from "nsh/base";
import { InteropApi } from "wiredeck-native";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { documentPath, folderDocument } from "../exports/folder";
import { tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import { exportModalOpen, importExportFolder, notify, project } from "../state/store";
import { ApifoxPanel } from "./ApifoxPanel";

const formats = [
  { id: "markdown", label: () => "Markdown", language: "markdown", filename: "API.md" },
  { id: "openapi", label: () => "OpenAPI 3.1 (YAML)", language: "yaml", filename: "openapi-3.1.yaml" },
  { id: "html", label: () => tr("离线单文件 HTML", "Offline Single-File HTML"), language: "html", filename: "api-docs.html" },
] as const;

export function ExportModal() {
  const format = signal<(typeof formats)[number]>(formats[0]);
  const apifox = signal(false);
  const sending = signal(false);
  const outputPath = computed(() => documentPath(importExportFolder(), format().filename));
  const folder = computed(() => {
    const path = importExportFolder();
    const p = project();
    return exportModalOpen() && path && p ? folderDocument(p, path) : null;
  });
  const preview = computed(() => {
    const root = project()?.rootPath;
    if (apifox() || !exportModalOpen() || !root) return { content: "", error: "" };
    try {
      const id = format().id;
      const doc = folder();
      if (doc && !doc.endpoints?.length) {
        return { content: "", error: tr("此目录及其子目录中没有接口。", "This folder and its subfolders have no endpoints.") };
      }
      const content = doc ? InteropApi.exportFolderDoc(doc, id)
        : id === "openapi" ? InteropApi.exportOpenapi(root)
        : id === "html" ? InteropApi.exportHtml(root)
        : InteropApi.exportMarkdown(root);
      return { content, error: "" };
    } catch (err) {
      return { content: "", error: tr(`生成文档失败：${err}`, `Failed to generate documentation: ${err}`) };
    }
  });

  const save = async () => {
    const root = project()?.rootPath;
    if (!root || !preview().content) return;
    try {
      const written = await InteropApi.writeExportFile(root, outputPath(), preview().content);
      notify(tr(`已导出文档至 ${written}`, `Exported documentation to ${written}`), "success");
    } catch (err) {
      notify(tr(`导出文件失败：${err}`, `Failed to export file: ${err}`), "error");
    }
  };

  const copy = async () => {
    try {
      await Clipboard.writeText(preview().content);
      notify(tr("已复制文档至剪贴板", "Copied documentation to clipboard"), "success");
    } catch (err) {
      notify(tr(`复制失败：${err}`, `Failed to copy: ${err}`), "error");
    }
  };

  return (
    <Dialog
      open={exportModalOpen()}
      animation="fade"
      onOpenChange={(e) => { if (!sending()) exportModalOpen.set(e.open); }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="export-dialog"
        style={{ pointerEvents: "auto" }}
        class={`w-[960px] max-w-[94%] bg-card border border-border rounded-xl shadow-2xl overflow-hidden ${apifox() ? "h-[640px] max-h-[96%]" : "h-[620px] max-h-[88%]"}`}
      >
        <View class="px-4 py-2.5 border-b border-border bg-sidebar flex-row items-center gap-2">
          <TitleIcon name="export" color={token("primary")} />
          <Text class="text-sm font-bold text-foreground">
            {importExportFolder() ? tr("导出目录", "Export Folder") : tr("导出项目文档", "Export Project Docs")}
          </Text>
          <Text class="flex-1 min-w-0 text-xs text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
            {importExportFolder() ? importExportFolder() + tr("（含子目录）", " (including subfolders)") : project()?.name}
          </Text>
          <Button
            testID="export-close-btn"
            disabled={sending()}
            onPress={() => exportModalOpen.set(false)}
            class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">{tr("关闭", "Close")}</Text>
          </Button>
        </View>
        <View class="px-4 py-2 border-b border-border bg-muted/30">
          <Tabs orientation="horizontal" class="flex-row gap-1 flex-wrap">
            {formats.map((item) => (
              <Tab
                testID={`export-format-${item.id}`}
                selected={!apifox() && format().id === item.id}
                disabled={sending()}
                onPress={() => { format.set(item); apifox.set(false); }}
                class="px-3 py-1 rounded-md hover:bg-accent/60 border border-transparent selected:bg-primary/15 selected:border-primary/40"
              >
                <Text class={!apifox() && format().id === item.id ? "text-xs font-semibold text-primary" : "text-xs font-medium text-muted-foreground"}>
                  {item.label()}
                </Text>
              </Tab>
            ))}
            <Tab testID="export-format-apifox" selected={apifox()} onPress={() => apifox.set(true)}
              class="flex-row items-center gap-1.5 px-3 py-1 rounded-md hover:bg-accent/60 border border-transparent selected:bg-primary/15 selected:border-primary/40">
              <TitleIcon name="send" size={13} color={token(apifox() ? "primary" : "muted-foreground")} />
              <Text class={apifox() ? "text-xs font-semibold text-primary" : "text-xs font-medium text-muted-foreground"}>Apifox</Text>
            </Tab>
          </Tabs>
        </View>
        <If when={apifox() && exportModalOpen() && !!project()}>
          <ApifoxPanel sending={sending} />
        </If>
        <If when={!apifox()}>
          <View class="flex-1 min-h-0 p-4 overflow-hidden">
            <If when={preview().error} else={
              <SmartCodeEditor
                testID="export-preview"
                value={() => preview().content}
                language={() => format().language}
                readOnly={true}
                showToolbar={false}
              />
            }>
              <Text class="text-xs text-destructive">{preview().error}</Text>
            </If>
          </View>
          <View class="flex-row items-center gap-2 px-4 py-3 border-t border-border/70">
            <TitleIcon name="folder" size={15} />
            <Text class="flex-1 min-w-0 text-xs font-mono text-muted-foreground line-clamp-1">{outputPath()}</Text>
            <Button
              testID="export-copy-btn"
              onPress={copy}
              disabled={!preview().content}
              class="h-8 px-3 rounded-md hover:bg-accent border border-border justify-center disabled:opacity-50"
            >
              <Text class="text-xs font-medium text-foreground">{tr("复制全部内容", "Copy All")}</Text>
            </Button>
            <Button
              testID="export-save-file-btn"
              onPress={save}
              disabled={!preview().content}
              class="h-8 px-3 rounded-md bg-primary hover:bg-primary/90 justify-center disabled:opacity-50"
            >
              <Text class="text-xs font-semibold text-primary-foreground">{tr("导出文件", "Export File")}</Text>
            </Button>
          </View>
        </If>
      </View>
    </Dialog>
  );
}
