//! Import / Export Modal (cURL, OpenAPI 3.0/3.1 non-destructive sync, Postman v2.1 / Apifox JSON,
//! Claude/Cursor `mcpServers` JSON, and Markdown / OpenAPI 3.1 / Offline Interactive HTML Export)
//! + New Endpoint Creator Dialog.

import { Buffer } from "buffer";
import { readFile } from "fs/promises";
import { Clipboard, computed, linkedSignal, List, Picker, signal, Text, token, View } from "nsh";
import { Button, Checkbox, Dialog, DiffView, Input, Tab, Tabs } from "nsh/base";
import {
  InteropApi,
  type ImportHistoryEntry,
  type ImportPreviewItem,
  type ImportPreviewReport,
  type KvParam,
  type ProtocolKind,
} from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import { tr } from "../i18n";
import { TitleIcon } from "../shell/TitleIcon";
import {
  clearProjectImportHistory,
  commitStagedImport,
  createEndpointInProject,
  createFolderInProject,
  createScratchpadTab,
  deleteImportHistoryRecord,
  importCurlCommand,
  importHistory,
  importModalOpen,
  importModalTab,
  importTargetFolder,
  newEndpointDefaultFolder,
  newEndpointModalOpen,
  newFolderModalOpen,
  newFolderParentPath,
  notify,
  project,
  scratchpadModalOpen,
} from "../state/store";

type ImportSourceMode = "text" | "file" | "url";
type ImportFormatTab = "curl" | "openapi" | "postman" | "mcp";

const FORMAT_TAB_LABELS: Record<ImportFormatTab, string> = {
  curl: "cURL",
  openapi: "OpenAPI 3.x",
  postman: "Postman / Apifox",
  mcp: "mcpServers JSON",
};

function detectImportFormat(raw: string): ImportFormatTab | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^curl(?:\s+|$)/i.test(trimmed)) return "curl";
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        if ("openapi" in parsed || "swagger" in parsed) return "openapi";
        if ("mcpServers" in parsed || ("servers" in parsed && !("openapi" in parsed))) {
          return "mcp";
        }
        if (
          "apifoxProject" in parsed ||
          "apiCollection" in parsed ||
          "_postman_variable_scope" in parsed ||
          ("info" in parsed && "item" in parsed)
        ) {
          return "postman";
        }
      }
    } catch {
      // Fall through to YAML heuristics.
    }
  }
  if (/^(openapi|swagger)\s*:/m.test(trimmed)) return "openapi";
  return null;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fileUriToPath(uri: string): string {
  let path = uri.trim();
  if (path.startsWith("file://")) {
    path = path.slice("file://".length);
    if (path.startsWith("localhost/")) path = path.slice("localhost".length);
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    try {
      path = decodeURIComponent(path);
    } catch {
      // Keep original path if percent-encoding is malformed.
    }
  }
  return path;
}

function inferPreviewLanguage(raw: string, tab: string): string {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
  if (tab === "curl" || /^curl(?:\s+|$)/i.test(trimmed)) return "bash";
  if (tab === "openapi") return "yaml";
  return "json";
}

function formatHistoryTimestamp(ms?: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusBadgeStyle(status?: string): { symbol: string; label: string; color: string } {
  if (status === "added") return { symbol: "+", label: tr("新增", "Added"), color: "#22c55e" };
  if (status === "modified") return { symbol: "~", label: tr("更新", "Updated"), color: "#f59e0b" };
  return { symbol: "=", label: tr("未变更", "Unchanged"), color: "#64748b" };
}

function previewBadgeColor(badge?: string): string {
  const b = (badge ?? "").toUpperCase();
  if (b === "MODEL") return "#8b5cf6";
  if (b === "GET") return "#22c55e";
  if (b === "POST") return "#f59e0b";
  if (b === "PUT") return "#3b82f6";
  if (b === "DELETE" || b === "DEL") return "#ef4444";
  if (b === "MCP") return "#ec4899";
  if (b === "WS") return "#0ea5e9";
  if (b === "SSE") return "#a855f7";
  if (b === "ENV" || b === "DIR" || b === "PROJ") return "#06b6d4";
  return "#64748b";
}

type DiffFilterKind = "changed" | "added" | "modified" | "schemas" | "unchanged";

interface PendingImportMeta {
  format: ImportFormatTab;
  sourceMode: ImportSourceMode;
  sourceLabel: string;
  sourceUrl: string;
  sourceHeadersJson: string;
  insecureTls: boolean;
  targetFolder: string;
  rawPayload: string;
}

export function ImportExportModal() {
  const inputText = signal("");
  const exportFormat = signal<"markdown" | "openapi" | "html">("markdown");
  const sourceMode = signal<ImportSourceMode>("text");
  const pickedFileName = signal("");
  const pickedFileSize = signal(0);
  const fileContent = signal("");
  const dragActive = signal(false);
  const urlInput = signal("");
  const urlHeaderKey = signal("");
  const urlHeaderVal = signal("");
  const urlInsecureTls = signal(false);
  const urlFetching = signal(false);
  const urlFetchedContent = signal("");
  const lastFetchedUrl = signal("");
  const importError = signal("");
  const autoDetectedHint = signal("");

  // Pre-Import Diff Preview State
  const previewLoading = signal(false);
  const committingImport = signal(false);
  const previewReport = signal<ImportPreviewReport | null>(null);
  const pendingMeta = signal<PendingImportMeta | null>(null);
  const checkedPaths = signal<Record<string, boolean>>({});
  const selectedPreviewPath = signal<string>("");
  const diffFilter = signal<DiffFilterKind>("changed");
  const diffLayout = signal<"split" | "unified">("split");

  const isExportTab = computed(
    () => importModalTab() === "export" || importModalTab() === "markdown",
  );
  const isHistoryTab = computed(() => importModalTab() === "history");
  const inPreviewStage = computed(() => Boolean(previewReport()));

  const filePreviewLanguage = computed(() =>
    inferPreviewLanguage(fileContent(), importModalTab()),
  );
  const urlPreviewLanguage = computed(() =>
    inferPreviewLanguage(urlFetchedContent(), importModalTab()),
  );

  const filteredPreviewItems = computed<ImportPreviewItem[]>(() => {
    const rep = previewReport();
    if (!rep) return [];
    const items = rep.items ?? [];
    const f = diffFilter();
    if (f === "added") return items.filter((i) => i.status === "added");
    if (f === "modified") return items.filter((i) => i.status === "modified");
    if (f === "schemas") return items.filter((i) => i.assetKind === "schema");
    if (f === "unchanged") return items.filter((i) => i.status === "unchanged");
    return items.filter((i) => i.status !== "unchanged");
  });

  const selectedPreviewItem = computed<ImportPreviewItem | null>(() => {
    const rep = previewReport();
    if (!rep) return null;
    const all = rep.items ?? [];
    const sel = selectedPreviewPath();
    if (sel) {
      const exact = all.find((i) => i.relPath === sel);
      if (exact) return exact;
    }
    return filteredPreviewItems()[0] ?? all[0] ?? null;
  });

  const checkedCommitItems = computed<ImportPreviewItem[]>(() => {
    const rep = previewReport();
    if (!rep) return [];
    const map = checkedPaths();
    return (rep.items ?? []).filter((i) => i.relPath && map[i.relPath]);
  });

  const allChangedChecked = computed(() => {
    const rep = previewReport();
    if (!rep) return false;
    const changed = (rep.items ?? []).filter((i) => i.status !== "unchanged");
    if (changed.length === 0) return false;
    const map = checkedPaths();
    return changed.every((i) => Boolean(i.relPath && map[i.relPath]));
  });

  const importFolderOptions = computed(() => {
    const p = project();
    const tab = importModalTab();
    const opts: { value: string; title: string; subtitle?: string }[] = [];
    const seen = new Set<string>();
    const addOpt = (value: string, title: string, subtitle?: string) => {
      if (seen.has(value)) return;
      seen.add(value);
      opts.push({ value, title, subtitle });
    };

    if (tab === "mcp") {
      addOpt("mcp", tr("MCP 根目录 (mcp/)", "MCP Root (mcp/)"), "mcp/*.mcp.yaml");
      addOpt("collections", tr("根目录 (collections/)", "Root (collections/)"), tr("接口集合根目录", "Collections root"));
    } else {
      addOpt("collections", tr("根目录 (collections/)", "Root (collections/)"), tr("集合根目录", "Collections root"));
    }

    for (const f of p?.folders ?? []) {
      const rp = (f.relPath ?? "").replace(/^\/+|\/+$/g, "");
      if (!rp || rp === "collections") continue;
      if (tab !== "mcp" && !rp.startsWith("collections/")) continue;
      addOpt(rp, f.name || rp, rp);
    }

    for (const ep of p?.endpoints ?? []) {
      const fp = (ep.folderPath ?? "").replace(/^\/+|\/+$/g, "");
      if (!fp || fp === "collections") continue;
      if (tab !== "mcp" && !fp.startsWith("collections/")) continue;
      addOpt(fp, fp === "mcp" ? "MCP Servers" : fp.split("/").pop() || fp, fp);
    }

    const cur = importTargetFolder().trim().replace(/^\/+|\/+$/g, "");
    if (cur && cur !== "__scratchpad__" && !seen.has(cur)) {
      addOpt(cur, cur.split("/").pop() || cur, cur);
    }

    if (tab === "curl") {
      addOpt("__scratchpad__", tr("仅打开为临时速调 (不落盘)", "Open as Temporary Scratchpad (no disk write)"), "Scratchpad");
    }
    return opts;
  });

  const effectiveImportFolder = computed(() => {
    const tab = importModalTab();
    const raw = importTargetFolder().trim().replace(/^\/+|\/+$/g, "") || "collections";
    if (tab === "mcp") {
      if (raw === "collections" || raw === "__scratchpad__") return "mcp";
      return raw;
    }
    if (tab !== "curl" && raw === "__scratchpad__") {
      return "collections";
    }
    if (raw === "mcp" || raw.startsWith("mcp/")) {
      return "collections";
    }
    return raw;
  });

  const selectedFolderTitle = computed(() => {
    const val = effectiveImportFolder();
    const match = importFolderOptions().find((o) => o.value === val);
    return match ? match.title : val;
  });

  const exportedContent = computed(() => {
    const p = project();
    if (!p?.rootPath || !isExportTab()) return "";
    const fmt = exportFormat();
    try {
      if (fmt === "openapi") return InteropApi.exportOpenapi(p.rootPath);
      if (fmt === "html") return InteropApi.exportHtml(p.rootPath);
      return InteropApi.exportMarkdown(p.rootPath);
    } catch (err) {
      return `Export failed: ${String(err)}`;
    }
  });

  const exportLanguage = computed(() => {
    const fmt = exportFormat();
    if (fmt === "openapi") return "yaml";
    if (fmt === "html") return "html";
    return "markdown";
  });

  const exportFileName = computed(() => {
    const fmt = exportFormat();
    if (fmt === "openapi") return "exports/openapi-3.1.yaml";
    if (fmt === "html") return "exports/api-docs.html";
    return "exports/API.md";
  });

  const applyAutoDetectedFormat = (content: string) => {
    const detected = detectImportFormat(content);
    if (!detected) return;
    if (!project() && detected !== "curl") return;
    if (importModalTab() !== detected) {
      importModalTab.set(detected);
      autoDetectedHint.set(tr(`已自动切换为 ${FORMAT_TAB_LABELS[detected]}`, `Auto-detected ${FORMAT_TAB_LABELS[detected]}`));
    }
  };

  const clearPreviewState = () => {
    previewReport.set(null);
    pendingMeta.set(null);
    checkedPaths.set({});
    selectedPreviewPath.set("");
    diffFilter.set("changed");
    previewLoading.set(false);
    committingImport.set(false);
  };

  const resetImportState = () => {
    inputText.set("");
    pickedFileName.set("");
    pickedFileSize.set(0);
    fileContent.set("");
    dragActive.set(false);
    urlInput.set("");
    urlFetchedContent.set("");
    lastFetchedUrl.set("");
    importError.set("");
    autoDetectedHint.set("");
    sourceMode.set("text");
    clearPreviewState();
  };

  const closeModal = () => {
    importError.set("");
    autoDetectedHint.set("");
    dragActive.set(false);
    sourceMode.set("text");
    clearPreviewState();
    importModalOpen.set(false);
  };

  const buildUrlHeaders = (): KvParam[] | null => {
    const key = urlHeaderKey().trim();
    if (!key) return null;
    return [{ key, value: urlHeaderVal().trim(), enabled: true }];
  };

  const handleFetchUrl = async (): Promise<string | null> => {
    const url = urlInput().trim();
    importError.set("");
    autoDetectedHint.set("");
    if (!url) {
      importError.set(tr("请输入要导入的 http:// 或 https:// 规范 URL", "Please enter an http:// or https:// spec URL to import"));
      return null;
    }
    urlFetching.set(true);
    try {
      const text = await InteropApi.fetchRemoteText(
        url,
        buildUrlHeaders(),
        urlInsecureTls(),
      );
      urlFetchedContent.set(text);
      lastFetchedUrl.set(url);
      applyAutoDetectedFormat(text);
      return text;
    } catch (err) {
      urlFetchedContent.set("");
      lastFetchedUrl.set("");
      importError.set(tr(`拉取远程 URL 失败：${String(err)}`, `Failed to fetch remote URL: ${String(err)}`));
      return null;
    } finally {
      urlFetching.set(false);
    }
  };

  const handlePickFile = async () => {
    importError.set("");
    autoDetectedHint.set("");
    try {
      const [picked] = await Picker.pickFiles({ multiple: false });
      if (!picked) return;
      if (!picked.file) {
        importError.set(tr("所选文件过大或无法读取内容", "Selected file is too large or unreadable"));
        return;
      }
      const text = Buffer.from(await picked.file.arrayBuffer()).toString("utf-8");
      if (!text.trim()) {
        importError.set(tr(`文件 ${picked.name} 内容为空`, `File ${picked.name} is empty`));
        return;
      }
      pickedFileName.set(picked.name);
      pickedFileSize.set(picked.size || Buffer.byteLength(text, "utf-8"));
      fileContent.set(text);
      applyAutoDetectedFormat(text);
    } catch (err) {
      importError.set(tr(`读取文件失败：${String(err)}`, `Failed to read file: ${String(err)}`));
    }
  };

  const handleFileDrop = async (e: {
    uris: string[];
    mimeTypes: string[];
    files: { file: File | null; name: string; type: string; size: number; status: "read" | "tooLarge" }[];
    links: string[];
  }) => {
    dragActive.set(false);
    importError.set("");
    autoDetectedHint.set("");
    try {
      if (e.files && e.files.length > 0) {
        const first = e.files[0];
        if (first.status === "tooLarge" || !first.file) {
          importError.set(tr(`文件 ${first.name} 过大，无法读取`, `File ${first.name} is too large to read`));
          return;
        }
        const text = Buffer.from(await first.file.arrayBuffer()).toString("utf-8");
        if (!text.trim()) {
          importError.set(tr(`文件 ${first.name} 内容为空`, `File ${first.name} is empty`));
          return;
        }
        pickedFileName.set(first.name);
        pickedFileSize.set(first.size || Buffer.byteLength(text, "utf-8"));
        fileContent.set(text);
        applyAutoDetectedFormat(text);
        return;
      }
      if (e.uris && e.uris.length > 0) {
        const localPath = fileUriToPath(e.uris[0]);
        const text = await readFile(localPath, "utf8");
        if (!text.trim()) {
          importError.set(tr("拖入文件内容为空", "Dropped file is empty"));
          return;
        }
        const name = localPath.split(/[\\/]/).pop() || localPath;
        pickedFileName.set(name);
        pickedFileSize.set(Buffer.byteLength(text, "utf-8"));
        fileContent.set(text);
        applyAutoDetectedFormat(text);
        return;
      }
      if (e.links && e.links.length > 0) {
        const link = e.links[0].trim();
        if (link) {
          sourceMode.set("url");
          urlInput.set(link);
          urlFetchedContent.set("");
          lastFetchedUrl.set("");
          await handleFetchUrl();
        }
      }
    } catch (err) {
      importError.set(tr(`读取拖入文件失败：${String(err)}`, `Failed to read dropped file: ${String(err)}`));
    }
  };

  const openDiffPreviewWithPayload = async (meta: PendingImportMeta) => {
    const p = project();
    if (!p?.rootPath) return;
    importError.set("");
    previewLoading.set(true);
    try {
      const report = await InteropApi.previewImport(
        p.rootPath,
        meta.format,
        meta.rawPayload,
        meta.targetFolder,
      );
      const items = report.items ?? [];
      if (items.length === 0) {
        importError.set(
          tr("未解析出可导入的接口或数据模型，请检查内容与格式是否正确", "No importable endpoints or schemas found; please check the format"),
        );
        return;
      }
      const nextChecked: Record<string, boolean> = {};
      for (const item of items) {
        if (item.relPath && item.status !== "unchanged") {
          nextChecked[item.relPath] = true;
        }
      }
      const hasChanges = (report.addedCount ?? 0) + (report.modifiedCount ?? 0) > 0;
      const firstSel = hasChanges
        ? items.find((i) => i.status !== "unchanged")?.relPath ?? items[0]?.relPath ?? ""
        : items[0]?.relPath ?? "";
      diffFilter.set(hasChanges ? "changed" : "unchanged");
      checkedPaths.set(nextChecked);
      selectedPreviewPath.set(firstSel);
      pendingMeta.set(meta);
      previewReport.set(report);
    } catch (err) {
      importError.set(tr(`解析预览失败：${String(err)}`, `Failed to parse preview: ${String(err)}`));
    } finally {
      previewLoading.set(false);
    }
  };

  const handleImport = async () => {
    importError.set("");
    const mode = sourceMode();
    let raw = "";
    let sourceLabel = "";
    let sourceUrl = "";
    let sourceHeadersJson = "[]";
    if (mode === "text") {
      raw = inputText().trim();
      if (!raw) {
        importError.set(tr("请先粘贴或输入需要导入的内容", "Please paste or enter content to import"));
        return;
      }
      sourceLabel = raw.split("\n").find((l) => l.trim())?.trim().slice(0, 60) || tr("直接输入", "Direct Input");
    } else if (mode === "file") {
      raw = fileContent().trim();
      if (!raw) {
        importError.set(tr("请先选择或拖拽本地规范文件", "Please choose or drop a local spec file"));
        return;
      }
      sourceLabel = pickedFileName() || tr("上传文件", "Uploaded File");
    } else {
      const url = urlInput().trim();
      if (!url) {
        importError.set(tr("请输入要导入的远程 URL", "Please enter a remote URL to import"));
        return;
      }
      sourceUrl = url;
      sourceLabel = url;
      const hdrs = buildUrlHeaders();
      sourceHeadersJson = hdrs ? JSON.stringify(hdrs) : "[]";
      if (lastFetchedUrl() === url && urlFetchedContent().trim()) {
        raw = urlFetchedContent().trim();
      } else {
        const fetched = await handleFetchUrl();
        if (!fetched) return;
        raw = fetched.trim();
      }
    }

    const tab = importModalTab();
    const format: ImportFormatTab =
      tab === "openapi" || tab === "postman" || tab === "mcp" ? tab : "curl";
    const folder = effectiveImportFolder();

    // Scratchpad cURL opens directly as a temporary tab without writing to project disk.
    if (format === "curl" && (!project() || folder === "__scratchpad__")) {
      const ok = importCurlCommand(raw);
      if (ok) {
        resetImportState();
        importModalOpen.set(false);
      } else {
        importError.set(tr("解析 cURL 失败，请确认命令格式是否正确", "Failed to parse cURL; please verify the command syntax"));
      }
      return;
    }

    await openDiffPreviewWithPayload({
      format,
      sourceMode: mode,
      sourceLabel,
      sourceUrl,
      sourceHeadersJson,
      insecureTls: mode === "url" ? urlInsecureTls() : false,
      targetFolder: folder,
      rawPayload: raw,
    });
  };

  const handleConfirmCommit = async () => {
    const meta = pendingMeta();
    const selected = checkedCommitItems();
    if (!meta || selected.length === 0 || committingImport()) return;
    committingImport.set(true);
    try {
      const ok = await commitStagedImport({
        rootPath: project()?.rootPath ?? "",
        format: meta.format,
        sourceMode: meta.sourceMode,
        sourceLabel: meta.sourceLabel,
        sourceUrl: meta.sourceUrl,
        sourceHeadersJson: meta.sourceHeadersJson,
        insecureTls: meta.insecureTls,
        targetFolder: meta.targetFolder,
        rawPayload: meta.rawPayload,
        files: selected.map((i) => ({
          relPath: i.relPath ?? "",
          newYaml: i.newYaml ?? "",
        })),
      });
      if (ok) {
        resetImportState();
        importModalOpen.set(false);
      }
    } finally {
      committingImport.set(false);
    }
  };

  const handleHistoryReimport = async (entry: ImportHistoryEntry, refetchLiveUrl: boolean) => {
    const fmt: ImportFormatTab =
      entry.format === "openapi" || entry.format === "postman" || entry.format === "mcp"
        ? entry.format
        : "curl";
    const folder = entry.targetFolder || (fmt === "mcp" ? "mcp" : "collections");
    importError.set("");
    importTargetFolder.set(folder);
    importModalTab.set(fmt);

    if (refetchLiveUrl && entry.sourceUrl) {
      let headers: KvParam[] | null = null;
      try {
        const parsed = JSON.parse(entry.sourceHeadersJson || "[]");
        if (Array.isArray(parsed) && parsed.length > 0) headers = parsed as KvParam[];
      } catch {
        // ignore invalid saved header json
      }
      previewLoading.set(true);
      try {
        const freshText = await InteropApi.fetchRemoteText(
          entry.sourceUrl,
          headers,
          Boolean(entry.insecureTls),
        );
        await openDiffPreviewWithPayload({
          format: fmt,
          sourceMode: "url",
          sourceLabel: entry.sourceLabel || entry.sourceUrl,
          sourceUrl: entry.sourceUrl,
          sourceHeadersJson: entry.sourceHeadersJson || "[]",
          insecureTls: Boolean(entry.insecureTls),
          targetFolder: folder,
          rawPayload: freshText,
        });
      } catch (err) {
        importError.set(tr(`重新拉取远程 URL 失败：${String(err)}`, `Failed to re-fetch remote URL: ${String(err)}`));
        previewLoading.set(false);
      }
      return;
    }

    try {
      const savedPayload = InteropApi.getImportHistoryPayload(entry.id ?? "");
      if (!savedPayload.trim()) {
        importError.set(
          tr("该条历史记录未保存原始快照，请重新上传或拉取 URL", "This history entry has no saved snapshot; please re-upload or re-fetch the URL"),
        );
        return;
      }
      await openDiffPreviewWithPayload({
        format: fmt,
        sourceMode:
          entry.sourceMode === "file" || entry.sourceMode === "url" ? entry.sourceMode : "text",
        sourceLabel: entry.sourceLabel || FORMAT_TAB_LABELS[fmt],
        sourceUrl: entry.sourceUrl ?? "",
        sourceHeadersJson: entry.sourceHeadersJson || "[]",
        insecureTls: Boolean(entry.insecureTls),
        targetFolder: folder,
        rawPayload: savedPayload,
      });
    } catch (err) {
      importError.set(tr(`读取历史导入快照失败：${String(err)}`, `Failed to load import history snapshot: ${String(err)}`));
    }
  };

  const handleExportToDisk = async () => {
    const p = project();
    if (!p?.rootPath) return;
    try {
      const written = await InteropApi.writeExportFile(
        p.rootPath,
        exportFileName(),
        exportedContent(),
      );
      notify(tr(`已导出文档至 ${written}`, `Exported documentation to ${written}`), "success");
    } catch (err) {
      notify(tr(`导出文件失败: ${String(err)}`, `Failed to export file: ${String(err)}`), "error");
    }
  };

  return (
    <Dialog
      open={importModalOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) closeModal();
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="import-export-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[960px] max-w-[94%] h-[620px] max-h-[88%] bg-card border border-border rounded-xl shadow-2xl flex-col overflow-hidden"
      >
      <View class="px-4 py-2.5 border-b border-border bg-sidebar flex-row items-center justify-between">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <Text class="text-sm font-bold text-foreground line-clamp-1">
            {inPreviewStage()
              ? tr(`导入变更对比预览 · ${pendingMeta()?.sourceLabel || ""}`, `Import Diff Preview · ${pendingMeta()?.sourceLabel || ""}`)
              : project()
                ? tr("导入协议资产 & 导出项目文档", "Import Protocol Assets & Export Docs")
                : tr("导入 cURL", "Import cURL")}
          </Text>
          <If when={inPreviewStage()}>
            <View class="px-2 py-0.5 rounded bg-primary/12 border border-primary/30 shrink-0">
              <Text class="text-[10px] font-mono font-semibold text-primary">
                {tr("目标", "Target")}: {previewReport()?.targetFolder}/
              </Text>
            </View>
          </If>
        </View>
        <Button
          onPress={closeModal}
          class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
        >
          <Text class="text-xs text-secondary-foreground">{tr("关闭", "Close")}</Text>
        </Button>
      </View>

      <If when={!inPreviewStage()}>
        <View class="px-4 py-2 border-b border-border bg-muted/30">
          <Tabs orientation="horizontal" class="flex-row gap-1 flex-wrap">
            {(
              [
                ["curl", "cURL", "import-tab-curl"],
                ["openapi", "OpenAPI 3.x", "import-tab-openapi"],
                ["postman", "Postman / Apifox", "import-tab-postman"],
                ["mcp", "mcpServers JSON", "import-tab-mcp"],
                [
                  "history",
                  importHistory().length > 0
                    ? tr(`导入历史 (${importHistory().length})`, `History (${importHistory().length})`)
                    : tr("导入历史", "History"),
                  "import-tab-history",
                ],
                ["export", tr("导出文档 (MD/OAS/HTML)", "Export Docs (MD/OAS/HTML)"), "import-tab-export"],
              ] as const
            ).filter(([id]) => project() || id === "curl").map(([id, label, tid]) => (
              <Tab
                testID={tid}
                selected={
                  id === "export"
                    ? isExportTab()
                    : importModalTab() === id
                }
                onPress={() => {
                  importModalTab.set(id);
                  importError.set("");
                  autoDetectedHint.set("");
                }}
                class="px-3 py-1 rounded-md hover:bg-accent/60 selected:bg-primary/15 selected:border selected:border-primary/40"
              >
                <Text
                  class={
                    (id === "export" ? isExportTab() : importModalTab() === id)
                      ? "text-xs font-semibold text-primary"
                      : "text-xs font-medium text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </Tab>
            ))}
          </Tabs>
        </View>
      </If>

      <View class="flex-1 p-4 flex-col gap-3 overflow-hidden">
        {/* Stage B: Pre-Import Diff Preview */}
        <If when={inPreviewStage()}>
          <View testID="import-diff-preview" class="flex-1 min-h-0 flex-col gap-2.5 overflow-hidden">
            {/* Summary Filter Bar */}
            <View class="flex-row items-center justify-between gap-2 flex-wrap px-2.5 py-2 rounded-lg bg-muted/35 border border-border shrink-0">
              <View class="flex-row items-center gap-1 flex-wrap">
                <Button
                  testID="import-diff-back-btn"
                  onPress={clearPreviewState}
                  class="h-7 px-2.5 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center mr-1"
                >
                  <Text class="text-xs text-secondary-foreground">{tr("← 返回修改", "← Back to Edit")}</Text>
                </Button>
                {(
                  [
                    [
                      "changed",
                      tr(
                        `全部变更 (${(previewReport()?.addedCount ?? 0) + (previewReport()?.modifiedCount ?? 0)})`,
                        `All Changes (${(previewReport()?.addedCount ?? 0) + (previewReport()?.modifiedCount ?? 0)})`,
                      ),
                      "import-diff-filter-changed",
                    ],
                    ["added", tr(`新增 +${previewReport()?.addedCount ?? 0}`, `Added +${previewReport()?.addedCount ?? 0}`), "import-diff-filter-added"],
                    ["modified", tr(`更新 ~${previewReport()?.modifiedCount ?? 0}`, `Updated ~${previewReport()?.modifiedCount ?? 0}`), "import-diff-filter-modified"],
                    ["schemas", tr(`数据模型 (${previewReport()?.schemaCount ?? 0})`, `Models (${previewReport()?.schemaCount ?? 0})`), "import-diff-filter-schemas"],
                    ["unchanged", tr(`未变更 (${previewReport()?.unchangedCount ?? 0})`, `Unchanged (${previewReport()?.unchangedCount ?? 0})`), "import-diff-filter-unchanged"],
                  ] as const
                ).map(([fid, label, tid]) => (
                  <Button
                    testID={tid}
                    onPress={() => {
                      diffFilter.set(fid);
                      const nextFirst = filteredPreviewItems()[0];
                      if (nextFirst?.relPath) selectedPreviewPath.set(nextFirst.relPath);
                    }}
                    class={
                      diffFilter() === fid
                        ? "h-6 px-2 rounded bg-primary/15 border border-primary/40 items-center justify-center"
                        : "h-6 px-2 rounded hover:bg-accent/60 items-center justify-center"
                    }
                  >
                    <Text
                      class={
                        diffFilter() === fid
                          ? "text-[11px] font-semibold text-primary"
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      {label}
                    </Text>
                  </Button>
                ))}
              </View>

              <View class="flex-row items-center gap-1.5 shrink-0">
                <Button
                  onPress={() => {
                    const rep = previewReport();
                    if (!rep) return;
                    const selectAll = !allChangedChecked();
                    const next: Record<string, boolean> = {};
                    if (selectAll) {
                      for (const item of rep.items ?? []) {
                        if (item.relPath && item.status !== "unchanged") next[item.relPath] = true;
                      }
                    }
                    checkedPaths.set(next);
                  }}
                  class="h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                >
                  <Text class="text-[11px] text-secondary-foreground">
                    {allChangedChecked() ? tr("取消全选", "Unselect All") : tr("全选变更", "Select All Changes")}
                  </Text>
                </Button>
                <Button
                  onPress={() => diffLayout.update((l) => (l === "split" ? "unified" : "split"))}
                  class="h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                >
                  <Text class="text-[11px] text-secondary-foreground">
                    {diffLayout() === "split" ? tr("Unified 视图", "Unified View") : tr("Split 视图", "Split View")}
                  </Text>
                </Button>
              </View>
            </View>

            {/* Left Items List + Right YAML DiffView */}
            <View class="flex-1 min-h-0 flex-row gap-3 overflow-hidden">
              <View class="w-76 shrink-0 flex-col border border-border rounded-lg bg-sidebar/40 overflow-hidden">
                <List
                  each={filteredPreviewItems()}
                  keyExtractor={(item) => item.relPath || item.displayName || ""}
                  contentClass="p-1.5 gap-1"
                  class="flex-1 min-h-0"
                  empty={
                    <View class="p-6 items-center justify-center gap-1">
                      <Text class="text-xs text-muted-foreground">{tr("当前筛选下无条目", "No items match this filter")}</Text>
                    </View>
                  }
                >
                  {(item, idx) => {
                    const st = () => statusBadgeStyle(item().status);
                    const isChecked = () => Boolean(item().relPath && checkedPaths()[item().relPath!]);
                    const isSelected = () => selectedPreviewItem()?.relPath === item().relPath;
                    return (
                      <View
                        class={
                          isSelected()
                            ? "px-2 py-1.5 rounded-md bg-primary/12 border border-primary/40 flex-row items-center gap-2"
                            : "px-2 py-1.5 rounded-md hover:bg-accent/60 border border-transparent flex-row items-center gap-2"
                        }
                      >
                        <If when={item().status !== "unchanged"}>
                          <Checkbox
                            testID={`import-diff-check-${idx()}`}
                            checked={isChecked()}
                            onChange={(e) => {
                              const rp = item().relPath;
                              if (!rp) return;
                              checkedPaths.update((prev) => ({ ...prev, [rp]: e.checked }));
                            }}
                            class="items-center justify-center shrink-0"
                            indicatorClass="size-3.5 rounded border border-input bg-card checked:bg-primary items-center justify-center"
                            indicator={
                              <If when={isChecked()}>
                                <Text class="text-[9px] text-primary-foreground">✓</Text>
                              </If>
                            }
                          />
                        </If>
                        <Button
                          onPress={() => {
                            if (item().relPath) selectedPreviewPath.set(item().relPath!);
                          }}
                          class="flex-1 min-w-0 items-start gap-0.5"
                        >
                          <View class="w-full flex-row items-center gap-1.5 min-w-0">
                            <Text
                              style={{ color: st().color }}
                              class="text-xs font-mono font-bold shrink-0"
                            >
                              {st().symbol}
                            </Text>
                            <Text
                              style={{ color: previewBadgeColor(item().badge) }}
                              class="text-[10px] font-mono font-bold shrink-0"
                            >
                              {item().badge}
                            </Text>
                            <Text class="text-xs font-medium text-foreground flex-1 min-w-0 line-clamp-1">
                              {item().displayName}
                            </Text>
                          </View>
                          <View class="w-full flex-row items-center justify-between gap-1.5 min-w-0">
                            <Text
                              class="text-[10px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1"
                              style={{ textOverflow: "ellipsis-middle" }}
                            >
                              {item().subLabel || item().relPath}
                            </Text>
                            <If when={(item().preservedCasesCount ?? 0) > 0}>
                              <Text class="text-[9px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                                {tr(`保留 ${item().preservedCasesCount} 用例`, `Keeps ${item().preservedCasesCount} cases`)}
                              </Text>
                            </If>
                          </View>
                        </Button>
                      </View>
                    );
                  }}
                </List>
              </View>

              <View class="flex-1 min-w-0 min-h-0 flex-col border border-border rounded-lg bg-card overflow-hidden">
                <If
                  when={selectedPreviewItem()}
                  else={
                    <View class="flex-1 items-center justify-center p-6">
                      <Text class="text-xs text-muted-foreground">
                        {tr("选择左侧条目查看 YAML 变更对比", "Select an item on the left to inspect its YAML diff")}
                      </Text>
                    </View>
                  }
                >
                  {(sel) => (
                    <View class="flex-1 min-h-0 flex-col overflow-hidden">
                      <View class="px-3 py-1.5 border-b border-border bg-muted/40 flex-row items-center justify-between gap-2 shrink-0">
                        <Text
                          class="text-[11px] font-mono text-foreground flex-1 min-w-0 line-clamp-1"
                          style={{ textOverflow: "ellipsis-middle" }}
                        >
                          {sel().relPath}
                        </Text>
                        <View class="flex-row items-center gap-2 shrink-0">
                          <If when={(sel().preservedCasesCount ?? 0) > 0}>
                            <Text class="text-[10px] text-emerald-600 dark:text-emerald-400">
                              {tr(
                                `已自动保留 ${sel().preservedCasesCount} 个 Saved Cases`,
                                `Auto-preserved ${sel().preservedCasesCount} saved cases`,
                              )}
                            </Text>
                          </If>
                          <View
                            style={{
                              backgroundColor: `${statusBadgeStyle(sel().status).color}1f`,
                              borderColor: `${statusBadgeStyle(sel().status).color}55`,
                              borderWidth: 1,
                            }}
                            class="px-1.5 py-0.5 rounded"
                          >
                            <Text
                              style={{ color: statusBadgeStyle(sel().status).color }}
                              class="text-[10px] font-semibold"
                            >
                              {statusBadgeStyle(sel().status).label}
                            </Text>
                          </View>
                        </View>
                      </View>
                      <DiffView
                        oldValue={sel().oldYaml ?? ""}
                        newValue={sel().newYaml ?? ""}
                        language="yaml"
                        layout={diffLayout()}
                        expandAll={true}
                        fontSize={12}
                        lineHeight={18}
                        class="flex-1 min-h-0 bg-card"
                      />
                    </View>
                  )}
                </If>
              </View>
            </View>

            {/* Preview Footer */}
            <View class="flex-row items-center justify-between gap-2 shrink-0">
              <Text class="text-xs text-muted-foreground">
                {tr(
                  `已勾选 ${checkedCommitItems().length} 项变更写入磁盘（未变更文件不会覆写，已有测试用例与脚本将保留）`,
                  `${checkedCommitItems().length} change(s) selected to write (unchanged files untouched; saved cases & scripts preserved)`,
                )}
              </Text>
              <View class="flex-row items-center gap-2">
                <Button
                  onPress={clearPreviewState}
                  class="h-8 px-3 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                >
                  <Text class="text-xs text-secondary-foreground">{tr("返回", "Back")}</Text>
                </Button>
                <Button
                  testID="import-confirm-btn"
                  disabled={checkedCommitItems().length === 0 || committingImport()}
                  onPress={() => void handleConfirmCommit()}
                  class="h-8 px-4 rounded bg-primary items-center justify-center disabled:opacity-50"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">
                    {committingImport()
                      ? tr("写入中...", "Writing...")
                      : checkedCommitItems().length === 0
                        ? tr("无可写入变更", "No Changes to Write")
                        : tr(`确认导入 (${checkedCommitItems().length} 项)`, `Confirm Import (${checkedCommitItems().length})`)}
                  </Text>
                </Button>
              </View>
            </View>
          </View>
        </If>

        {/* Stage A: Normal Tabs (Input / Import History / Export) */}
        <If when={!inPreviewStage()}>
        <If when={isHistoryTab()}>
          <View testID="import-history-pane" class="flex-1 min-h-0 flex-col gap-2.5 overflow-hidden">
            <View class="flex-row items-center justify-between gap-2 shrink-0">
              <Text class="text-xs text-muted-foreground">
                {tr(
                  "记录当前项目的历次导入来源、目录与变更统计，可一键重新对比导入或重新拉取最新远程 URL。",
                  "Tracks past import sources, target folders, and diff stats for one-click re-sync or URL re-fetch.",
                )}
              </Text>
              <If when={importHistory().length > 0}>
                <Button
                  testID="import-history-clear-btn"
                  onPress={() => clearProjectImportHistory()}
                  class="h-7 px-2.5 rounded bg-secondary hover:bg-destructive/15 border border-border items-center justify-center shrink-0"
                >
                  <Text class="text-[11px] text-secondary-foreground">{tr("清空历史", "Clear History")}</Text>
                </Button>
              </If>
            </View>

            <If when={Boolean(importError())}>
              <View
                testID="import-error-banner"
                class="px-3 py-1.5 rounded-md bg-destructive/10 border border-destructive/30 shrink-0"
              >
                <Text class="text-xs text-destructive">{importError()}</Text>
              </View>
            </If>

            <List
              each={importHistory()}
              keyExtractor={(item) => item.id || String(item.createdAt || "")}
              contentClass="gap-2 pb-2"
              class="flex-1 min-h-0"
              empty={
                <View class="p-10 rounded-lg border border-dashed border-border bg-muted/15 items-center justify-center gap-1.5">
                  <TitleIcon name="clock" size={20} />
                  <Text class="text-xs font-medium text-foreground">{tr("暂无导入历史记录", "No import history yet")}</Text>
                  <Text class="text-[11px] text-muted-foreground">
                    {tr(
                      "完成任意一次导入后将自动保存在此，便于回溯与再次同步",
                      "Completed imports are saved here automatically for auditing and quick re-sync",
                    )}
                  </Text>
                </View>
              }
            >
              {(entry, idx) => (
                <View
                  testID={`import-history-item-${idx()}`}
                  class="p-3 rounded-lg bg-background border border-border flex-row items-center justify-between gap-3"
                >
                  <View class="flex-1 min-w-0 gap-1">
                    <View class="flex-row items-center gap-1.5 flex-wrap">
                      <View class="px-1.5 py-0.5 rounded bg-primary/12 border border-primary/30">
                        <Text class="text-[10px] font-mono font-semibold text-primary">
                          {(entry().format || "openapi").toUpperCase()}
                        </Text>
                      </View>
                      <View class="px-1.5 py-0.5 rounded bg-muted border border-border">
                        <Text class="text-[10px] text-muted-foreground">
                          {entry().sourceMode === "url"
                            ? "URL"
                            : entry().sourceMode === "file"
                              ? tr("文件", "File")
                              : tr("文本", "Text")}
                        </Text>
                      </View>
                      <Text
                        class="text-xs font-semibold text-foreground flex-1 min-w-0 line-clamp-1"
                        style={{ textOverflow: "ellipsis-middle" }}
                      >
                        {entry().sourceLabel || entry().sourceUrl || tr("导入任务", "Import Job")}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-2.5 flex-wrap">
                      <Text class="text-[11px] font-mono text-muted-foreground">
                        {formatHistoryTimestamp(entry().createdAt)}
                      </Text>
                      <Text class="text-[11px] font-mono text-muted-foreground">
                        {tr("目录", "Folder")}: {entry().targetFolder || "collections"}/
                      </Text>
                      <Text class="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                        +{entry().addedCount ?? 0} {tr("新增", "added")}
                      </Text>
                      <Text class="text-[11px] font-mono text-amber-600 dark:text-amber-400">
                        ~{entry().modifiedCount ?? 0} {tr("更新", "updated")}
                      </Text>
                      <If when={(entry().schemaCount ?? 0) > 0}>
                        <Text class="text-[11px] font-mono text-violet-600 dark:text-violet-400">
                          {entry().schemaCount} {tr("模型", "models")}
                        </Text>
                      </If>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-1.5 shrink-0">
                    <If when={entry().sourceMode === "url" && Boolean(entry().sourceUrl)}>
                      <Button
                        testID={`import-history-refetch-${idx()}`}
                        disabled={previewLoading()}
                        onPress={() => void handleHistoryReimport(entry(), true)}
                        class="h-7 px-2.5 rounded bg-primary/12 hover:bg-primary/20 border border-primary/35 items-center justify-center"
                      >
                        <Text class="text-[11px] font-semibold text-primary">
                          {tr("拉取最新并对比", "Re-fetch & Diff")}
                        </Text>
                      </Button>
                    </If>
                    <If when={Boolean(entry().hasPayload)}>
                      <Button
                        testID={`import-history-reimport-${idx()}`}
                        disabled={previewLoading()}
                        onPress={() => void handleHistoryReimport(entry(), false)}
                        class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                      >
                        <Text class="text-[11px] font-medium text-secondary-foreground">
                          {tr("重新对比导入", "Re-diff & Import")}
                        </Text>
                      </Button>
                    </If>
                    <Button
                      testID={`import-history-delete-${idx()}`}
                      onPress={() => {
                        if (entry().id) deleteImportHistoryRecord(entry().id!);
                      }}
                      class="h-7 px-2 rounded hover:bg-destructive/15 items-center justify-center"
                    >
                      <Text class="text-[11px] text-muted-foreground">{tr("删除", "Delete")}</Text>
                    </Button>
                  </View>
                </View>
              )}
            </List>
          </View>
        </If>

        <If when={!isHistoryTab()}>
        <If
          when={isExportTab()}
          else={
            <View class="flex-1 flex-col gap-2.5 overflow-hidden">
              <View class="flex-row items-center justify-between gap-3 flex-wrap px-2.5 py-2 rounded-lg bg-muted/35 border border-border">
                <View class="flex-row items-center gap-0.5 p-0.5 rounded-md bg-background border border-border shrink-0">
                  {(
                    [
                      ["text", tr("直接输入", "Paste Text"), "import-source-text"],
                      ["file", tr("上传文件", "Upload File"), "import-source-file"],
                      ["url", tr("URL 导入", "Import URL"), "import-source-url"],
                    ] as const
                  ).map(([mode, label, tid]) => (
                    <Button
                      testID={tid}
                      selected={sourceMode() === mode}
                      onPress={() => {
                        sourceMode.set(mode);
                        importError.set("");
                      }}
                      class={
                        sourceMode() === mode
                          ? "h-6 px-2.5 rounded bg-primary/15 border border-primary/40 items-center justify-center"
                          : "h-6 px-2.5 rounded hover:bg-accent/60 items-center justify-center"
                      }
                    >
                      <Text
                        class={
                          sourceMode() === mode
                            ? "text-xs font-semibold text-primary"
                            : "text-xs font-medium text-muted-foreground"
                        }
                      >
                        {label}
                      </Text>
                    </Button>
                  ))}
                </View>

                <If when={Boolean(project())}>
                  <View class="flex-row items-center gap-2 min-w-0 flex-1 justify-end">
                    <Text class="text-xs font-medium text-foreground shrink-0">{tr("导入至目录", "Target Folder")}</Text>
                    <AppSelect
                      testID="import-folder-select"
                      value={effectiveImportFolder()}
                      options={importFolderOptions()}
                      onChange={(val) => {
                        if (val) importTargetFolder.set(val);
                      }}
                      popupClass="min-w-72"
                      trigger={
                        <View class="h-7 min-w-44 max-w-60 px-2.5 flex-row items-center justify-between gap-2 rounded-md bg-background hover:bg-accent/50 border border-input">
                          <Text class="text-xs font-medium text-foreground line-clamp-1">
                            {selectedFolderTitle()}
                          </Text>
                          <Text class="text-xs text-muted-foreground shrink-0">▾</Text>
                        </View>
                      }
                    />
                    <Text class="text-[11px] font-mono text-muted-foreground shrink-0">
                      {effectiveImportFolder() === "__scratchpad__"
                        ? tr("仅打开工作台标签", "Open tab only")
                        : `${effectiveImportFolder()}/`}
                    </Text>
                  </View>
                </If>
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-xs text-muted-foreground flex-1 min-w-0 line-clamp-1">
                  {importModalTab() === "curl"
                    ? project()
                      ? tr(
                          "支持 HTTP 与 AI SSE 的 curl 命令，自动导入至选定目录并打开标签页。",
                          "Supports HTTP and AI SSE cURL commands; imports into the selected folder and opens a tab.",
                        )
                      : tr(
                          "支持 HTTP 与 AI SSE 的 curl 命令，直接打开为可运行工作台标签页。",
                          "Supports HTTP and AI SSE cURL commands; opens directly as a runnable scratchpad tab.",
                        )
                    : importModalTab() === "openapi"
                      ? tr(
                          "支持 Swagger 2.0 与 OpenAPI 3.0 / 3.1 JSON 或 YAML，同步接口与 definitions / components.schemas 数据模型。",
                          "Supports Swagger 2.0 and OpenAPI 3.0 / 3.1 JSON or YAML, syncing endpoints and schemas.",
                        )
                      : importModalTab() === "postman"
                        ? tr(
                            "支持 Postman Collection v2.1 / Environment 或 Apifox 导出 JSON，无损导入至选定目录。",
                            "Supports Postman Collection v2.1 / Environment or Apifox JSON exports into the selected folder.",
                          )
                        : tr(
                            "支持 Claude Desktop / Cursor 的 mcpServers JSON，一键生成 *.mcp.yaml。",
                            "Supports Claude Desktop / Cursor mcpServers JSON to generate *.mcp.yaml files.",
                          )}
                </Text>
                <If when={Boolean(autoDetectedHint())}>
                  <View class="px-2 py-0.5 rounded bg-primary/10 border border-primary/30 shrink-0">
                    <Text class="text-[11px] font-medium text-primary">{autoDetectedHint()}</Text>
                  </View>
                </If>
              </View>

              <If when={sourceMode() === "text"}>
                <Input
                  testID="import-text-input"
                  multiline={true}
                  value={inputText()}
                  placeholder={
                    importModalTab() === "curl"
                      ? "curl -X POST https://api.example.com/v1/orders -H 'Content-Type: application/json' -d '{\"sku_id\":\"A1\"}'"
                      : "{ ... }"
                  }
                  onChange={(e) => {
                    inputText.set(e.value);
                    if (importError()) importError.set("");
                  }}
                  class="flex-1 p-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
                />
              </If>

              <If when={sourceMode() === "file"}>
                <View
                  testID="import-file-dropzone"
                  onFileDragEnter={() => dragActive.set(true)}
                  onFileDragLeave={() => dragActive.set(false)}
                  onFileDrop={(e) => void handleFileDrop(e)}
                  class="flex-1 min-h-0 flex-col gap-2 overflow-hidden"
                >
                  <If
                    when={Boolean(fileContent())}
                    else={
                      <View
                        class={
                          dragActive()
                            ? "flex-1 rounded-lg border-2 border-dashed border-primary bg-primary/10 items-center justify-center p-6 gap-2.5"
                            : "flex-1 rounded-lg border border-dashed border-border bg-muted/20 hover:bg-muted/35 items-center justify-center p-6 gap-2.5"
                        }
                      >
                        <View class="size-10 rounded-full bg-primary/10 border border-primary/25 items-center justify-center">
                          <TitleIcon name="import" size={20} color={token("primary")} />
                        </View>
                        <Text class="text-xs font-semibold text-foreground">
                          {dragActive()
                            ? tr("松开鼠标即可载入文件", "Release to load file")
                            : tr("拖拽文件到此处，或点击选择本地文件", "Drop a file here, or click to choose a local file")}
                        </Text>
                        <Text class="text-[11px] text-muted-foreground">
                          {tr(
                            "支持 .yaml / .yml / .json / .txt / .sh，载入后自动识别 OpenAPI、Postman、Apifox、mcpServers 与 cURL",
                            "Supports .yaml / .yml / .json / .txt / .sh with auto-detection for OpenAPI, Postman, Apifox, mcpServers, and cURL",
                          )}
                        </Text>
                        <Button
                          testID="import-pick-file-btn"
                          onPress={() => void handlePickFile()}
                          class="mt-1 h-8 px-4 rounded-md bg-primary items-center justify-center"
                        >
                          <Text class="text-xs font-semibold text-primary-foreground">{tr("选择本地文件", "Choose Local File")}</Text>
                        </Button>
                      </View>
                    }
                  >
                    <View class="px-3 py-2 rounded-lg bg-muted/40 border border-border flex-row items-center justify-between gap-2 shrink-0">
                      <View class="flex-row items-center gap-2 min-w-0 flex-1">
                        <TitleIcon name="import" size={14} color={token("primary")} />
                        <Text
                          class="text-xs font-medium text-foreground min-w-0 shrink line-clamp-1"
                          style={{ textOverflow: "ellipsis-middle" }}
                        >
                          {pickedFileName()}
                        </Text>
                        <Text class="text-[11px] font-mono text-muted-foreground shrink-0">
                          {formatByteSize(pickedFileSize())}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1.5 shrink-0">
                        <Button
                          testID="import-pick-file-btn"
                          onPress={() => void handlePickFile()}
                          class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                        >
                          <Text class="text-[11px] text-secondary-foreground">{tr("更换文件", "Replace File")}</Text>
                        </Button>
                        <Button
                          testID="import-edit-loaded-btn"
                          onPress={() => {
                            inputText.set(fileContent());
                            sourceMode.set("text");
                          }}
                          class="h-7 px-2.5 rounded bg-secondary hover:bg-accent border border-border items-center justify-center"
                        >
                          <Text class="text-[11px] text-secondary-foreground">{tr("转至文本编辑", "Edit as Text")}</Text>
                        </Button>
                        <Button
                          testID="import-clear-file-btn"
                          onPress={() => {
                            pickedFileName.set("");
                            pickedFileSize.set(0);
                            fileContent.set("");
                            autoDetectedHint.set("");
                          }}
                          class="h-7 px-2 rounded hover:bg-destructive/15 items-center justify-center"
                        >
                          <Text class="text-[11px] text-muted-foreground">{tr("移除", "Remove")}</Text>
                        </Button>
                      </View>
                    </View>
                    <View class="flex-1 min-h-0 rounded-lg border border-border overflow-hidden">
                      <SmartCodeEditor
                        testID="import-file-preview"
                        value={fileContent}
                        language={filePreviewLanguage}
                        readOnly={true}
                        showToolbar={false}
                      />
                    </View>
                  </If>
                </View>
              </If>

              <If when={sourceMode() === "url"}>
                <View class="flex-1 min-h-0 flex-col gap-2 overflow-hidden">
                  <View class="flex-row items-center gap-2 shrink-0">
                    <Input
                      testID="import-url-input"
                      value={urlInput()}
                      placeholder="https://petstore3.swagger.io/api/v3/openapi.json"
                      onChange={(e) => {
                        urlInput.set(e.value);
                        if (importError()) importError.set("");
                      }}
                      onSubmit={() => void handleFetchUrl()}
                      class="flex-1 h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-input rounded-md"
                    />
                    <Button
                      testID="import-fetch-url-btn"
                      disabled={urlFetching()}
                      onPress={() => void handleFetchUrl()}
                      class="h-8 px-3 rounded-md bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
                    >
                      <Text class="text-xs font-medium text-secondary-foreground">
                        {urlFetching() ? tr("拉取中...", "Fetching...") : tr("获取预览", "Fetch Preview")}
                      </Text>
                    </Button>
                  </View>

                  <View class="flex-row items-center gap-2 shrink-0">
                    <Text class="text-[11px] text-muted-foreground shrink-0">{tr("请求头", "Header")}</Text>
                    <Input
                      testID="import-url-header-key"
                      value={urlHeaderKey()}
                      placeholder="Authorization"
                      onChange={(e) => urlHeaderKey.set(e.value)}
                      class="w-36 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                    />
                    <Input
                      testID="import-url-header-val"
                      value={urlHeaderVal()}
                      placeholder={tr("Bearer <token>（可选，用于私有文档鉴权）", "Bearer <token> (optional, for private specs)")}
                      onChange={(e) => urlHeaderVal.set(e.value)}
                      class="flex-1 h-7 px-2 text-xs font-mono bg-background text-foreground border border-input rounded"
                    />
                    <Checkbox
                      testID="import-url-insecure-tls"
                      checked={urlInsecureTls()}
                      onChange={(e) => urlInsecureTls.set(e.checked)}
                      class="flex-row items-center gap-1.5 shrink-0"
                      indicatorClass="size-3.5 rounded border border-input bg-card checked:bg-primary items-center justify-center shrink-0"
                      indicator={
                        <If when={urlInsecureTls()}>
                          <Text class="text-[9px] text-primary-foreground">✓</Text>
                        </If>
                      }
                    >
                      <Text class="text-[11px] text-foreground">{tr("跳过 TLS 校验", "Skip TLS Verify")}</Text>
                    </Checkbox>
                  </View>

                  <If
                    when={Boolean(urlFetchedContent())}
                    else={
                      <View class="flex-1 rounded-lg border border-dashed border-border bg-muted/20 items-center justify-center p-6 gap-2">
                        <View class="size-9 rounded-full bg-primary/10 border border-primary/25 items-center justify-center">
                          <TitleIcon name="globe" size={18} color={token("primary")} />
                        </View>
                        <Text class="text-xs font-medium text-foreground">
                          {tr("通过 HTTP / HTTPS 链接远程拉取接口文档", "Fetch API Specs Remotely via HTTP / HTTPS")}
                        </Text>
                        <Text class="text-[11px] text-muted-foreground">
                          {tr(
                            "自动复用全局代理与自定义 CA 证书；可直接点击「解析并导入」或先「获取预览」检查内容",
                            'Automatically uses global proxy and custom CA certs; click "Next: Diff & Import" or "Fetch Preview" first',
                          )}
                        </Text>
                      </View>
                    }
                  >
                    <View class="px-3 py-1.5 rounded-lg bg-muted/40 border border-border flex-row items-center justify-between gap-2 shrink-0">
                      <Text
                        class="text-[11px] font-mono text-muted-foreground flex-1 min-w-0 line-clamp-1"
                        style={{ textOverflow: "ellipsis-middle" }}
                      >
                        {tr("已拉取", "Fetched")} {formatByteSize(Buffer.byteLength(urlFetchedContent(), "utf-8"))} · {lastFetchedUrl()}
                      </Text>
                      <Button
                        testID="import-edit-fetched-btn"
                        onPress={() => {
                          inputText.set(urlFetchedContent());
                          sourceMode.set("text");
                        }}
                        class="h-6 px-2 rounded bg-secondary hover:bg-accent border border-border items-center justify-center shrink-0"
                      >
                        <Text class="text-[11px] text-secondary-foreground">{tr("转至文本编辑", "Edit as Text")}</Text>
                      </Button>
                    </View>
                    <View class="flex-1 min-h-0 rounded-lg border border-border overflow-hidden">
                      <SmartCodeEditor
                        testID="import-url-preview"
                        value={urlFetchedContent}
                        language={urlPreviewLanguage}
                        readOnly={true}
                        showToolbar={false}
                      />
                    </View>
                  </If>
                </View>
              </If>

              <If when={Boolean(importError())}>
                <View
                  testID="import-error-banner"
                  class="px-3 py-1.5 rounded-md bg-destructive/10 border border-destructive/30 flex-row items-center justify-between gap-2 shrink-0"
                >
                  <Text class="text-xs text-destructive flex-1">{importError()}</Text>
                </View>
              </If>

              <View class="flex-row justify-end gap-2 shrink-0">
                <Button
                  testID="import-submit-btn"
                  disabled={urlFetching() || previewLoading()}
                  onPress={() => void handleImport()}
                  class="h-8 px-4 rounded bg-primary items-center justify-center disabled:opacity-50"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">
                    {urlFetching()
                      ? tr("拉取中...", "Fetching...")
                      : previewLoading()
                        ? tr("生成对比预览...", "Generating Diff Preview...")
                        : !project() || effectiveImportFolder() === "__scratchpad__"
                          ? tr("解析并打开速调", "Parse & Open Scratchpad")
                          : tr("下一步：对比并导入", "Next: Diff & Import")}
                  </Text>
                </Button>
              </View>
            </View>
          }
        >
          <View class="flex-1 flex-col gap-2 overflow-hidden">
            <View class="flex-row items-center justify-between gap-2 flex-wrap">
              <View class="flex-row items-center gap-1.5">
                {(
                  [
                    ["markdown", "Markdown", "export-format-markdown"],
                    ["openapi", "OpenAPI 3.1 (YAML)", "export-format-openapi"],
                    ["html", tr("离线单文件 HTML", "Offline Single-File HTML"), "export-format-html"],
                  ] as const
                ).map(([fmt, label, tid]) => (
                  <Button
                    testID={tid}
                    onPress={() => exportFormat.set(fmt)}
                    class={
                      exportFormat() === fmt
                        ? "px-2.5 py-1 rounded bg-primary/15 border border-primary/50"
                        : "px-2.5 py-1 rounded bg-secondary border border-border"
                    }
                  >
                    <Text class="text-xs font-medium text-foreground">{label}</Text>
                  </Button>
                ))}
              </View>

              <View class="flex-row items-center gap-1.5">
                <Button
                  testID="export-save-file-btn"
                  onPress={() => void handleExportToDisk()}
                  class="h-7 px-2.5 rounded bg-secondary border border-border items-center justify-center"
                >
                  <Text class="text-xs text-secondary-foreground">
                    {tr("写入", "Write")} {exportFileName()}
                  </Text>
                </Button>
                <Button
                  onPress={async () => {
                    await Clipboard.writeText(exportedContent());
                    notify(
                      tr(
                        `已复制 ${exportFormat().toUpperCase()} 文档至剪贴板`,
                        `Copied ${exportFormat().toUpperCase()} documentation to clipboard`,
                      ),
                      "success",
                    );
                  }}
                  class="h-7 px-3 rounded bg-primary items-center justify-center"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">{tr("复制全部内容", "Copy All")}</Text>
                </Button>
              </View>
            </View>
            <SmartCodeEditor
              value={exportedContent}
              language={exportLanguage}
              readOnly={true}
              showToolbar={false}
            />
          </View>
        </If>
        </If>
        </If>
      </View>
      </View>
    </Dialog>
  );
}

export function NewEndpointModal() {
  const name = signal("");
  const kind = signal<ProtocolKind>("http");
  const folder = linkedSignal<string>(() => newEndpointDefaultFolder());

  return (
    <Dialog
      open={newEndpointModalOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) newEndpointModalOpen.set(false);
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="new-endpoint-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[460px] max-w-[92%] bg-card border border-border rounded-xl shadow-2xl p-4 gap-3"
      >
      <Text class="text-sm font-bold text-foreground">
        {tr("新建多协议接口 (YAML 落盘)", "New Multi-Protocol Endpoint (YAML)")}
      </Text>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">{tr("协议类型", "Protocol")}</Text>
        <AppSelect
          value={kind()}
          options={[
            { value: "http", title: "HTTP / REST / GraphQL", subtitle: ".http.yaml" },
            { value: "ws", title: "WebSocket", subtitle: ".ws.yaml" },
            { value: "aisse", title: tr("AI SSE 流式推理", "AI SSE Streaming"), subtitle: ".aisse.yaml" },
            { value: "mcp", title: "MCP Server", subtitle: ".mcp.yaml" },
            { value: "grpc", title: "gRPC", subtitle: ".grpc.yaml" },
          ]}
          onChange={(val) => {
            if (val) kind.set(val as ProtocolKind);
          }}
          popupClass="min-w-72"
          trigger={
            <View class="h-8 px-2.5 flex-row items-center justify-between bg-background border border-input hover:border-primary/60 rounded">
              <Text class="text-xs font-mono text-foreground">{kind().toUpperCase()}</Text>
              <Text class="text-xs text-muted-foreground">▾</Text>
            </View>
          }
        />
      </View>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">{tr("接口名称", "Endpoint Name")}</Text>
        <Input
          testID="new-endpoint-name-input"
          value={name()}
          placeholder={tr("例如：查询退款详情 / 实时行情流 / 订单助手", "e.g. Get Refund Details / Live Quotes / Order Assistant")}
          onChange={(e) => name.set(e.value)}
          class="h-8 px-2.5 text-xs bg-background text-foreground border border-border rounded"
        />
      </View>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">{tr("所属目录", "Target Folder")}</Text>
        <Input
          value={folder()}
          onChange={(e) => folder.set(e.value)}
          class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
        />
      </View>

      <View class="flex-row justify-end gap-2 pt-1">
        <Button
          onPress={() => newEndpointModalOpen.set(false)}
          class="h-8 px-3 rounded bg-secondary border border-border items-center justify-center"
        >
          <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
        </Button>
        <Button
          onPress={() => {
            const epName = name().trim() || `New ${kind().toUpperCase()}`;
            void createEndpointInProject(epName, kind(), folder());
            name.set("");
            newEndpointModalOpen.set(false);
          }}
          class="h-8 px-4 rounded bg-primary items-center justify-center"
        >
          <Text class="text-xs font-semibold text-primary-foreground">{tr("创建接口", "Create Endpoint")}</Text>
        </Button>
      </View>
      </View>
    </Dialog>
  );
}

export function NewFolderModal() {
  const name = signal("");
  const slug = signal("");
  const parent = linkedSignal<string>(() => newFolderParentPath() || "collections");

  const parentOptions = computed(() => {
    const opts: { value: string; title: string; subtitle?: string }[] = [
      { value: "collections", title: tr("collections (根目录)", "collections (Root)"), subtitle: tr("一级业务目录", "Top-level folder") },
    ];
    for (const f of project()?.folders ?? []) {
      const rp = f.relPath ?? "";
      if (rp.startsWith("collections/")) {
        opts.push({
          value: rp,
          title: `${f.name || rp}`,
          subtitle: rp,
        });
      }
    }
    return opts;
  });

  const previewSlug = computed(() => {
    const raw = (slug().trim() || name().trim()).toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
    return raw || "new_folder";
  });

  return (
    <Dialog
      open={newFolderModalOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) newFolderModalOpen.set(false);
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="new-folder-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[460px] max-w-[92%] bg-card border border-border rounded-xl shadow-2xl p-4 gap-3"
      >
        <Text class="text-sm font-bold text-foreground">{tr("新建接口目录 (_folder.yaml)", "New Endpoint Folder (_folder.yaml)")}</Text>

        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">{tr("上级目录", "Parent Folder")}</Text>
          <AppSelect
            testID="new-folder-parent-select"
            value={parent()}
            options={parentOptions()}
            onChange={(val) => {
              if (val) parent.set(val);
            }}
            popupClass="min-w-72"
            trigger={
              <View class="h-8 px-2.5 flex-row items-center justify-between bg-background border border-input hover:border-primary/60 rounded">
                <Text class="text-xs font-mono text-foreground line-clamp-1">{parent()}</Text>
                <Text class="text-xs text-muted-foreground">▾</Text>
              </View>
            }
          />
        </View>

        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">{tr("目录显示名称", "Folder Display Name")}</Text>
          <Input
            testID="new-folder-name-input"
            value={name()}
            placeholder={tr("例如：退款管理 / 账单服务", "e.g. Refunds / Billing Service")}
            onChange={(e) => name.set(e.value)}
            class="h-8 px-2.5 text-xs bg-background text-foreground border border-border rounded"
          />
        </View>

        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">
            {tr("目录标识 (Slug，用于磁盘路径)", "Folder Slug (used for disk path)")}
          </Text>
          <Input
            testID="new-folder-slug-input"
            value={slug()}
            placeholder={tr("例如：refund（留空则自动生成）", "e.g. refund (leave blank to auto-generate)")}
            onChange={(e) => slug.set(e.value)}
            class="h-8 px-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
          />
          <Text class="text-[11px] font-mono text-muted-foreground">
            → {parent()}/{previewSlug()}/_folder.yaml
          </Text>
        </View>

        <View class="flex-row justify-end gap-2 pt-1">
          <Button
            onPress={() => newFolderModalOpen.set(false)}
            class="h-8 px-3 rounded bg-secondary border border-border items-center justify-center"
          >
            <Text class="text-xs text-secondary-foreground">{tr("取消", "Cancel")}</Text>
          </Button>
          <Button
            testID="new-folder-submit-btn"
            onPress={async () => {
              const created = await createFolderInProject(parent(), name(), slug());
              if (created) {
                name.set("");
                slug.set("");
                newFolderModalOpen.set(false);
              }
            }}
            class="h-8 px-4 rounded bg-primary items-center justify-center"
          >
            <Text class="text-xs font-semibold text-primary-foreground">{tr("创建目录", "Create Folder")}</Text>
          </Button>
        </View>
      </View>
    </Dialog>
  );
}

const SCRATCHPAD_PROTOCOLS: {
  kind: ProtocolKind;
  badge: string;
  color: string;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
}[] = [
  {
    kind: "http",
    badge: "HTTP",
    color: "#22c55e",
    titleZh: "HTTP / REST / GraphQL",
    titleEn: "HTTP / REST / GraphQL",
    descZh: "支持全量 MDN 方法、自定义 Method、五段耗时瀑布图与契约偏离检测",
    descEn: "Full MDN & custom methods, 5-stage timing waterfall, and contract drift detection",
  },
  {
    kind: "ws",
    badge: "WS",
    color: "#0ea5e9",
    titleZh: "WebSocket 全双工长连接",
    titleEn: "WebSocket Full-Duplex",
    descZh: "自定义握手头、自动心跳保活、预设消息包与实时帧时间线",
    descEn: "Custom handshake headers, auto-heartbeat, message presets, and live frame timeline",
  },
  {
    kind: "aisse",
    badge: "SSE",
    color: "#a855f7",
    titleZh: "AI SSE 流式推理 & Agent",
    titleEn: "AI SSE Streaming & Agent",
    descZh: "实时观测 Thinking 思考链、Markdown 增量流、TTFT/TPS 与 MCP Tool 联调",
    descEn: "Live Thinking chain, streaming Markdown, TTFT/TPS telemetry, and MCP tool loop",
  },
  {
    kind: "mcp",
    badge: "MCP",
    color: "#ec4899",
    titleZh: "MCP Server 工具联调",
    titleEn: "MCP Server Inspector",
    descZh: "支持 Streamable HTTP / SSE / Stdio 传输、Tools 探测与 JSON-RPC 抓包",
    descEn: "Streamable HTTP, SSE, and Stdio transports, tool discovery, and JSON-RPC wire capture",
  },
  {
    kind: "grpc",
    badge: "gRPC",
    color: "#06b6d4",
    titleZh: "gRPC / Protobuf 调用",
    titleEn: "gRPC / Protobuf",
    descZh: "免 protoc 直接解析 .proto 或 Server Reflection，支持 Unary 与双向流",
    descEn: "Zero-protoc .proto parsing or Server Reflection with Unary and streaming support",
  },
];

export function NewScratchpadModal() {
  return (
    <Dialog
      open={scratchpadModalOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) scratchpadModalOpen.set(false);
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="new-scratchpad-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[500px] max-w-[92%] bg-card border border-border rounded-xl shadow-2xl p-4 gap-3"
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="gap-0.5 flex-1 min-w-0">
            <Text class="text-sm font-bold text-foreground">
              {tr("新建多协议速调请求 (Scratchpad)", "New Multi-Protocol Scratchpad")}
            </Text>
            <Text class="text-[11px] text-muted-foreground">
              {tr(
                "选择协议立即开始零负担调试，随时可一键归档为项目 YAML 接口",
                "Pick a protocol to start debugging instantly; archive to project YAML anytime",
              )}
            </Text>
          </View>
          <Button
            testID="scratchpad-modal-close-btn"
            onPress={() => scratchpadModalOpen.set(false)}
            class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border shrink-0"
          >
            <Text class="text-xs text-secondary-foreground">{tr("关闭", "Close")}</Text>
          </Button>
        </View>

        <View class="gap-1.5">
          {SCRATCHPAD_PROTOCOLS.map((item) => (
            <Button
              testID={`scratchpad-pick-${item.kind}`}
              onPress={() => {
                createScratchpadTab(item.kind);
                scratchpadModalOpen.set(false);
              }}
              class="p-2.5 rounded-lg bg-background border border-border hover:border-primary/60 hover:bg-accent/50 flex-row items-center gap-3"
            >
              <View
                style={{
                  backgroundColor: `${item.color}22`,
                  borderColor: `${item.color}66`,
                  borderWidth: 1,
                }}
                class="w-12 py-1 rounded items-center justify-center shrink-0"
              >
                <Text
                  style={{ color: item.color }}
                  class="text-[11px] font-bold font-mono"
                >
                  {item.badge}
                </Text>
              </View>
              <View class="flex-1 min-w-0 gap-0.5">
                <Text class="text-xs font-semibold text-foreground">
                  {tr(item.titleZh, item.titleEn)}
                </Text>
                <Text class="text-[11px] text-muted-foreground line-clamp-1">
                  {tr(item.descZh, item.descEn)}
                </Text>
              </View>
              <Text class="text-xs text-muted-foreground shrink-0">→</Text>
            </Button>
          ))}
        </View>
      </View>
    </Dialog>
  );
}
