//! M1 Project Hub & Scratchpad Archive Dialog:
//! - Switch among recently opened YAML project directories
//! - Open any local Git/YAML project folder by path
//! - Initialize a brand-new YAML project directory
//! - Promote/archive any temporary Scratchpad tab into a chosen project folder

import { computed, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, Input, Tab, Tabs } from "nsh/base";
import {
  archiveModalTabId,
  archiveScratchpadToProject,
  checkExternalProjectChanges,
  createNewProjectAt,
  openTabs,
  project,
  projectHubOpen,
  recentProjects,
  switchProject,
} from "../state/store";

export function ProjectHubModal() {
  const hubTab = signal<"open" | "create">("open");
  const openDirPath = signal("");
  const newProjName = signal("");
  const newProjPath = signal("");
  const archiveFolder = signal("collections/order");
  const archiveSlug = signal("");

  const archivingTab = computed(() => {
    const id = archiveModalTabId();
    if (!id) return null;
    return openTabs().find((t) => t.id === id) ?? null;
  });

  const closeModal = () => {
    archiveModalTabId.set(null);
    projectHubOpen.set(false);
  };

  return (
    <Dialog
      testID="project-hub-dialog"
      open={projectHubOpen()}
      onOpenChange={(e) => {
        if (!e.open) closeModal();
      }}
      backdropClass="bg-black/55 items-center justify-center p-6"
      class="w-[660px] max-w-[94%] h-[480px] max-h-[86%] bg-card border border-border rounded-lg shadow-2xl flex-col overflow-hidden"
    >
      {/* Header */}
      <View class="px-4 py-3 border-b border-border bg-sidebar flex-row items-center justify-between">
        <View class="gap-0.5">
          <Text class="text-sm font-bold text-foreground">
            {archivingTab()
              ? `归档速调请求至项目 YAML · ${archivingTab()?.endpoint.name}`
              : "本地 YAML 项目中心 (Local-First Project Hub)"}
          </Text>
          <Text class="text-[11px] text-muted-foreground">
            {archivingTab()
              ? "选择目标业务目录与文件名，将 Scratchpad 草稿固化为团队 Git 协作的 YAML 文件"
              : "一个磁盘目录即一个项目，支持直接打开业务仓库中的 api-docs/ 目录并热重载 Git 变更"}
          </Text>
        </View>
        <Button
          onPress={closeModal}
          class="px-2.5 py-1 rounded bg-secondary border border-border"
        >
          <Text class="text-xs text-secondary-foreground">关闭</Text>
        </Button>
      </View>

      {/* Mode A: Scratchpad Archive */}
      <If when={Boolean(archivingTab())}>
        <View class="flex-1 p-4 gap-3">
          <View class="gap-1">
            <Text class="text-xs font-semibold text-foreground">目标项目目录 (collections/...)</Text>
            <View class="flex-row gap-1.5 flex-wrap">
              {(project()?.folders ?? []).map((f) => (
                <Button
                  onPress={() => archiveFolder.set(f.relPath ?? "collections/general")}
                  class={
                    archiveFolder() === f.relPath
                      ? "px-2.5 py-1 rounded bg-primary/15 border border-primary/50"
                      : "px-2.5 py-1 rounded bg-secondary border border-border"
                  }
                >
                  <Text class="text-xs text-foreground">{f.name || f.relPath}</Text>
                </Button>
              ))}
            </View>
            <Input
              testID="archive-folder-input"
              value={archiveFolder()}
              placeholder="collections/order"
              onChange={(e) => archiveFolder.set(e.value)}
              class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-border rounded mt-1"
            />
          </View>

          <View class="gap-1">
            <Text class="text-xs font-semibold text-foreground">YAML 文件名标识 (Slug，留空则按接口名生成)</Text>
            <Input
              testID="archive-slug-input"
              value={archiveSlug()}
              placeholder="例如：create_refund"
              onChange={(e) => archiveSlug.set(e.value)}
              class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
            />
          </View>

          <View class="flex-row justify-end gap-2 pt-2">
            <Button
              onPress={closeModal}
              class="h-8 px-3 rounded bg-secondary border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">取消</Text>
            </Button>
            <Button
              testID="archive-confirm-btn"
              onPress={() => {
                const tab = archivingTab();
                if (tab) {
                  void archiveScratchpadToProject(tab.id, archiveFolder(), archiveSlug());
                  archiveSlug.set("");
                }
              }}
              class="h-8 px-4 rounded bg-primary items-center justify-center"
            >
              <Text class="text-xs font-semibold text-primary-foreground">保存为项目 YAML</Text>
            </Button>
          </View>
        </View>
      </If>

      {/* Mode B: Project Hub (Open / Switch / Create) */}
      <If when={!archivingTab()}>
        <View class="px-4 py-2 border-b border-border flex-row items-center justify-between">
          <Tabs orientation="horizontal" class="flex-row gap-1.5">
            <Tab
              selected={hubTab() === "open"}
              onPress={() => hubTab.set("open")}
              class="px-3 py-1 rounded selected:bg-primary/15"
            >
              <Text class="text-xs font-medium text-foreground">打开 / 切换项目</Text>
            </Tab>
            <Tab
              selected={hubTab() === "create"}
              onPress={() => hubTab.set("create")}
              class="px-3 py-1 rounded selected:bg-primary/15"
            >
              <Text class="text-xs font-medium text-foreground">新建 YAML 项目</Text>
            </Tab>
          </Tabs>

          <Button
            onPress={() => void checkExternalProjectChanges(true)}
            class="px-2.5 py-1 rounded bg-secondary border border-border"
          >
            <Text class="text-xs text-secondary-foreground">↻ 扫描磁盘 Git 变更</Text>
          </Button>
        </View>

        <If when={hubTab() === "open"}>
          <View class="flex-1 p-4 gap-3 overflow-hidden">
            <View class="gap-1.5">
              <Text class="text-xs font-semibold text-foreground">打开本地项目目录（包含 project.yaml）</Text>
              <View class="flex-row gap-2">
                <Input
                  testID="open-project-path-input"
                  value={openDirPath()}
                  placeholder="/path/to/your-repo/api-docs"
                  onChange={(e) => openDirPath.set(e.value)}
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
                />
                <Button
                  testID="open-project-submit-btn"
                  onPress={() => {
                    const p = openDirPath().trim();
                    if (p) {
                      void switchProject(p);
                      openDirPath.set("");
                      closeModal();
                    }
                  }}
                  class="h-8 px-3.5 rounded bg-primary items-center justify-center"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">加载目录</Text>
                </Button>
              </View>
            </View>

            <View class="flex-1 gap-1.5 overflow-hidden">
              <Text class="text-xs font-semibold text-foreground">
                最近打开的项目 ({recentProjects().length})
              </Text>
              <Scroll class="flex-1">
                <View class="gap-1.5">
                  <Each of={recentProjects()} key={(rp) => rp.rootPath ?? rp.id ?? ""}>
                    {(rp) => (
                      <Button
                        onPress={() => {
                          if (rp().rootPath) {
                            void switchProject(rp().rootPath ?? "");
                            closeModal();
                          }
                        }}
                        class={
                          rp().rootPath === project()?.rootPath
                            ? "p-2.5 rounded bg-primary/10 border border-primary/50 items-start gap-0.5"
                            : "p-2.5 rounded bg-background border border-border hover:border-primary/40 items-start gap-0.5"
                        }
                      >
                        <View class="w-full flex-row items-center justify-between">
                          <Text class="text-xs font-semibold text-foreground">
                            {rp().name}
                          </Text>
                          <If when={rp().rootPath === project()?.rootPath}>
                            <Text class="text-[10px] font-semibold text-primary">当前已打开</Text>
                          </If>
                        </View>
                        <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1">
                          {rp().rootPath}
                        </Text>
                      </Button>
                    )}
                  </Each>
                </View>
              </Scroll>
            </View>
          </View>
        </If>

        <If when={hubTab() === "create"}>
          <View class="flex-1 p-4 gap-3">
            <View class="gap-1">
              <Text class="text-xs font-semibold text-foreground">项目名称</Text>
              <Input
                testID="new-project-name-input"
                value={newProjName()}
                placeholder="例如：E-Commerce Gateway API"
                onChange={(e) => newProjName.set(e.value)}
                class="h-8 px-2.5 text-xs bg-background text-foreground border border-border rounded"
              />
            </View>
            <View class="gap-1">
              <Text class="text-xs font-semibold text-foreground">目标磁盘目录路径</Text>
              <Input
                testID="new-project-path-input"
                value={newProjPath()}
                placeholder="/Users/you/Projects/my-api-wiredeck"
                onChange={(e) => newProjPath.set(e.value)}
                class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
              />
              <Text class="text-[11px] text-muted-foreground">
                将自动生成 project.yaml、environments/local.yaml、.gitignore、collections/、schemas/、mcp/ 与 protos/。
              </Text>
            </View>
            <View class="flex-row justify-end pt-2">
              <Button
                testID="create-project-submit-btn"
                onPress={() => {
                  const dir = newProjPath().trim();
                  const nm = newProjName().trim() || "Wiredeck API Project";
                  if (dir) {
                    void createNewProjectAt(dir, nm);
                    newProjPath.set("");
                    newProjName.set("");
                    closeModal();
                  }
                }}
                class="h-8 px-4 rounded bg-primary items-center justify-center"
              >
                <Text class="text-xs font-semibold text-primary-foreground">初始化 YAML 项目</Text>
              </Button>
            </View>
          </View>
        </If>
      </If>
    </Dialog>
  );
}
