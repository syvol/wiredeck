//! M1 Project Hub & Scratchpad Archive Dialog:
//! - Switch among recently opened YAML project directories
//! - Open any local Git/YAML project folder by path
//! - Initialize a brand-new YAML project directory
//! - Promote/archive any temporary Scratchpad tab into a chosen project folder with custom name & slug

import { computed, linkedSignal, Scroll, signal, Text, View } from "nsh";
import { Button, Dialog, Input, Tab, Tabs } from "nsh/base";
import { Menu } from "nsh/desktop";
import { WorkspaceApi } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import {
  archiveModalTabId,
  archiveScratchpadToProject,
  checkExternalProjectChanges,
  createNewProjectAt,
  notify,
  openProjectInNewWindow,
  openProjects,
  openTabs,
  pendingCloseAfterArchiveTabId,
  project,
  projectHubImport,
  projectHubOpen,
  projectHubTab as hubTab,
  recentProjects,
  switchProject,
} from "../state/store";

function fileUriToPath(uri: string): string {
  let path = uri.trim();
  if (path.startsWith("file://")) {
    path = path.slice("file://".length);
    if (path.startsWith("localhost/")) path = path.slice("localhost".length);
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep raw path if percent-encoding is malformed.
    }
  }
  if (path.length > 1) path = path.replace(/[\\/]+$/, "");
  return path;
}

function folderBasename(dirPath: string): string {
  const trimmed = dirPath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function slugifyProjectFolder(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function ProjectHubModal() {
  const openDirPath = signal("");
  const newProjName = signal("");
  const newProjPath = signal("");
  const pickingFolder = signal(false);
  const archiveRoot = signal<string | null>(null);
  const destination = computed(() =>
    project() ?? openProjects().find((p) => p.rootPath === archiveRoot()),
  );
  const archiveFolder = signal("collections/order");
  const archiveSlug = signal("");

  const archivingTab = computed(() => {
    const id = archiveModalTabId();
    if (!id) return null;
    return openTabs().find((t) => t.id === id) ?? null;
  });

  const archiveName = linkedSignal<string>(() => archivingTab()?.endpoint.name ?? "");

  const suggestedSubfolderSlug = computed(() => {
    const slug = slugifyProjectFolder(newProjName());
    const cur = newProjPath().trim().replace(/[\\/]+$/, "");
    if (!slug || !cur) return "";
    return folderBasename(cur).toLowerCase() === slug ? "" : slug;
  });

  const closeModal = () => {
    projectHubImport.set(null);
    hubTab.set("open");
    archiveRoot.set(null);
    archiveSlug.set("");
    archiveModalTabId.set(null);
    pendingCloseAfterArchiveTabId.set(null);
    projectHubOpen.set(false);
  };

  const handleOpenSubmit = async () => {
    const p = openDirPath().trim();
    if (!p) return;
    const ok = await switchProject(p);
    if (ok) {
      openDirPath.set("");
      closeModal();
    }
  };

  const handleOpenNewWindowSubmit = async () => {
    const p = openDirPath().trim();
    if (!p) return;
    const winId = await openProjectInNewWindow(p);
    if (winId) {
      openDirPath.set("");
      closeModal();
    }
  };

  const handleBrowseOpenFolder = async () => {
    if (pickingFolder()) return;
    pickingFolder.set(true);
    try {
      const picked = await WorkspaceApi.pickFolder(
        tr("选择本地 YAML 项目目录", "Select Local YAML Project Directory"),
        tr("打开项目", "Open Project"),
        openDirPath().trim() || project()?.rootPath || null,
      );
      if (!picked) return;
      openDirPath.set(picked);
      const ok = await switchProject(picked);
      if (ok) {
        openDirPath.set("");
        closeModal();
      }
    } catch (err) {
      notify(tr(`选择文件夹失败: ${String(err)}`, `Failed to pick folder: ${String(err)}`), "error");
    } finally {
      pickingFolder.set(false);
    }
  };

  const handleBrowseCreateFolder = async () => {
    if (pickingFolder()) return;
    pickingFolder.set(true);
    try {
      const picked = await WorkspaceApi.pickFolder(
        tr("选择新项目的存放目录（可在弹窗中新建文件夹）", "Select directory for the new project (you can create a folder in the dialog)"),
        tr("选择此目录", "Select Directory"),
        newProjPath().trim() || project()?.rootPath || null,
      );
      if (!picked) return;
      newProjPath.set(picked);
      if (!newProjName().trim()) {
        const base = folderBasename(picked);
        if (base) newProjName.set(base);
      }
    } catch (err) {
      notify(tr(`选择文件夹失败: ${String(err)}`, `Failed to pick folder: ${String(err)}`), "error");
    } finally {
      pickingFolder.set(false);
    }
  };

  const handleAppendSlug = () => {
    const slug = suggestedSubfolderSlug();
    const base = newProjPath().trim().replace(/[\\/]+$/, "");
    if (!slug || !base) return;
    const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
    newProjPath.set(`${base}${sep}${slug}`);
  };

  const handleCreateSubmit = async () => {
    const dir = newProjPath().trim();
    if (!dir) return;
    const nm = newProjName().trim() || folderBasename(dir) || "Wiredeck API Project";
    const ok = await createNewProjectAt(dir, nm);
    if (ok) {
      newProjPath.set("");
      newProjName.set("");
      closeModal();
    }
  };

  return (
    <Dialog
      open={projectHubOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) closeModal();
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="project-hub-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[660px] max-w-[92%] h-[480px] max-h-[82%] bg-card border border-border rounded-xl shadow-2xl flex-col overflow-hidden"
      >
      {/* Header */}
      <View class="px-4 py-3 border-b border-border bg-sidebar flex-row items-center justify-between gap-3">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm font-bold text-foreground line-clamp-1">
            {archivingTab()
              ? tr(
                  `归档速调请求至项目 YAML · ${archivingTab()?.endpoint.name}`,
                  `Archive Scratchpad to Project YAML · ${archivingTab()?.endpoint.name}`,
                )
              : projectHubImport()
                ? tr("选择导入目标项目", "Choose an Import Destination")
                : tr("本地 YAML 项目中心", "Local Project Hub")}
          </Text>
          <Text class="text-[11px] text-muted-foreground line-clamp-1">
            {archivingTab()
              ? project()
                ? tr(`保存到「${project()?.name}」`, `Save to "${project()?.name}"`)
                : tr(
                    "选择已打开的项目保存副本，原速调请求会保留",
                    "Choose an open project to save a copy; the original scratchpad will be kept",
                  )
              : projectHubImport()
                ? tr("打开或新建项目后，将继续导入。", "Open or create a project to continue importing.")
                : tr(
                  "一个磁盘目录即一个项目，支持直接打开业务仓库中的 api-docs/ 目录并热重载 Git 变更",
                  "One folder on disk equals one project — open api-docs/ directly in your repo with Git hot reload",
                )}
          </Text>
        </View>
        <Button
          onPress={closeModal}
          class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
        >
          <Text class="text-xs text-secondary-foreground">{tr("关闭", "Close")}</Text>
        </Button>
      </View>

      {/* Mode A: Scratchpad Archive */}
      <If when={Boolean(archivingTab())}>
        <View class="flex-1 p-4 gap-3 min-h-0 overflow-hidden">
          <If when={!project()}>
            <AppSelect
              testID="archive-project-select"
              value={archiveRoot()}
              options={openProjects().map((p) => ({
                value: p.rootPath!,
                title: p.name || p.rootPath!,
                subtitle: p.rootPath,
              }))}
              subtitleBelow={true}
              onChange={archiveRoot.set}
              trigger={
                <View class="h-8 px-2.5 rounded border border-input bg-background flex-row items-center gap-2">
                  <Text class="text-xs text-foreground line-clamp-1">
                    {destination()?.name ?? tr("选择目标项目", "Select Target Project")}
                  </Text>
                  <Text class="text-xs text-muted-foreground">▾</Text>
                </View>
              }
            />
          </If>
          <View class="gap-1">
            <Text class="text-xs font-semibold text-foreground">{tr("接口名称", "Endpoint Name")}</Text>
            <Input
              testID="archive-name-input"
              value={archiveName()}
              placeholder={tr("例如：查询订单详情 / 退款接口", "e.g. Get Order Details / Refund API")}
              onChange={(e) => archiveName.set(e.value)}
              class="h-8 px-2.5 text-xs bg-background text-foreground border border-input rounded"
            />
          </View>

          <View class="gap-1">
            <Text class="text-xs font-semibold text-foreground">
              {tr("目标项目目录 (collections/...)", "Target Project Folder (collections/...)")}
            </Text>
            <View class="flex-row gap-1.5 flex-wrap">
              {(destination()?.folders ?? []).map((f) => (
                <Button
                  onPress={() => archiveFolder.set(f.relPath ?? "collections/general")}
                  class={
                    archiveFolder() === f.relPath
                      ? "px-2.5 py-1 rounded bg-primary/15 border border-primary/50"
                      : "px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border"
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
              class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded mt-1"
            />
          </View>

          <View class="gap-1">
            <Text class="text-xs font-semibold text-foreground">
              {tr("YAML 文件名标识 (Slug，留空则按接口名生成)", "YAML Filename Slug (leave blank to auto-generate)")}
            </Text>
            <Input
              testID="archive-slug-input"
              value={archiveSlug()}
              placeholder={tr("例如：create_refund", "e.g. create_refund")}
              onChange={(e) => archiveSlug.set(e.value)}
              class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
            />
          </View>

          <View class="flex-row justify-end gap-2 pt-2">
            <Button
              onPress={closeModal}
              class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
            >
              <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
            </Button>
            <Button
              testID="archive-confirm-btn"
              disabled={!destination()}
              onPress={() => {
                const tab = archivingTab();
                if (tab) {
                  void archiveScratchpadToProject(
                    tab.id,
                    archiveFolder(),
                    archiveSlug(),
                    archiveName(),
                    destination()?.rootPath,
                  );
                  archiveRoot.set(null);
                  archiveSlug.set("");
                }
              }}
              class="h-8 px-4 rounded bg-primary items-center justify-center disabled:opacity-50"
            >
              <Text class="text-xs font-semibold text-primary-foreground">
                {tr("保存为项目 YAML", "Save as Project YAML")}
              </Text>
            </Button>
          </View>
        </View>
      </If>

      {/* Mode B: Project Hub (Open / Switch / Create) */}
      <If when={!archivingTab()}>
        <View class="px-4 py-2 border-b border-border bg-muted/30 flex-row items-center justify-between gap-2">
          <Tabs orientation="horizontal" class="flex-row gap-1">
            <Tab
              testID="project-hub-open"
              selected={hubTab() === "open"}
              onPress={() => hubTab.set("open")}
              class="px-3 py-1 rounded-md hover:bg-accent/60 selected:bg-primary/15 selected:border selected:border-primary/40"
            >
              <Text
                class={
                  hubTab() === "open"
                    ? "text-xs font-semibold text-primary"
                    : "text-xs font-medium text-muted-foreground"
                }
              >
                {tr("打开 / 切换项目", "Open / Switch Project")}
              </Text>
            </Tab>
            <Tab
              selected={hubTab() === "create"}
              testID="project-hub-create"
              onPress={() => hubTab.set("create")}
              class="px-3 py-1 rounded-md hover:bg-accent/60 selected:bg-primary/15 selected:border selected:border-primary/40"
            >
              <Text
                class={
                  hubTab() === "create"
                    ? "text-xs font-semibold text-primary"
                    : "text-xs font-medium text-muted-foreground"
                }
              >
                {tr("新建 YAML 项目", "New YAML Project")}
              </Text>
            </Tab>
          </Tabs>

          <Button
            disabled={!project()}
            onPress={() => void checkExternalProjectChanges(true)}
            class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">
              {tr("↻ 扫描磁盘 Git 变更", "↻ Scan Disk Git Changes")}
            </Text>
          </Button>
        </View>

        <If when={hubTab() === "open"}>
          <View
            class="flex-1 p-4 gap-3 min-h-0 overflow-hidden"
            onFileDrop={(e) => {
              const uri = e.uris?.[0];
              if (!uri) return;
              const localPath = fileUriToPath(uri);
              if (!localPath) return;
              openDirPath.set(localPath);
              void (async () => {
                const ok = await switchProject(localPath);
                if (ok) {
                  openDirPath.set("");
                  closeModal();
                }
              })();
            }}
          >
            <View class="gap-1.5">
              <Text class="text-xs font-semibold text-foreground">
                {tr("打开本地项目目录（包含 project.yaml）", "Open Local Project Directory (containing project.yaml)")}
              </Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="open-project-path-input"
                  value={openDirPath()}
                  placeholder="/path/to/your-repo/api-docs"
                  onChange={(e) => openDirPath.set(e.value)}
                  onSubmit={() => void handleOpenSubmit()}
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                />
                <Button
                  testID="open-project-browse-btn"
                  disabled={pickingFolder()}
                  onPress={() => void handleBrowseOpenFolder()}
                  class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border flex-row items-center gap-1.5 shrink-0 disabled:opacity-50"
                >
                  <TitleIcon name="folder" size={14} />
                  <Text class="text-xs font-medium text-secondary-foreground">
                    {tr("选择文件夹", "Browse Folder")}
                  </Text>
                </Button>
                <Button
                  testID="open-project-submit-btn"
                  onPress={() => void handleOpenSubmit()}
                  class="h-8 px-3.5 rounded bg-primary items-center justify-center shrink-0"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">
                    {tr("加载目录", "Load Folder")}
                  </Text>
                </Button>
                <Button
                  testID="open-project-new-window-btn"
                  onPress={() => void handleOpenNewWindowSubmit()}
                  class="h-8 px-2.5 rounded bg-secondary hover:bg-accent border border-border flex-row items-center gap-1.5 shrink-0"
                >
                  <TitleIcon name="externalWindow" size={14} />
                  <Text class="text-xs font-medium text-secondary-foreground">
                    {tr("新窗口打开", "New Window")}
                  </Text>
                </Button>
              </View>
            </View>

            <View class="flex-1 gap-1.5 min-h-0 overflow-hidden">
              <Text class="text-xs font-semibold text-foreground">
                {tr(`最近打开的项目 (${recentProjects().length})`, `Recent Projects (${recentProjects().length})`)}
              </Text>
              <Scroll class="flex-1">
                <View class="gap-1.5">
                  <Each of={recentProjects()} key={(rp) => rp.rootPath ?? rp.id ?? ""}>
                    {(rp, idx) => (
                      <View
                        onContextMenu={(ev) => {
                          const rootPath = rp().rootPath;
                          if (!rootPath) return;
                          void Menu.popup(
                            [
                              {
                                label: tr("在当前窗口打开", "Open in current window"),
                                onSelect: () => {
                                  void switchProject(rootPath).then((ok) => {
                                    if (ok) closeModal();
                                  });
                                },
                              },
                              {
                                label: tr("在新窗口打开", "Open in new window"),
                                onSelect: () => {
                                  void openProjectInNewWindow(rootPath).then((winId) => {
                                    if (winId) closeModal();
                                  });
                                },
                              },
                            ],
                            ev.pagePosition,
                          );
                        }}
                        class={
                          rp().rootPath === project()?.rootPath
                            ? "flex-row items-center gap-1.5 rounded-md bg-primary/10 border border-primary/50 pr-1.5"
                            : "flex-row items-center gap-1.5 rounded-md bg-background border border-border hover:bg-accent/50 hover:border-primary/40 pr-1.5"
                        }
                      >
                        <Button
                          onPress={() => {
                            if (rp().rootPath) {
                              void switchProject(rp().rootPath ?? "").then((ok) => {
                                if (ok) closeModal();
                              });
                            }
                          }}
                          class="flex-1 min-w-0 p-2.5 items-start gap-0.5"
                        >
                          <View class="w-full flex-row items-center justify-between gap-2">
                            <Text class="text-xs font-semibold text-foreground line-clamp-1">
                              {rp().name}
                            </Text>
                            <If when={openProjects().some((p) => p.rootPath === rp().rootPath)}>
                              <Text class="text-[10px] font-semibold text-primary shrink-0">
                                {rp().rootPath === project()?.rootPath
                                  ? tr("当前项目", "Current")
                                  : tr("已打开", "Open")}
                              </Text>
                            </If>
                          </View>
                          <Text class="text-[11px] font-mono text-muted-foreground line-clamp-1" style={{ textOverflow: "ellipsis-middle" }}>
                            {rp().rootPath}
                          </Text>
                        </Button>
                        <Button
                          testID={`hub-recent-window-${idx()}`}
                          accessibilityLabel={tr(`在新窗口打开 ${rp().name}`, `Open ${rp().name} in new window`)}
                          onPress={() => {
                            if (rp().rootPath) {
                              void openProjectInNewWindow(rp().rootPath ?? "").then((winId) => {
                                if (winId) closeModal();
                              });
                            }
                          }}
                          class="size-7 rounded-md hover:bg-accent items-center justify-center shrink-0"
                        >
                          <TitleIcon name="externalWindow" size={14} />
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              </Scroll>
            </View>
          </View>
        </If>

        <If when={hubTab() === "create"}>
          <View
            class="flex-1 p-4 gap-3"
            onFileDrop={(e) => {
              const uri = e.uris?.[0];
              if (!uri) return;
              const localPath = fileUriToPath(uri);
              if (!localPath) return;
              newProjPath.set(localPath);
              if (!newProjName().trim()) {
                const base = folderBasename(localPath);
                if (base) newProjName.set(base);
              }
            }}
          >
            <View class="gap-1">
              <Text class="text-xs font-semibold text-foreground">{tr("项目名称", "Project Name")}</Text>
              <Input
                testID="new-project-name-input"
                value={newProjName()}
                placeholder={tr("例如：E-Commerce Gateway API", "e.g. E-Commerce Gateway API")}
                onChange={(e) => newProjName.set(e.value)}
                class="h-8 px-2.5 text-xs bg-background text-foreground border border-input rounded"
              />
            </View>
            <View class="gap-1.5">
              <Text class="text-xs font-semibold text-foreground">
                {tr("目标磁盘目录路径", "Target Directory Path")}
              </Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="new-project-path-input"
                  value={newProjPath()}
                  placeholder="/Users/you/Projects/my-api-wiredeck"
                  onChange={(e) => newProjPath.set(e.value)}
                  onSubmit={() => void handleCreateSubmit()}
                  class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded"
                />
                <Button
                  testID="new-project-browse-btn"
                  disabled={pickingFolder()}
                  onPress={() => void handleBrowseCreateFolder()}
                  class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border flex-row items-center gap-1.5 shrink-0 disabled:opacity-50"
                >
                  <TitleIcon name="folder" size={14} />
                  <Text class="text-xs font-medium text-secondary-foreground">
                    {tr("选择文件夹", "Browse Folder")}
                  </Text>
                </Button>
              </View>
              <View class="flex-row items-center justify-between gap-2">
                <Text
                  class={
                    newProjPath().trim()
                      ? "text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1"
                      : "text-[11px] text-muted-foreground flex-1 min-w-0"
                  }
                  style={{ textOverflow: "ellipsis-middle" }}
                >
                  {newProjPath().trim()
                    ? `→ ${newProjPath().trim().replace(/[\\/]+$/, "")}/project.yaml`
                    : tr(
                        "将自动生成 project.yaml、environments/local.yaml、.gitignore、collections/、schemas/、mcp/ 与 protos/。",
                        "Automatically initializes project.yaml, environments/local.yaml, .gitignore, collections/, schemas/, mcp/, and protos/.",
                      )}
                </Text>
                <If when={Boolean(suggestedSubfolderSlug())}>
                  <Button
                    testID="new-project-append-slug-btn"
                    onPress={handleAppendSlug}
                    class="h-6 px-2 rounded bg-primary/10 hover:bg-primary/20 border border-primary/30 items-center justify-center shrink-0"
                  >
                    <Text class="text-[11px] font-mono font-medium text-primary">
                      {tr(`+ 追加子目录 /${suggestedSubfolderSlug()}`, `+ Append subfolder /${suggestedSubfolderSlug()}`)}
                    </Text>
                  </Button>
                </If>
              </View>
            </View>
            <View class="flex-row justify-end pt-2">
              <Button
                testID="create-project-submit-btn"
                onPress={() => void handleCreateSubmit()}
                class="h-8 px-4 rounded bg-primary items-center justify-center"
              >
                <Text class="text-xs font-semibold text-primary-foreground">
                  {tr("初始化 YAML 项目", "Initialize YAML Project")}
                </Text>
              </Button>
            </View>
          </View>
        </If>
      </If>
      </View>
    </Dialog>
  );
}
