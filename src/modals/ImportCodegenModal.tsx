//! Import / Export Modal (cURL, OpenAPI 3.0/3.1 non-destructive sync, Postman v2.1 / Apifox JSON,
//! Claude/Cursor `mcpServers` JSON, and Markdown / OpenAPI 3.1 / Offline Interactive HTML Export)
//! + New Endpoint Creator Dialog.

import { Clipboard, computed, linkedSignal, signal, Text, View } from "nsh";
import { Button, Dialog, Input, Tab, Tabs } from "nsh/base";
import { InteropApi, type ProtocolKind } from "wiredeck-native";
import { AppSelect } from "../editors/AppSelect";
import { SmartCodeEditor } from "../editors/SmartCodeEditor";
import {
  createEndpointInProject,
  importCurlCommand,
  importMcpServersJson,
  importModalOpen,
  importModalTab,
  importOpenApiSpec,
  importPostmanOrApifoxJson,
  newEndpointDefaultFolder,
  newEndpointModalOpen,
  notify,
  project,
} from "../state/store";

export function ImportExportModal() {
  const inputText = signal("");
  const exportFormat = signal<"markdown" | "openapi" | "html">("markdown");

  const isExportTab = computed(
    () => importModalTab() === "export" || importModalTab() === "markdown",
  );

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

  const handleImport = async () => {
    const raw = inputText().trim();
    if (!raw) return;
    const tab = importModalTab();
    if (tab === "curl") {
      if (importCurlCommand(raw)) {
        inputText.set("");
        importModalOpen.set(false);
      }
    } else if (tab === "openapi") {
      await importOpenApiSpec(raw);
      inputText.set("");
      importModalOpen.set(false);
    } else if (tab === "postman") {
      await importPostmanOrApifoxJson(raw);
      inputText.set("");
      importModalOpen.set(false);
    } else if (tab === "mcp") {
      await importMcpServersJson(raw);
      inputText.set("");
      importModalOpen.set(false);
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
      notify(`已导出文档至 ${written}`, "success");
    } catch (err) {
      notify(`导出文件失败: ${String(err)}`, "error");
    }
  };

  return (
    <Dialog
      open={importModalOpen()}
      animation="fade"
      onOpenChange={(e) => {
        if (!e.open) importModalOpen.set(false);
      }}
      backdropClass="bg-black/60"
      class="w-full h-full items-center justify-center p-12"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID="import-export-dialog"
        style={{ pointerEvents: "auto" }}
        class="w-[780px] max-w-[92%] h-[540px] max-h-[82%] bg-card border border-border rounded-xl shadow-2xl flex-col overflow-hidden"
      >
      <View class="px-4 py-2.5 border-b border-border bg-sidebar flex-row items-center justify-between">
        <Text class="text-sm font-bold text-foreground">导入协议资产 & 导出项目文档</Text>
        <Button
          onPress={() => importModalOpen.set(false)}
          class="px-2.5 py-1 rounded bg-secondary hover:bg-accent border border-border"
        >
          <Text class="text-xs text-secondary-foreground">关闭</Text>
        </Button>
      </View>

      <View class="px-4 py-2 border-b border-border bg-muted/30">
        <Tabs orientation="horizontal" class="flex-row gap-1 flex-wrap">
          {(
            [
              ["curl", "粘贴 cURL", "import-tab-curl"],
              ["openapi", "OpenAPI 3.x", "import-tab-openapi"],
              ["postman", "Postman / Apifox", "import-tab-postman"],
              ["mcp", "mcpServers JSON", "import-tab-mcp"],
              ["export", "导出文档 (MD/OAS/HTML)", "import-tab-export"],
            ] as const
          ).map(([id, label, tid]) => (
            <Tab
              testID={tid}
              selected={
                id === "export"
                  ? isExportTab()
                  : importModalTab() === id
              }
              onPress={() => importModalTab.set(id)}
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

      <View class="flex-1 p-4 flex-col gap-3 overflow-hidden">
        <If
          when={isExportTab()}
          else={
            <View class="flex-1 flex-col gap-2.5 overflow-hidden">
              <Text class="text-xs text-muted-foreground">
                {importModalTab() === "curl"
                  ? "粘贴任意 curl 命令（自动识别 HTTP 与 AI SSE 流式接口），直接打开为可运行工作台标签页。"
                  : importModalTab() === "openapi"
                    ? "粘贴 OpenAPI 3.0 / 3.1 JSON 或 YAML，增量合并进 collections/ 与 schemas/，绝对保留已有 Saved Cases。"
                    : importModalTab() === "postman"
                      ? "粘贴 Postman Collection v2.1 JSON、Postman Environment JSON 或 Apifox 导出 JSON，无损导入目录、用例、环境与数据模型。"
                      : "粘贴 Claude Desktop 或 Cursor 的 mcpServers JSON，一键生成 mcp/*.mcp.yaml。"}
              </Text>
              <Input
                testID="import-text-input"
                multiline={true}
                value={inputText()}
                placeholder={
                  importModalTab() === "curl"
                    ? "curl -X POST https://api.example.com/v1/orders -H 'Content-Type: application/json' -d '{\"sku_id\":\"A1\"}'"
                    : "{ ... }"
                }
                onChange={(e) => inputText.set(e.value)}
                class="flex-1 p-2.5 text-xs font-mono bg-background text-foreground border border-border rounded"
              />
              <View class="flex-row justify-end gap-2">
                <Button
                  testID="import-submit-btn"
                  onPress={() => void handleImport()}
                  class="h-8 px-4 rounded bg-primary items-center justify-center"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">解析并导入</Text>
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
                    ["html", "离线单文件 HTML", "export-format-html"],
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
                    写入 {exportFileName()}
                  </Text>
                </Button>
                <Button
                  onPress={async () => {
                    await Clipboard.writeText(exportedContent());
                    notify(`已复制 ${exportFormat().toUpperCase()} 文档至剪贴板`, "success");
                  }}
                  class="h-7 px-3 rounded bg-primary items-center justify-center"
                >
                  <Text class="text-xs font-semibold text-primary-foreground">复制全部内容</Text>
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
      <Text class="text-sm font-bold text-foreground">新建多协议接口 (YAML 落盘)</Text>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">协议类型</Text>
        <AppSelect
          value={kind()}
          options={[
            { value: "http", title: "HTTP / REST / GraphQL", subtitle: ".http.yaml" },
            { value: "ws", title: "WebSocket", subtitle: ".ws.yaml" },
            { value: "aisse", title: "AI SSE 流式推理", subtitle: ".aisse.yaml" },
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
        <Text class="text-xs text-muted-foreground">接口名称</Text>
        <Input
          value={name()}
          placeholder="例如：查询退款详情 / 实时行情流 / 订单助手"
          onChange={(e) => name.set(e.value)}
          class="h-8 px-2.5 text-xs bg-background text-foreground border border-border rounded"
        />
      </View>

      <View class="gap-1">
        <Text class="text-xs text-muted-foreground">所属目录</Text>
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
          <Text class="text-xs text-secondary-foreground">取消</Text>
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
          <Text class="text-xs font-semibold text-primary-foreground">创建接口</Text>
        </Button>
      </View>
      </View>
    </Dialog>
  );
}
