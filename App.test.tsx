import { Buffer } from "buffer";
import { unlink } from "fs/promises";
import { type App, expect, open, test } from "nsh/test";

async function waitForDemoProject(app: App) {
  // The home screen can already list the project while the workspace is loading.
  await app.waitFor("workbench-tab-bar", { timeout: 5000 });
  expect(app.texts()).toContain("Payment Platform API");
}

async function openSidebarImport(app: App) {
  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("sidebar-import-btn"), { timeout: 3000 });
  await app.press("sidebar-import-btn");
  await app.waitFor("import-dialog");
}

async function openSidebarExport(app: App) {
  await app.press("sidebar-create-menu-btn");
  await app.waitFor("sidebar-export-btn");
  await app.press("sidebar-export-btn");
  await app.waitFor("export-dialog");
}

test("loads multi-protocol YAML project and switches all 4 workbench modes", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("endpoint-summary-name"), { timeout: 3000 });
  // HTTP endpoints open on the Query sub-tab by default
  expect(app.shows("http-query-key-0")).toBe(true);
  const allTexts = app.texts().join("\n");
  expect(allTexts).toContain("创建主订单");
  expect(allTexts).toContain("订单状态实时推送");
  expect(allTexts).toContain("订单智能客服对话");
  expect(allTexts).toContain("监听订单状态流");
  expect(allTexts).toContain("Order Tools MCP");

  // Switch to Pure Doc Studio mode
  await app.press("mode-doc");
  await app.waitUntil(() => app.texts().join("\n").includes("客户端调用代码生成 (Codegen)"), {
    timeout: 3000,
  });
  expect(app.texts().join("\n")).toContain("请求参数与 Header 规范");
  expect(app.shows("schema-doc-tree")).toBe(true);
  expect(app.texts().join("\n")).not.toContain('"properties":');

  // Split mode shows both Doc Studio and the Send button
  await app.press("mode-split");
  await app.waitUntil(() => app.texts().join("\n").includes("Send ⌘↩"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("客户端调用代码生成 (Codegen)");

  // Debug mode hides the doc summary banner and codegen
  await app.press("mode-debug");
  await app.wait(50);
  expect(app.texts().join("\n")).not.toContain("客户端调用代码生成 (Codegen)");
  expect(app.shows("endpoint-summary-name")).toBe(false);
  expect(app.texts().join("\n")).toContain("Send ⌘↩");

  // Switch back to Blended mode
  await app.press("mode-blended");
  await app.waitUntil(() => app.shows("endpoint-summary-name"), { timeout: 3000 });
  expect(app.texts()).toContain("创建主订单");
});

test("keeps workbench controls visible at the narrow desktop width", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 960, height: 720 });
  await app.waitUntil(() => app.shows("http-query-add-btn"), { timeout: 5000 });
  for (const mode of ["blended", "split", "debug", "doc"]) {
    expect(app.layout(`mode-${mode}`)!.clipped).toBe(false);
  }
  expect(app.layout("http-query-add-btn")!.clipped).toBe(false);
  await app.press("http-subtab-headers");
  await app.waitUntil(() => app.shows("http-header-add-btn"));
  expect(app.layout("http-header-toggle-inherited-btn")!.clipped).toBe(false);
  expect(app.layout("http-header-bulk-btn")!.clipped).toBe(false);
  expect(app.layout("http-header-add-btn")!.clipped).toBe(false);
  await app.press("http-subtab-query");
});

test("switches multi-service environment and updates resolved URL", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("endpoint-summary-name"), { timeout: 3000 });
  expect(app.texts()).toContain("创建主订单");
  // HTTP endpoints open on the Query sub-tab by default
  expect(app.shows("http-query-key-0")).toBe(true);

  // Explicitly select Staging first (deterministic regardless of prior persisted ui_state)
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-item-staging"), { timeout: 3000 });
  await app.press("env-item-staging");
  await app.press("设为激活环境");
  await app.press("关闭");

  await app.waitUntil(
    () => app.texts().join("\n").includes("https://httpbin.org/anything/v1/orders"),
    { timeout: 5000 },
  );

  // Switch to Local environment and verify multi-service URL updates
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-item-local"), { timeout: 3000 });
  await app.press("env-item-local");
  await app.press("设为激活环境");
  await app.press("关闭");

  await app.waitUntil(
    () => app.texts().join("\n").includes("http://127.0.0.1:8080/anything/v1/orders"),
    { timeout: 5000 },
  );

  // Create a new environment, edit its service URL, switch modal tabs without losing edits,
  // and activate directly (auto-saving the dirty YAML draft)
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-new-btn"), { timeout: 3000 });
  await app.press("env-new-btn");
  await app.waitUntil(() => app.shows("env-new-name-input"), { timeout: 3000 });
  await app.type("env-new-name-input", "Summit Staging");
  await app.press("env-new-create-btn");
  await app.waitUntil(() => app.shows("env-item-summit_staging"), { timeout: 4000 });
  await app.waitUntil(() => app.shows("env-service-val-0"), { timeout: 3000 });

  await app.clear("env-service-val-0");
  await app.type("env-service-val-0", "https://summit-staging.example.test");
  await app.waitUntil(() => app.shows("env-discard-btn"), { timeout: 3000 });

  // Switching to `.env.local` secrets tab and back must preserve unsaved service edits
  await app.press("env-tab-secrets");
  await app.waitUntil(() => app.shows("secrets-reveal-all-btn"), { timeout: 3000 });
  await app.press("env-tab-services");
  await app.waitUntil(() => app.shows("env-service-val-0"), { timeout: 3000 });
  expect(app.shows("env-discard-btn")).toBe(true);

  // Activating without clicking "保存环境 YAML" first saves the draft and updates resolved URL
  await app.press("env-activate-btn");
  await app.waitUntil(() => !app.shows("env-discard-btn"), { timeout: 5000 });
  await app.press("env-close-btn");
  await app.waitUntil(() => !app.shows("env-manager-dialog"), { timeout: 3000 });
  await app.waitUntil(
    () => app.texts().join("\n").includes("https://summit-staging.example.test/anything/v1/orders"),
    { timeout: 5000 },
  );

  // Editing an active env and clicking Close must prompt to save & close instead of silently dropping edits
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-service-val-0"), { timeout: 3000 });
  await app.clear("env-service-val-0");
  await app.type("env-service-val-0", "https://summit-v2.example.test");
  await app.waitUntil(() => app.shows("env-discard-btn"), { timeout: 3000 });
  await app.press("env-close-btn");
  await app.waitUntil(() => app.shows("env-save-and-close-btn"), { timeout: 3000 });
  await app.press("env-save-and-close-btn");
  await app.waitUntil(() => !app.shows("env-manager-dialog"), { timeout: 4000 });
  await app.waitUntil(
    () => app.texts().join("\n").includes("https://summit-v2.example.test/anything/v1/orders"),
    { timeout: 5000 },
  );

  // Restore Staging via the workbench switcher so repeated test runs remain deterministic
  await app.press("env-switcher");
  await app.waitUntil(() => app.shows("switch-env-staging"), { timeout: 3000 });
  await app.press("switch-env-staging");

  await app.waitUntil(
    () => app.texts().join("\n").includes("https://httpbin.org/anything/v1/orders"),
    { timeout: 5000 },
  );
});

test("imports streaming AI SSE cURL command into Scratchpad tab", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);

  await openSidebarImport(app);
  await app.waitUntil(() => app.shows("import-submit-btn"), { timeout: 3000 });
  // Folder picker defaults to root folder (`根目录 (collections/)`) when a project is open
  expect(app.shows("import-folder-select")).toBe(true);
  expect(app.texts().join("\n")).toContain("根目录 (collections/)");
  await app.press("import-folder-select");
  await app.waitUntil(() => app.shows("text:仅打开为临时速调 (不落盘)"), { timeout: 3000 });
  await app.press("text:仅打开为临时速调 (不落盘)");

  await app.type(
    "import-text-input",
    `curl -X POST https://api.openai.com/v1/chat/completions -H "Authorization: Bearer sk-demo" -d '{"model":"gpt-4.1","stream":true,"messages":[{"role":"user","content":"hello"}]}'`,
  );
  await app.press("import-submit-btn");

  await app.waitUntil(() => app.texts().join("\n").includes("AI SSE"), { timeout: 4000 });
  expect(app.texts().join("\n")).toContain("Stream ⌘↩");
});

test("import and export stay separate and only projects can export", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 960, height: 720 });
  await app.waitFor("sidebar-create-menu-btn");
  await openSidebarImport(app);
  expect(app.shows("import-tab-history")).toBe(true);
  expect(app.shows("import-tab-export")).toBe(false);
  expect(app.shows("export-save-file-btn")).toBe(false);
  await app.type("import-text-input", "curl https://example.com/unsent");
  await app.press("关闭");

  await openSidebarExport(app);
  expect(app.shows("import-text-input")).toBe(false);
  expect(app.shows("export-save-file-btn")).toBe(true);
  await app.press("export-close-btn");
  await openSidebarImport(app);
  expect(app.value("import-text-input")).toBe("curl https://example.com/unsent");
  await app.press("关闭");

  await app.press("home-btn");
  await app.press("quick-request-btn");
  await app.press("scratchpad-pick-http");
  await app.press("sidebar-create-menu-btn");
  await app.waitFor("sidebar-import-btn");
  expect(app.shows("sidebar-export-btn")).toBe(false);
  await app.press("sidebar-import-btn");
  await app.waitFor("import-dialog");
  expect(app.shows("import-tab-curl")).toBe(true);
  expect(app.shows("import-tab-openapi")).toBe(false);
});

test("folder export scopes local documents and Apifox without affecting the next project export", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);
  await app.press("id:tree-item-folder:collections/order");
  await app.waitFor("folder-export-btn");
  await app.press("folder-export-btn");
  await app.waitFor("export-preview");
  expect(app.texts()).toContain("exports/collections/order/API.md");
  for (const format of ["markdown", "openapi", "html"]) {
    await app.press("export-format-" + format);
    const doc = app.value("export-preview") || "";
    expect(doc).toContain("创建主订单");
    expect(doc).toContain("订单状态实时推送");
    expect(doc).not.toContain("订单智能客服对话");
    expect(doc).not.toContain("Order Tools MCP");
    expect(doc).not.toContain("https://api.openai.com");
    if (format === "openapi") {
      expect(doc).toContain("#/components/schemas/CreateOrderReq");
      expect(doc).toContain("#/components/schemas/ApiError");
    }
  }
  await app.press("export-format-apifox");
  await app.waitFor("apifox-tree");
  expect(app.texts().join(" ")).toContain("1 个接口 · 2 个模型");
  await app.press("apifox-preview");
  await app.waitFor("apifox-payload");
  const payload = app.value("apifox-payload") || "";
  expect(payload).toContain("创建主订单");
  expect(payload).not.toContain("/v1/chat/completions");
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));
  await openSidebarExport(app);
  await app.press("export-format-markdown");
  await app.waitFor("export-preview");
  expect(app.texts()).toContain("exports/API.md");
  expect(app.value("export-preview")).toContain("订单智能客服对话");
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));

  const aiFolder = "id:tree-item-folder:collections/ai";
  await app.rightClick(aiFolder);
  await app.chooseMenuItem("导入到此目录...");
  await app.waitFor("import-folder-select");
  expect(app.texts()).toContain("collections/ai/");
  await app.press("关闭");
  await app.waitUntil(() => !app.shows("import-dialog"));
  await app.rightClick(aiFolder);
  await app.chooseMenuItem("导出此目录...");
  await app.waitFor("export-preview");
  expect(app.texts()).toContain("exports/collections/ai/API.md");
  expect(app.value("export-preview")).toContain("订单智能客服对话");
  expect(app.value("export-preview")).not.toContain("创建主订单");
  await app.press("export-format-openapi");
  expect(app.value("export-preview")).toContain("https://api.openai.com");
  expect(app.value("export-preview")).not.toContain("https://httpbin.org");
  await app.press("export-close-btn");
});

test("exports OpenAPI 3.1 / interactive HTML docs and opens Project Hub", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);

  await openSidebarExport(app);
  expect(app.shows("import-dialog")).toBe(false);
  expect(app.shows("import-tab-curl")).toBe(false);
  expect(app.shows("import-tab-history")).toBe(false);
  expect(app.shows("export-format-markdown")).toBe(true);
  expect(app.texts()).toContain("exports/API.md");

  await app.waitUntil(() => app.shows("export-format-openapi"), { timeout: 3000 });
  await app.press("export-format-openapi");
  await app.waitUntil(() => app.texts().join("\n").includes("openapi: 3.1.0"), { timeout: 4000 });

  await app.press("export-format-html");
  await app.waitUntil(() => app.texts().join("\n").includes("<!DOCTYPE html>"), { timeout: 4000 });
  await app.press("关闭");

  // Open Project Hub modal and verify Local-First project center renders
  await app.press("project-hub-btn");
  await app.waitUntil(
    () => app.texts().join("\n").includes("本地 YAML 项目中心"),
    { timeout: 3000 },
  );
  expect(app.texts().join("\n")).toContain("最近打开的项目");
  await app.press("关闭");
});

test("centers modal dialogs and anchors toast overlay away from window origin", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);

  // 1. ProjectHubModal must be centered horizontally & vertically (never at 0,0 over traffic lights)
  await app.press("project-hub-btn");
  await app.waitUntil(() => app.shows("project-hub-dialog"), { timeout: 3000 });
  const hubBox = app.layout("project-hub-dialog");
  expect(hubBox).not.toBeNull();
  expect(hubBox!.x).toBeGreaterThan(150);
  expect(hubBox!.y).toBeGreaterThan(60);
  expect(Math.abs(hubBox!.x + hubBox!.width / 2 - 640)).toBeLessThan(12);
  expect(Math.abs(hubBox!.y + hubBox!.height / 2 - 400)).toBeLessThan(12);
  await app.press("关闭");

  // 2. EnvManagerModal must be centered horizontally & vertically
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-manager-dialog"), { timeout: 3000 });
  const envBox = app.layout("env-manager-dialog");
  expect(envBox).not.toBeNull();
  expect(envBox!.x).toBeGreaterThan(100);
  expect(envBox!.y).toBeGreaterThan(50);
  expect(Math.abs(envBox!.x + envBox!.width / 2 - 640)).toBeLessThan(12);
  expect(Math.abs(envBox!.y + envBox!.height / 2 - 400)).toBeLessThan(12);
  await app.press("关闭");

  // 3. CommandPalette must be horizontally centered and positioned below the 44px TitleBar
  await app.press("command-palette-trigger");
  await app.waitUntil(() => app.shows("command-palette-dialog"), { timeout: 3000 });
  const cmdBox = app.layout("command-palette-dialog");
  expect(cmdBox).not.toBeNull();
  expect(cmdBox!.x).toBeGreaterThan(200);
  expect(cmdBox!.y).toBeGreaterThanOrEqual(56);
  expect(Math.abs(cmdBox!.x + cmdBox!.width / 2 - 640)).toBeLessThan(12);
  await app.back();

  // 4. The two popovers follow their respective triggers on different rows.
  await app.press("project-switcher");
  await app.waitUntil(() => app.shows("project-switcher-popover"), { timeout: 3000 });
  const projPopBox = app.layout("project-switcher-popover");
  expect(projPopBox).not.toBeNull();
  expect(projPopBox!.y).toBeGreaterThanOrEqual(36);
  expect(projPopBox!.y).toBeLessThanOrEqual(52);
  expect(Math.abs(projPopBox!.x - app.layout("project-switcher")!.x)).toBeLessThanOrEqual(2);
  await app.keyboard.press("Escape");
  expect(app.shows("project-switcher-popover")).toBe(false);

  await app.press("env-switcher");
  await app.waitUntil(() => app.shows("env-switcher-popover"), { timeout: 3000 });
  const envPopBox = app.layout("env-switcher-popover");
  expect(envPopBox).not.toBeNull();
  const envButton = app.layout("env-switcher")!;
  expect(envPopBox!.y).toBeGreaterThanOrEqual(envButton.y + envButton.height);
  expect(envPopBox!.y).toBeLessThanOrEqual(envButton.y + envButton.height + 10);
  expect(Math.abs(envPopBox!.x + envPopBox!.width - envButton.x - envButton.width)).toBeLessThanOrEqual(2);
  await app.keyboard.press("Escape");
  expect(app.shows("env-switcher-popover")).toBe(false);

  // 5. DiffModal must be centered and keep its close button inside the dialog header (no overflow clip)
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("sync-spec-btn"), { timeout: 3000 });
  await app.press("sync-spec-btn");
  await app.waitUntil(() => app.shows("diff-modal-dialog"), { timeout: 3000 });
  const diffBox = app.layout("diff-modal-dialog");
  const diffCloseBox = app.layout("diff-close-btn");
  expect(diffBox).not.toBeNull();
  expect(diffCloseBox).not.toBeNull();
  expect(Math.abs(diffBox!.x + diffBox!.width / 2 - 640)).toBeLessThan(12);
  expect(diffCloseBox!.x + diffCloseBox!.width).toBeLessThanOrEqual(
    diffBox!.x + diffBox!.width,
  );
  await app.press("diff-close-btn");

  // 6. Scratchpad Protocol Picker modal & Dropdown Select (`AppSelect`) opening below trigger
  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-btn"), { timeout: 3000 });
  await app.press("new-scratchpad-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-dialog"), { timeout: 3000 });
  const scratchBox = app.layout("new-scratchpad-dialog");
  expect(scratchBox).not.toBeNull();
  expect(Math.abs(scratchBox!.x + scratchBox!.width / 2 - 640)).toBeLessThan(12);
  await app.press("scratchpad-pick-http");
  await app.waitUntil(() => app.shows("http-service-select"), { timeout: 3000 });
  const svcTrigger = app.layout("http-service-select");
  expect(svcTrigger).not.toBeNull();
  await app.press("http-service-select");
  await app.waitUntil(() => app.shows("text:ai_gateway"), { timeout: 3000 });
  const optBox = app.layout("text:ai_gateway");
  expect(optBox).not.toBeNull();
  expect(optBox!.y).toBeGreaterThanOrEqual(svcTrigger!.y + svcTrigger!.height);
  await app.press("text:ai_gateway");
  await app.waitUntil(() => !app.shows("text:https://api.openai.com"), { timeout: 3000 });

  // 7. Floating Toast overlay must render in the bottom-right quadrant, never at (0,0)
  await app.press("project-switcher");
  await app.press("reload-project-btn");
  await app.waitUntil(() => app.shows("toast-stack-box"), { timeout: 3000 });
  const toastBox = app.layout("toast-stack-box");
  expect(toastBox).not.toBeNull();
  expect(toastBox!.x).toBeGreaterThan(700);
  expect(toastBox!.y).toBeGreaterThan(500);
});

test("AI SSE exposes HTTP response tabs alongside the stream", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => app.shows("scratchpad-pick-aisse"), { timeout: 3000 });
  await app.press("scratchpad-pick-aisse");
  await app.waitUntil(() => app.shows("aisse-stream-btn"), { timeout: 3000 });
  expect(app.shows("text:耗时分析 & TLS")).toBe(true);
  expect(app.texts().filter((label) => label === "Headers (0)").length).toBe(2);
  await app.press("text:原始 Body");
  await app.waitUntil(() => app.shows("text:HTTP Response Body"), { timeout: 3000 });
});

test("supports scratchpad protocol picker, MDN & custom HTTP methods, custom Query/Header, secret reveal, and progressive close", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);

  // 1. Scratchpad protocol picker offers all 5 protocols and creates chosen protocol tab (WS, then HTTP)
  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-btn"), { timeout: 3000 });
  await app.press("new-scratchpad-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-dialog"), { timeout: 3000 });
  expect(app.shows("scratchpad-pick-http")).toBe(true);
  expect(app.shows("scratchpad-pick-ws")).toBe(true);
  expect(app.shows("scratchpad-pick-aisse")).toBe(true);
  expect(app.shows("scratchpad-pick-mcp")).toBe(true);
  expect(app.shows("scratchpad-pick-grpc")).toBe(true);
  await app.press("scratchpad-pick-ws");
  await app.waitUntil(() => app.shows("ws-connect-btn"), { timeout: 3000 });

  expect(app.shows("tabbar-scratchpad-btn")).toBe(false);
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => app.shows("scratchpad-pick-http"), { timeout: 3000 });
  await app.press("scratchpad-pick-http");
  await app.waitUntil(() => app.shows("http-method-select"), { timeout: 3000 });

  // 2. HTTP method dropdown includes all 10 MDN methods (CONNECT, TRACE, QUERY, ...) plus Custom Method input
  await app.press("http-method-select");
  await app.waitUntil(() => app.shows("text:CONNECT"), { timeout: 3000 });
  expect(app.shows("text:TRACE")).toBe(true);
  expect(app.shows("text:OPTIONS")).toBe(true);
  expect(app.shows("text:QUERY")).toBe(true);
  await app.press("text:✎ 自定义 Method...");
  await app.waitUntil(() => app.shows("http-custom-method-input"), { timeout: 3000 });
  await app.type("http-custom-method-input", "purge");
  await app.waitUntil(() => app.texts().join("\n").includes("PURGE"), { timeout: 3000 });

  // 3. HTTP defaults to Query tab; test Path param extraction/editing + custom Query & Header rows
  await app.waitUntil(() => app.shows("http-query-empty-add-btn"), { timeout: 3000 });
  await app.clear("http-path-input");
  await app.type("http-path-input", "https://httpbin.org/api/v2/aiTables/{id}");
  await app.waitUntil(() => app.shows("http-inline-path-val-0"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("Path (1)");
  expect(app.texts().join("\n")).toContain("https://httpbin.org/api/v2/aiTables/{id}");
  await app.type("http-inline-path-val-0", "tbl_1001");
  await app.waitUntil(
    () => app.texts().join("\n").includes("https://httpbin.org/api/v2/aiTables/tbl_1001"),
    { timeout: 3000 },
  );
  await app.press("http-subtab-path");
  await app.waitUntil(() => app.shows("http-path-val-0"), { timeout: 3000 });
  await app.clear("http-path-val-0");
  await app.type("http-path-val-0", "tbl_2002");
  await app.waitUntil(
    () => app.texts().join("\n").includes("https://httpbin.org/api/v2/aiTables/tbl_2002"),
    { timeout: 3000 },
  );

  await app.press("http-subtab-query");
  await app.waitUntil(() => app.shows("http-query-empty-add-btn"), { timeout: 3000 });
  await app.press("http-query-empty-add-btn");
  await app.waitUntil(() => app.shows("http-query-key-0"), { timeout: 3000 });
  await app.type("http-query-key-0", "custom_k");
  await app.type("http-query-val-0", "val123");
  await app.waitUntil(
    () => app.texts().join("\n").includes("custom%5Fk=val123") || app.texts().join("\n").includes("custom_k=val123"),
    { timeout: 3000 },
  );

  await app.press("http-subtab-headers");
  await app.waitUntil(() => app.shows("http-header-add-btn"), { timeout: 3000 });
  await app.press("http-header-add-btn");
  await app.waitUntil(() => app.shows("http-header-key-0"), { timeout: 3000 });
  await app.type("http-header-key-0", "X-Custom-Header");
  await app.type("http-header-val-0", "wiredeck-ok");
  await app.waitUntil(() => app.texts().join("\n").includes("Headers (1)"), { timeout: 3000 });

  // 4. `.env.local` secrets reveal toggle switches between masked and unmasked raw values
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-tab-secrets"), { timeout: 3000 });
  await app.press("env-tab-secrets");
  await app.waitUntil(() => app.shows("secrets-reveal-all-btn"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("显示全部原值");
  await app.press("secret-reveal-btn-0");
  await app.waitUntil(() => app.texts().join("\n").includes("隐藏"), { timeout: 3000 });
  await app.press("secrets-reveal-all-btn");
  await app.waitUntil(() => app.texts().join("\n").includes("隐藏全部原值"), { timeout: 3000 });
  await app.press("关闭");

  // 5. Progressive close flow: close all open tabs -> confirm close project -> confirm quit app
  let safety = 10;
  while (safety-- > 0 && !app.shows("empty-close-project-btn")) {
    await app.press("close-active-tab-btn");
    await app.wait(40);
    if (app.shows("discard-request-btn")) {
      await app.press("discard-request-btn");
      await app.wait(40);
    }
  }
  await app.waitUntil(() => app.shows("empty-close-project-btn"), { timeout: 3000 });

  // Stage 2: closing with 0 tabs prompts project close confirmation
  await app.press("empty-close-project-btn");
  await app.waitUntil(() => app.shows("close-confirm-project-btn"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("确认关闭项目？");
  await app.press("close-confirm-project-btn");
  await app.waitUntil(() => app.shows("home-page"), { timeout: 3000 });
  expect(app.accessibility("home-btn")?.label).toBe("首页");
  expect(app.shows("project-tab-0")).toBe(false);
  expect(app.shows("toggle-drawer-btn")).toBe(false);
  expect(app.shows("new-scratchpad-btn")).toBe(false);

  // Stage 3: closing with no project open prompts app quit confirmation
  await app.keyboard.press("mod+w");
  await app.waitUntil(() => app.shows("close-confirm-quit-btn"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("确认退出 Wiredeck？");
  await app.press("close-confirm-cancel-btn");
  await app.waitUntil(() => !app.shows("close-confirm-dialog"), { timeout: 3000 });
});

test("the title bar keeps project tabs and right-aligned search visible across workspaces", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1360, height: 860 });
  await waitForDemoProject(app);
  expect(app.shows("home-btn")).toBe(true);
  expect(app.shows("settings-btn")).toBe(false);
  expect(app.shows("theme-toggle-btn")).toBe(false);
  for (const width of [1360, 960]) {
    await app.setViewport(width, 740);
    const search = app.layout("command-palette-trigger")!;
    expect(width - search.x - search.width).toBe(12);
    const homeButton = app.layout("home-btn")!;
    const tab = app.layout("project-tab-0")!;
    const add = app.layout("project-hub-btn")!;
    const projects = app.layout("project-switcher")!;
    const tabs = app.layout("workbench-tabs")!;
    const activeTab = app.layout("active-workbench-tab")!;
    const switcher = app.layout("workbench-environment")!;
    const key = app.layout("env-manager-btn")!;
    const environments = app.layout("env-switcher")!;
    const chevron = app.layout("env-chevron")!;
    expect(homeButton.x + homeButton.width).toBeLessThan(tab.x);
    expect(tab.x + tab.width).toBeLessThan(projects.x);
    expect(projects.x + projects.width).toBeLessThan(add.x);
    expect(add.x + add.width).toBeLessThan(search.x);
    expect(tab.y + tab.height / 2).toBe(search.y + search.height / 2);
    expect(tabs.y + tabs.height / 2).toBe(switcher.y + switcher.height / 2);
    expect(activeTab.y).toBe(switcher.y);
    expect(activeTab.height).toBe(switcher.height);
    expect(tabs.x + tabs.width).toBeLessThan(switcher.x);
    expect(switcher.x + switcher.width).toBe(search.x + search.width);
    expect(chevron.x + chevron.width).toBeLessThan(key.x);
    expect(key.x + key.width).toBeLessThan(environments.x + environments.width);
    expect(key.y).toBeGreaterThan(environments.y);
    expect(key.y + key.height / 2).toBe(environments.y + environments.height / 2);
  }

  await app.press("mode-doc");
  await app.press("home-btn");
  expect(app.shows("home-btn")).toBe(true);
  expect(app.layout("home-page")!.y).toBe(44);
  expect(app.layout("home-page")!.height).toBe(696);
  expect(app.shows("project-hub-btn")).toBe(true);
  expect(app.shows("project-tab-0")).toBe(true);
  expect(app.shows("env-manager-btn")).toBe(false);
  expect(app.shows("env-switcher")).toBe(false);
  expect(app.shows("new-scratchpad-btn")).toBe(false);
  expect(app.shows("toggle-drawer-btn")).toBe(false);
  await app.press("command-palette-trigger");
  expect(app.texts().join("\n")).toContain("Payment Platform API");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("客户端调用代码生成 (Codegen)"));

  await app.press("project-switcher");
  await app.press("switch-home");
  await app.press("quick-request-btn");
  await app.press("scratchpad-pick-ws");
  expect(app.shows("ws-connect-btn")).toBe(true);
  expect(app.shows("env-switcher")).toBe(false);
  await app.press("home-btn");
  expect(app.shows("home-page")).toBe(true);
  await app.press("project-switcher");
  await app.press("switch-scratchpads");
  expect(app.shows("ws-connect-btn")).toBe(true);
  await app.press("close-active-tab-btn");
  await app.press("discard-request-btn");
  expect(app.shows("home-page")).toBe(true);
});

for (const platform of ["windows", "linux"] as const) {
  test(`${platform} keeps settings to the left of search without a theme button`, async () => {
    const app = await open("./App.tsx", { platform, width: 960, height: 740 });
    await app.waitUntil(() => app.shows("project-tab-0"), { timeout: 5000 });
    expect(app.shows("theme-toggle-btn")).toBe(false);
    const settings = app.layout("settings-btn")!;
    const search = app.layout("command-palette-trigger")!;
    expect(settings.x + settings.width).toBeLessThan(search.x);
    expect(search.x + search.width).toBeLessThan(960);
    expect(app.layout("env-switcher")!.y).toBeGreaterThan(search.y + search.height);
    await app.press("settings-btn");
    await app.waitUntil(() => app.shows("settings-dialog"), { timeout: 3000 });
  });
}

test("switches projects without resetting drafts and closes only the selected project", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);
  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-btn"), { timeout: 3000 });
  await app.press("new-scratchpad-btn");
  await app.press("scratchpad-pick-http");
  await app.type("http-path-input", "/first-workspace-draft");
  await app.press("nav-history");
  await app.press("project-switcher");
  const root = app.texts().find((line) => line.endsWith("demo-project"));
  expect(Boolean(root)).toBe(true);

  // Use an existing subdirectory as a separate, empty workspace via the native folder picker.
  // No project files need to be created and no saved demo endpoint is edited.
  await app.press("open-another-project");
  await app.waitUntil(() => app.shows("open-project-browse-btn"), { timeout: 3000 });
  await app.fake("wiredeck-native/folder-picker", "setNextFolder", [`${root}/collections/order`]);
  await app.press("open-project-browse-btn");
  await app.waitUntil(() => !app.shows("project-hub-dialog"), { timeout: 3000 });
  await app.waitUntil(() => app.texts().includes("order"), { timeout: 3000 });
  expect(app.texts().join("\n")).not.toContain("first-workspace-draft");
  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-btn"), { timeout: 3000 });
  await app.press("new-scratchpad-btn");
  await app.press("scratchpad-pick-ws");
  const first = app.layout("project-tab-0")!;
  const second = app.layout("project-tab-1")!;
  expect(first.x + first.width).toBeLessThan(second.x);
  expect(first.y).toBe(second.y);
  await app.press("project-tab-0");
  expect(app.texts().join("\n")).toContain("first-workspace-draft");
  expect(app.layout("project-tab-0")!.width).toBe(first.width);
  expect(app.layout("project-tab-1")!.x).toBe(second.x);
  await app.hover("project-tab-1");
  await app.press("close-project-tab-1");
  expect(app.texts().join("\n")).toContain("关闭「order」");
  await app.press("close-confirm-cancel-btn");
  expect(app.texts().join("\n")).toContain("first-workspace-draft");
  await app.press("project-tab-1");
  expect(app.shows("ws-connect-btn")).toBe(true);
  await app.press("close-active-project");
  expect(app.texts().join("\n")).toContain("关闭「order」");
  await app.press("close-confirm-cancel-btn");
  await app.press("project-switcher");
  expect(app.texts().join("\n")).toContain("已打开 (2)");
  await app.press("switch-project-0");
  expect(app.texts().join("\n")).toContain("first-workspace-draft");
  expect(app.shows("ws-connect-btn")).toBe(false);
  expect(app.texts()).toContain("Staging 测试环境");
  expect(app.texts()).toContain("本地执行历史");
  expect(app.texts().join("\n")).not.toContain("(SQLite)");

  await app.press("project-hub-btn");
  await app.type("open-project-path-input", `${root}/collections/order/.`);
  await app.press("open-project-submit-btn");
  await app.waitUntil(() => app.shows("ws-connect-btn"), { timeout: 3000 });
  await app.press("project-switcher");
  expect(app.shows("switch-project-2")).toBe(false);
  await app.press("close-project-0");
  expect(app.texts().join("\n")).toContain("关闭「Payment Platform API」");
  await app.press("close-confirm-cancel-btn");
  expect(app.shows("ws-connect-btn")).toBe(true);

  await app.press("project-switcher");
  await app.press("close-project-1");
  await app.press("close-confirm-project-btn");
  expect(app.texts().join("\n")).toContain("first-workspace-draft");
  await app.press("project-switcher");
  expect(app.shows("switch-project-1")).toBe(false);
  expect(app.shows("recent-project-0")).toBe(true);
  await app.press("recent-project-0");
  await app.waitUntil(() => app.texts().includes("order"), { timeout: 3000 });
  expect(app.shows("ws-connect-btn")).toBe(false);
  await app.press("project-switcher");
  await app.press("close-project-0");
  await app.press("close-confirm-project-btn");
  expect(app.texts()).toContain("order");
  await app.press("project-switcher");
  await app.press("close-project-0");
  await app.press("close-confirm-project-btn");
  expect(app.shows("home-page")).toBe(true);
});

test("isolates cached project trees, filters and revealed secrets across switches and eviction", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1360, height: 860 });
  await app.waitFor("project-tab-0");
  await app.press("project-switcher");
  const root = app.texts().find((line) => line.endsWith("demo-project"));
  if (!root) throw new Error("Expected the demo workspace");
  await app.keyboard.press("Escape");
  const openFolder = async (path: string) => {
    await app.press("project-hub-btn");
    await app.type("open-project-path-input", `${root}/${path}`);
    await app.press("open-project-submit-btn");
    await app.waitUntil(() => !app.shows("project-hub-dialog"));
  };

  const order = "id:tree-item-ep:collections/order/create_order.http.yaml";
  await app.type("sidebar-filter-input", "创建主订单");
  expect(app.count(order)).toBe(1);
  await app.press("env-manager-btn");
  await app.press("env-tab-secrets");
  await app.press("secrets-reveal-all-btn");
  expect(app.texts()).toContain("隐藏全部原值");
  await app.press("env-close-btn");

  // Open existing subdirectories as empty projects without editing any files.
  await openFolder("collections/order");
  expect(app.shows(order)).toBe(false);
  expect(app.value("sidebar-filter-input")).toBe("");
  await app.type("sidebar-filter-input", "other-project");
  await app.press("env-manager-btn");
  await app.press("env-tab-secrets");
  expect(app.shows("secret-value-input-0")).toBe(false);
  await app.press("env-close-btn");

  await app.press("project-tab-0");
  expect(app.value("sidebar-filter-input")).toBe("创建主订单");
  expect(app.count(order)).toBe(1);
  await app.press("env-manager-btn");
  await app.press("env-tab-secrets");
  expect(app.shows("secret-value-input-0")).toBe(true);
  expect(app.texts()).toContain("显示全部原值");
  await app.press("env-close-btn");
  await app.press("project-tab-1");
  expect(app.value("sidebar-filter-input")).toBe("other-project");

  await openFolder("schemas");
  await openFolder("environments");
  await app.press("project-tab-0");
  expect(app.value("sidebar-filter-input")).toBe("创建主订单");
  expect(app.count(order)).toBe(1);
  await app.press("sidebar-filter-clear-btn");
  await app.press("id:tree-item-ep:collections/order/order_events.ws.yaml");
  expect(app.shows("ws-connect-btn")).toBe(true);
});

test("renders the Home dashboard with quick protocols, scratchpads, and project lifecycle", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);
  await app.press("project-switcher");
  await app.press("switch-home");
  await app.waitUntil(() => app.shows("home-container"), { timeout: 3000 });

  for (const width of [960, 1280]) {
    await app.setViewport(width, 800);
    const container = app.layout("home-container")!;
    const active = app.layout("home-active")!;
    const recent = app.layout("home-recent")!;
    expect(container.width).toBeGreaterThan(880);
    expect(Math.abs(container.x + container.width / 2 - width / 2)).toBeLessThan(12);
    expect(active.y).toBe(recent.y);
    expect(active.x + active.width).toBeLessThan(recent.x);
    expect(app.layout("home-activity")!.x).toBe(active.x);
    expect(app.layout("home-imports")!.x).toBe(recent.x);
    expect(app.layout("home-quick-http")!.y).toBe(app.layout("home-quick-grpc")!.y);
  }

  // Direct actions and protocol cards
  expect(app.shows("home-open-project-btn")).toBe(true);
  expect(app.shows("home-create-project-btn")).toBe(true);
  expect(app.shows("home-quick-input")).toBe(true);
  expect(app.shows("home-quick-send")).toBe(true);
  for (const format of ["openapi", "postman", "curl", "mcp"]) {
    expect(app.shows(`home-import-${format}`)).toBe(true);
  }
  expect(app.shows("home-quick-http")).toBe(true);
  expect(app.shows("home-quick-ws")).toBe(true);
  expect(app.shows("home-quick-aisse")).toBe(true);
  expect(app.shows("home-quick-mcp")).toBe(true);
  expect(app.shows("home-quick-grpc")).toBe(true);

  // Active open project card renders visually without verbose redundant status text
  expect(app.shows("home-open-item-0")).toBe(true);
  const homeTexts = app.texts().join("\n");
  expect(homeTexts).toContain("Payment Platform API");
  expect(homeTexts).toContain("接口");
  expect(homeTexts).toContain("模型");
  expect(homeTexts).toContain("标签页");
  expect(homeTexts).not.toContain("已打开");
  expect(homeTexts).not.toContain("打开 Tab");

  // "新建" opens ProjectHubModal directly on Create tab with folder picker & subfolder slug helper
  await app.press("home-create-project-btn");
  await app.waitUntil(() => app.shows("new-project-browse-btn"), { timeout: 3000 });
  // Cancelling folder dialog keeps modal open without changing fields
  await app.fake("wiredeck-native/folder-picker", "setNextFolder", [null]);
  await app.press("new-project-browse-btn");
  expect(app.shows("project-hub-dialog")).toBe(true);
  // Picking a folder when project name is blank fills both path and project name
  await app.fake("wiredeck-native/folder-picker", "setNextFolder", [
    "/Users/demo/Projects/billing-service",
  ]);
  await app.press("new-project-browse-btn");
  await app.waitUntil(
    () => app.texts().join("\n").includes("/Users/demo/Projects/billing-service/project.yaml"),
    { timeout: 3000 },
  );
  expect(app.texts().join("\n")).toContain("billing-service");
  // Picking a parent folder after naming offers 1-click "+ 追加子目录 /order-gateway"
  await app.clear("new-project-name-input");
  await app.type("new-project-name-input", "Order Gateway");
  await app.fake("wiredeck-native/folder-picker", "setNextFolder", ["/Users/demo/Projects"]);
  await app.press("new-project-browse-btn");
  await app.waitUntil(() => app.shows("new-project-append-slug-btn"), { timeout: 3000 });
  await app.press("new-project-append-slug-btn");
  await app.waitUntil(
    () => app.texts().join("\n").includes("/Users/demo/Projects/order-gateway/project.yaml"),
    { timeout: 3000 },
  );
  await app.press("关闭");
  await app.waitUntil(() => !app.shows("project-hub-dialog"), { timeout: 3000 });

  // The WebSocket card creates a scratchpad and surfaces it on Home
  await app.press("home-quick-ws");
  await app.waitUntil(() => app.shows("ws-connect-btn"), { timeout: 3000 });
  await app.press("project-switcher");
  await app.press("switch-home");
  await app.waitUntil(() => app.shows("home-scratchpads-row"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("echo.websocket.events");
  await app.press("home-scratchpads-row");
  await app.waitUntil(() => app.shows("ws-connect-btn"), { timeout: 3000 });
  await app.press("project-switcher");
  await app.press("switch-home");
  await app.waitUntil(() => app.shows("home-open-item-0"), { timeout: 3000 });

  // Closing open project from Home moves it down into dormant recent projects and allows re-opening
  await app.press("home-close-item-0");
  await app.waitUntil(() => app.shows("close-confirm-project-btn"), { timeout: 3000 });
  await app.press("close-confirm-project-btn");
  await app.waitUntil(() => !app.shows("home-open-item-0"), { timeout: 3000 });
  expect(app.shows("home-page")).toBe(true);
  await app.waitUntil(() => app.shows("home-recent-item-0"), { timeout: 3000 });
  await app.press("home-recent-item-0");
  await app.waitUntil(() => app.shows("id:tree-item-ep:collections/order/create_order.http.yaml"), {
    timeout: 4000,
  });
});

test("Home sends URLs and pasted cURL and replays history and scratchpad tabs", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 860 });
  await waitForDemoProject(app);
  const base = await app.fake("wiredeck-native/test-support", "startEchoHttpServer", []) as string;
  const goHome = async () => {
    await app.press("project-switcher");
    await app.press("switch-home");
    await app.waitUntil(() => app.shows("home-quick-input"));
  };
  await goHome();
  await app.type("home-quick-input", "not a URL");
  await app.press("home-quick-send");
  expect(app.shows("home-page")).toBe(true);
  expect(app.shows("toast-stack-box")).toBe(true);
  await app.clear("home-quick-input");
  await app.type("home-quick-input", `${base}/first?flag=hidden-value`);
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().join(" ").includes("echoUrl") && app.texts().includes("200 OK"));
  expect(app.texts().join(" ")).toContain("/first?flag=hidden-value");
  await goHome();
  expect(app.shows("home-history-0")).toBe(true);
  expect(app.texts().join(" ")).not.toContain("hidden-value");
  await app.paste("home-quick-input", {
    text: [`curl -X POST '${base}/second'`, "-H 'X-Test: hello'", "-d 'wiredeck-home-body'"].join(" \\\n"),
  });
  expect(app.shows("home-page")).toBe(true);
  await app.press("home-quick-send");
  await app.waitUntil(() => app.texts().join(" ").includes("wiredeck-home-body") && app.texts().includes("200 OK"));
  expect(app.texts().join(" ")).toContain("Headers (1)");
  await goHome();
  await app.press("home-history-1");
  await app.waitUntil(() => app.texts().join(" ").includes("echoUrl"));
  expect(app.value("http-path-input")).toContain("/first?flag=hidden-value");
  await goHome();
  await app.press("home-history-0-send");
  await app.waitUntil(() => app.texts().includes("200 OK") && app.texts().join(" ").includes("wiredeck-home-body"));
  await goHome();
  await app.press("home-activity-scratchpads");
  await app.press("home-scratchpad-1-send");
  await app.waitUntil(() => app.value("http-path-input")?.includes("/first") === true && app.texts().includes("200 OK"));
  await goHome();
  expect(app.texts().filter((s) => s.endsWith("/first")).length).toBeGreaterThan(1);
});

test("Home restores project history separately when the environment changed", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 860 });
  await waitForDemoProject(app);
  const base = await app.fake("wiredeck-native/test-support", "startEchoHttpServer", []) as string;
  await app.press("env-switcher");
  await app.press("switch-env-staging");
  await app.waitUntil(() => app.texts().includes("Staging 测试环境"));
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.clear("http-path-input");
  await app.type("http-path-input", `${base}/recorded`);
  await app.press("send-http-btn");
  await app.waitUntil(() => app.texts().includes("200 OK"));
  await app.clear("http-path-input");
  await app.type("http-path-input", `${base}/unsaved`);
  await app.press("env-switcher");
  await app.press("switch-env-local");
  await app.waitUntil(() => !app.texts().includes("Staging 测试环境"));
  await app.press("project-switcher");
  await app.press("switch-home");
  await app.press("home-history-0-send");
  await app.waitUntil(() => app.texts().join(" ").includes("当前环境与记录不同"));
  expect(app.value("http-path-input")).toBe(`${base}/recorded`);
  expect(app.texts().join(" ")).toContain("echoUrl");
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  expect(app.value("http-path-input")).toBe(`${base}/unsaved`);
  await app.press("reset-draft-btn");
  await app.press("env-switcher");
  await app.press("switch-env-staging");
  await app.waitUntil(() => app.texts().includes("Staging 测试环境"));
});

test("Home opens project folders by drop and routes import cards to the selected format", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 900 });
  await waitForDemoProject(app);
  await app.press("project-switcher");
  const root = app.texts().find((line) => line.endsWith("demo-project"))!;
  await app.press("switch-home");
  await app.dropFiles("home-drop-zone", [`file://${root}/project.yaml`]);
  await app.waitUntil(() => app.texts().includes("请拖入本地项目目录"));
  await app.dropFiles("home-drop-zone", [`file://${root}/collections/order/`]);
  await app.waitUntil(() => app.shows("empty-close-project-btn"));
  await app.press("project-switcher");
  await app.press("switch-home");
  await app.press("home-close-item-1");
  await app.press("close-confirm-project-btn");
  await app.waitUntil(() => app.shows("home-recent-item-0"));
  expect(app.texts()).toContain("local");
  expect(app.texts()).toContain("刚刚");
  for (const [format, hint] of [
    ["openapi", "Swagger 2.0"],
    ["postman", "Postman Collection v2.1"],
    ["mcp", "Claude Desktop"],
    ["curl", "HTTP 与 AI SSE"],
  ]) {
    await app.press(`home-import-${format}`);
    await app.waitUntil(() => app.shows("import-folder-select"));
    expect(app.texts().join(" ")).toContain(hint);
    await app.press("关闭");
    await app.press("project-switcher");
    await app.press("switch-home");
  }
  await app.press("home-close-item-0");
  await app.press("close-confirm-project-btn");
  await app.press("home-import-openapi");
  await app.waitUntil(() => app.shows("project-hub-dialog"));
  await app.type("open-project-path-input", root);
  await app.press("open-project-submit-btn");
  await app.waitUntil(() => app.shows("import-folder-select"));
  expect(app.texts().join(" ")).toContain("Swagger 2.0");
});

test("HTTP body editors keep independent drafts and support multipart and binary files", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);
  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-btn"), { timeout: 3000 });
  await app.press("new-scratchpad-btn");
  await app.press("scratchpad-pick-http");
  app.onPick(() => [{
    name: "demo.bin", type: "application/octet-stream", data: new Uint8Array([0, 255, 1, 65]),
  }]);

  // New HTTP tabs open on Query by default; switch to Body to test body editors
  await app.waitUntil(() => app.shows("http-query-empty-add-btn"), { timeout: 3000 });
  await app.press("http-subtab-body");
  await app.waitUntil(() => app.shows("body-type-none"), { timeout: 3000 });

  await app.press("body-type-none");
  expect(app.shows("body-none")).toBe(true);
  await app.press("body-type-form-data");
  expect(app.shows("text:暂无表单参数")).toBe(true);
  expect(app.shows("body-field-value-0")).toBe(false);
  await app.press("body-field-empty-add-btn");
  await app.type("body-field-key-0", "upload");
  expect(app.shows("body-field-inline-add-btn")).toBe(true);
  expect(app.shows("body-field-key-1")).toBe(false);
  await app.type("body-field-description-0", "附件");
  await app.press("body-field-required-0");
  await app.press("body-field-type-0");
  await app.press("text:文件");
  await app.press("body-field-file-0");
  await app.waitUntil(() => app.texts().includes("demo.bin"));
  expect(app.texts()).toContain("4 B");
  await app.press("body-field-bulk-btn");
  expect(app.value("body-field-bulk-input")).toBe("");
  await app.type("body-field-bulk-input", "# upload: example");
  await app.press("body-field-bulk-btn");
  expect(app.texts()).toContain("demo.bin");
  expect(app.texts()).toContain("*必填");
  expect(app.value("body-field-value-1")).toBe("example");
  await app.press("body-field-bulk-btn");
  expect(app.value("body-field-bulk-input")).toBe("# upload: example");
  await app.press("body-field-bulk-cancel");
  await app.press("body-field-remove-1");

  await app.press("body-type-x-www-form-urlencoded");
  expect(app.shows("body-field-empty-add-btn")).toBe(true);
  await app.press("body-field-add-btn");
  await app.type("body-field-key-0", "query");
  await app.submit("body-field-key-0");
  await app.keyboard.press("a");
  expect(app.shows("text:a")).toBe(true);
  await app.type("body-field-value-0", " & b");
  await app.type("body-field-description-0", "搜索词");
  await app.submit("body-field-value-0");
  await app.keyboard.press("p");
  await app.type("body-field-key-1", "age");
  expect(app.shows("text:page")).toBe(true);
  expect(app.shows("body-field-key-2")).toBe(false);
  await app.press("body-field-remove-1");
  expect(app.shows("body-field-key-1")).toBe(false);
  expect(app.shows("body-field-type-0")).toBe(false);
  await app.press("body-type-xml");
  await app.type("body-editor-xml", "<order/>");
  await app.press("body-type-text");
  expect(app.texts()).not.toContain("<order/>");
  await app.press("body-type-xml");
  expect(app.texts()).toContain("<order/>");

  await app.press("body-type-binary");
  await app.press("body-binary-file");
  await app.waitUntil(() => app.texts().includes("demo.bin"));
  await app.press("body-binary-remove");
  expect(app.texts()).not.toContain("demo.bin");
  await app.press("body-type-graphql");
  await app.type("graphql-query-editor", "query Q { id }");
  await app.press("graphql-variables");
  expect(app.shows("graphql-variables-editor")).toBe(true);
  await app.press("graphql-query");
  expect(app.texts()).toContain("query Q { id }");
  await app.press("body-type-msgpack");
  expect(app.shows("body-editor-msgpack")).toBe(true);
  await app.press("body-type-json");
  expect(app.shows("body-editor-json")).toBe(true);
  await app.press("body-type-form-data");
  expect(app.texts()).toContain("demo.bin");
  expect(app.shows("text:附件")).toBe(true);
  await app.press("body-field-remove-0");
  expect(app.texts()).not.toContain("demo.bin");
  expect(app.shows("body-field-empty-add-btn")).toBe(true);
  expect(app.shows("body-field-key-1")).toBe(false);
  await app.press("body-type-x-www-form-urlencoded");
  expect(app.shows("text:搜索词")).toBe(true);
  expect(app.shows("text:a & b")).toBe(true);
});

test("HTTP body form bulk editing preserves repeated fields and fits the split pane", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1180, height: 800 });
  await app.waitFor("mode-split");
  await app.press("mode-split");
  await app.waitFor("workbench-mode-split");
  await app.press("http-subtab-body");
  await app.press("body-type-x-www-form-urlencoded");
  await app.press("body-field-bulk-btn");
  await app.type("body-field-bulk-input", "tag=one\n# tag: two");
  await app.press("body-field-bulk-btn");
  await app.type("body-field-description-0", "第一项");
  await app.type("body-field-description-1", "第二项");
  await app.press("body-field-bulk-btn");
  expect(app.value("body-field-bulk-input")).toBe("tag: one\n# tag: two");
  await app.clear("body-field-bulk-input");
  await app.type("body-field-bulk-input", "tag: 1\n# tag: 2");
  await app.press("body-field-bulk-btn");
  expect(app.value("body-field-description-0")).toBe("第一项");
  expect(app.value("body-field-description-1")).toBe("第二项");
  expect(app.value("body-field-value-1")).toBe("2");
  for (const id of ["body-field-key-0", "body-field-value-0", "body-field-description-0", "body-field-remove-0"]) {
    expect(app.layout(id)!.clipped).toBe(false);
  }
  await app.press("body-type-more");
  await app.press("text:MsgPack");
  expect(app.shows("body-editor-msgpack")).toBe(true);
  expect(app.layout("body-type-msgpack")!.clipped).toBe(false);
  await app.press("body-type-x-www-form-urlencoded");
  expect(app.value("body-field-description-1")).toBe("第二项");
});

test("shared models open once per tab, preserve edits and guard unsaved changes", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);
  await app.press("nav-schemas");
  await app.waitUntil(() => app.shows("schema-filter-input"), { timeout: 3000 });

  // Search filter narrows the virtualized model list and clears cleanly
  await app.type("schema-filter-input", "ApiError");
  await app.waitUntil(
    () => !app.shows("schema-item-schemas/CreateOrderReq.schema.yaml"),
    { timeout: 3000 },
  );
  expect(app.shows("schema-item-schemas/ApiError.schema.yaml")).toBe(true);
  await app.press("schema-filter-clear-btn");
  await app.waitUntil(
    () => app.shows("schema-item-schemas/CreateOrderReq.schema.yaml"),
    { timeout: 3000 },
  );

  // Model detail defaults to visual structured editor without raw JSON editor and lists referencing endpoints
  await app.press("schema-item-schemas/ApiError.schema.yaml");
  expect(app.shows("schema-visual-editor")).toBe(true);
  expect(app.shows("schema-json-editor")).toBe(false);
  expect(app.shows("schema-usages-panel")).toBe(true);
  expect(app.shows("schema-usage-ep-collections/order/create_order.http.yaml")).toBe(true);
  expect(app.texts().join("\n")).toContain("接口引用");
  expect(app.texts().join("\n")).toContain("响应 409");

  // Clicking a referencing endpoint jumps directly to that endpoint tab
  await app.press("schema-usage-ep-collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("send-http-btn"), { timeout: 3000 });
  await app.press("schema-item-schemas/ApiError.schema.yaml");
  await app.waitUntil(() => app.shows("schema-visual-editor"), { timeout: 3000 });

  expect(app.shows("text:◫ 双页对比")).toBe(false);
  await app.keyboard.press("mod+\\");
  expect(app.shows("schema-visual-editor")).toBe(true);
  expect(app.shows("schema-json-editor")).toBe(false);
  expect(app.shows("compact-mode-picker")).toBe(true);
  expect(app.shows("send-http-btn")).toBe(true);
  await app.keyboard.press("mod+\\");
  await app.type("schema-name-input", "Draft");
  await app.press("schema-item-schemas/CreateOrderReq.schema.yaml");
  expect(app.shows("id:workbench-tab-schema:schemas/ApiError.schema.yaml")).toBe(true);
  expect(app.texts()).toContain("已保存");
  expect(app.texts().join("\n")).toContain("请求 Body");

  // Discard edits in Model Detail (`放弃修改`) restores original state cleanly
  await app.type("schema-name-input", "Temp");
  expect(app.texts()).toContain("CreateOrderReqTemp");
  expect(app.texts()).toContain("未保存");
  await app.press("schema-reset-btn");
  await app.waitUntil(() => !app.texts().includes("CreateOrderReqTemp"), { timeout: 3000 });
  expect(app.texts()).toContain("CreateOrderReq");
  expect(app.texts()).toContain("已保存");
  await app.press("schema-item-schemas/ApiError.schema.yaml");
  expect(app.texts()).toContain("ApiErrorDraft");
  expect(app.texts()).toContain("未保存");
  await app.press("close-active-tab-btn");
  await app.press("close-confirm-cancel-btn");
  expect(app.shows("schema-editor")).toBe(true);
  await app.press("close-active-tab-btn");
  await app.press("discard-schema-btn");
  expect(app.texts()).not.toContain("ApiErrorDraft");
  // Collapsing a split can put the request next to the discarded model.
  await app.press("id:workbench-tab-schema:schemas/CreateOrderReq.schema.yaml");
  await app.press("close-active-tab-btn");
  expect(app.shows("send-http-btn")).toBe(true);

  await app.press("new-schema-btn");
  expect(app.shows("schema-name-input")).toBe(true);
  expect(app.shows("schema-visual-editor")).toBe(true);
  expect(app.texts()).toContain("未保存");
  await app.press("schema-add-field-btn");
  await app.waitUntil(() => app.texts().join("\n").includes("2 个字段"), { timeout: 3000 });

  // Compose nested `map<integer, array<ApiError>>` via base `map`/`array` + subtype picker
  await app.press("schema-field-type-field_2");
  await app.waitUntil(() => app.shows("type-opt-root-map"), { timeout: 3000 });
  expect(app.shows("type-opt-root-array")).toBe(true);
  expect(app.texts()).not.toContain("array<string>");
  expect(app.texts()).not.toContain("array<$ref>");
  await app.press("type-opt-root-map");
  await app.waitUntil(() => app.shows("type-key-opt-root-integer"), { timeout: 3000 });
  await app.press("type-key-opt-root-integer");
  await app.press("type-opt-root.val-array");
  await app.waitUntil(() => app.shows("type-opt-root.val.item-$ref"), { timeout: 3000 });
  await app.press("type-opt-root.val.item-$ref");
  await app.waitUntil(() => app.shows("type-ref-opt-root.val.item-ApiError"), { timeout: 3000 });
  await app.press("type-ref-opt-root.val.item-ApiError");
  await app.press("type-picker-done-btn");
  await app.waitUntil(() => app.shows("schema-embedded-row-field_2.code"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("map<integer, array<ApiError>>");

  await app.press("schema-raw-toggle-btn");
  await app.waitUntil(() => app.shows("schema-json-editor"), { timeout: 3000 });
  await app.type("schema-json-editor", "!");
  await app.keyboard.press("mod+s");
  expect(app.texts().join("\n")).toContain("JSON Schema 格式错误");
  await app.press("close-active-tab-btn");
  await app.press("discard-schema-btn");
  expect(app.shows("send-http-btn")).toBe(true);
});

test("guards unsaved endpoint tabs, selects environment proxy via dropdown, and applies global settings", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);
  const orderTabId = "id:workbench-tab-tab:collections/order/create_order.http.yaml";
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("http-path-input"), { timeout: 3000 });
  // Ensure clean starting state regardless of prior persisted SQLite drafts in demo-project
  if (app.shows("text:重置草稿")) {
    await app.press("text:重置草稿");
    await app.waitUntil(() => !app.shows("text:重置草稿"), { timeout: 3000 });
  }

  // 1. Clean saved endpoint closes directly without prompt
  await app.press("close-active-tab-btn");
  await app.waitUntil(() => !app.shows(orderTabId), { timeout: 3000 });
  expect(app.shows("close-confirm-dialog")).toBe(false);

  // Re-open endpoint, edit path (creating unsaved draft), verify close prompt + Cancel + Discard clears draft
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("http-path-input"), { timeout: 3000 });
  await app.type("http-path-input", "/unsaved-check");
  await app.waitUntil(() => app.texts().join("\n").includes("unsaved-check"), { timeout: 3000 });
  await app.waitUntil(() => app.shows("reset-draft-btn"), { timeout: 3000 });
  expect(app.layout("reset-draft-btn")!.height).toBe(app.layout("save-case-btn")!.height);

  await app.press("close-active-tab-btn");
  await app.waitUntil(() => app.shows("discard-request-btn"), { timeout: 3000 });
  expect(app.shows("save-close-request-btn")).toBe(true);

  // Cancel keeps the tab and unsaved edit intact
  await app.press("close-confirm-cancel-btn");
  await app.waitUntil(() => !app.shows("close-confirm-dialog"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("unsaved-check");

  // Discard & Close wipes SQLite working draft and closes the tab
  await app.press("close-active-tab-btn");
  await app.waitUntil(() => app.shows("discard-request-btn"), { timeout: 3000 });
  await app.press("discard-request-btn");
  await app.waitUntil(() => !app.shows(orderTabId), { timeout: 3000 });

  // Re-opening must reflect clean YAML without discarded draft
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("http-path-input"), { timeout: 3000 });
  expect(app.texts().join("\n")).not.toContain("unsaved-check");

  // 2. Environment Proxy is now an AppSelect dropdown with conditional URL input & jump to Global Proxy
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-proxy-select"), { timeout: 3000 });
  expect(app.shows("env-proxy-url-input")).toBe(false);

  await app.press("env-proxy-select");
  await app.waitUntil(() => app.shows("text:自定义 HTTP 代理"), { timeout: 3000 });
  expect(app.shows("text:跟随全局代理设置")).toBe(true);
  expect(app.shows("text:跟随系统代理")).toBe(true);
  expect(app.shows("text:自定义 SOCKS5 代理")).toBe(true);
  await app.press("text:自定义 HTTP 代理");
  await app.waitUntil(() => app.shows("env-proxy-url-input"), { timeout: 3000 });

  await app.press("env-proxy-select");
  await app.waitUntil(() => app.shows("text:跟随全局代理设置"), { timeout: 3000 });
  await app.press("text:跟随全局代理设置");
  await app.waitUntil(() => app.shows("env-open-global-proxy-btn"), { timeout: 3000 });
  expect(app.shows("env-proxy-url-input")).toBe(false);

  // Jump straight from Environment Proxy -> Global Settings Dialog
  await app.press("env-open-global-proxy-btn");
  await app.waitUntil(() => app.shows("settings-dialog"), { timeout: 3000 });
  const settingsBox = app.layout("settings-dialog")!;
  expect(settingsBox).not.toBeNull();
  expect(Math.abs(settingsBox.x + settingsBox.width / 2 - 640)).toBeLessThan(12);

  // 3. Exercise all 6 Global Settings sections
  // 3a. Proxy section
  await app.press("settings-proxy-mode-select");
  await app.waitUntil(() => app.shows("text:HTTP / HTTPS 代理"), { timeout: 3000 });
  await app.press("text:HTTP / HTTPS 代理");
  await app.waitUntil(() => app.shows("settings-proxy-url-input"), { timeout: 3000 });
  await app.press("settings-proxy-auth-checkbox");
  await app.waitUntil(() => app.shows("settings-proxy-user-input"), { timeout: 3000 });

  // 3b. General Request section
  await app.press("settings-nav-general");
  await app.waitUntil(() => app.shows("settings-timeout-input"), { timeout: 3000 });
  expect(app.shows("settings-follow-redirects-checkbox")).toBe(true);
  expect(app.shows("settings-verify-ssl-checkbox")).toBe(true);
  expect(app.shows("settings-nocache-checkbox")).toBe(true);

  // 3c. Certificate Management section (validates PEM before adding)
  await app.press("settings-nav-certificates");
  await app.waitUntil(() => app.shows("settings-add-ca-btn"), { timeout: 3000 });
  await app.press("settings-add-ca-btn");
  await app.waitUntil(() => app.shows("settings-ca-pem-input"), { timeout: 3000 });
  await app.type("settings-ca-pem-input", "invalid-pem-block");
  await app.press("settings-ca-submit-btn");
  await app.waitUntil(() => app.shows("settings-cert-error"), { timeout: 3000 });

  // 3d. Appearance section
  await app.press("settings-nav-appearance");
  await app.waitUntil(() => app.shows("settings-theme-system"), { timeout: 3000 });
  await app.press("settings-theme-light");
  await app.press("settings-theme-dark");
  await app.press("settings-theme-system");

  // 3e. Language / i18n section (live switch to English and back)
  await app.press("settings-nav-i18n");
  await app.waitUntil(() => app.shows("settings-lang-en-US"), { timeout: 3000 });
  await app.press("settings-lang-en-US");
  await app.waitUntil(() => app.texts().includes("Global Settings"), { timeout: 3000 });
  expect(app.texts()).toContain("Appearance");
  await app.press("settings-lang-zh-CN");
  await app.waitUntil(() => app.texts().includes("全局设置"), { timeout: 3000 });

  // 3f. Keyboard Shortcuts section
  await app.press("settings-nav-shortcuts");
  await app.waitUntil(() => app.shows("shortcut-input-openDiff"), { timeout: 3000 });
  await app.clear("shortcut-input-openDiff");
  await app.type("shortcut-input-openDiff", "mod+shift+d");
  await app.waitUntil(() => app.shows("shortcut-reset-openDiff"), { timeout: 3000 });

  // Reset all settings back to clean defaults so persisted SQLite stays deterministic
  await app.press("settings-reset-all-btn");
  await app.waitUntil(() => !app.shows("shortcut-reset-openDiff"), { timeout: 3000 });
  await app.press("settings-close-btn");
  await app.waitUntil(() => !app.shows("settings-dialog"), { timeout: 3000 });
});

test("manages Mode A Project & Folder settings workbench tabs, folder lifecycle, and 3-tier provenance jumps", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1360,
    height: 860,
  });

  await waitForDemoProject(app);

  // Verify Option B Sidebar Header: action icons fit strictly inside header bounds & search box sits on its own row below
  const headerBox = app.layout("sidebar-collections-header")!;
  const heading = app.layout("collections-heading")!;
  expect(app.shows("import-btn")).toBe(false);
  const settingsBtnBox = app.layout("sidebar-project-settings-btn")!;
  const createBtnBox = app.layout("sidebar-create-menu-btn")!;
  const filterBox = app.layout("sidebar-filter-input")!;
  expect(headerBox).not.toBeNull();
  expect(heading.x + heading.width).toBeLessThanOrEqual(settingsBtnBox.x);
  expect(settingsBtnBox.y).toBe(createBtnBox.y);
  expect(settingsBtnBox.height).toBe(createBtnBox.height);
  expect(settingsBtnBox.clipped).toBe(false);
  const iconInset = (settingsBtnBox.width - 12) / 2;
  expect(createBtnBox.x - settingsBtnBox.x - settingsBtnBox.width + iconInset).toBe(9);
  expect(createBtnBox.x + createBtnBox.width).toBeLessThanOrEqual(headerBox.x + headerBox.width);
  expect(filterBox.y).toBeGreaterThanOrEqual(createBtnBox.y + createBtnBox.height);

  // 1. Open Project Settings tab via Sidebar button, verify sub-tabs, live YAML preview, and unsaved close guard
  await app.press("sidebar-project-settings-btn");
  await app.waitUntil(() => app.shows("project-settings-editor"), { timeout: 3000 });
  expect(app.shows("id:workbench-tab-project:settings")).toBe(true);

  await app.press("project-subtab-auth");
  await app.waitUntil(() => app.shows("project-auth-type-select"), { timeout: 3000 });
  await app.press("project-subtab-params");
  await app.waitUntil(() => app.shows("project-params-headers-tab"), { timeout: 3000 });
  await app.press("project-subtab-globals");
  await app.waitUntil(() => app.shows("project-globals-add-btn"), { timeout: 3000 });
  await app.press("project-subtab-pipeline");
  await app.waitUntil(() => app.shows("project-assertion-add-btn"), { timeout: 3000 });
  await app.press("project-subtab-protos");
  await app.waitUntil(() => app.shows("project-proto-add-btn"), { timeout: 3000 });
  await app.press("project-subtab-overview");
  await app.waitUntil(() => app.shows("project-settings-version-input"), { timeout: 3000 });

  // Live YAML preview pane
  await app.press("project-settings-yaml-toggle");
  await app.waitUntil(() => app.shows("project-yaml-preview"), { timeout: 3000 });

  // Edit version -> triggers unsaved close confirmation -> cancel -> discard
  await app.clear("project-settings-version-input");
  await app.type("project-settings-version-input", "9.9.9-draft");
  await app.waitUntil(() => app.texts().includes("未保存"), { timeout: 3000 });

  await app.press("close-active-tab-btn");
  await app.waitUntil(() => app.shows("discard-settings-tab-btn"), { timeout: 3000 });
  expect(app.shows("save-close-settings-tab-btn")).toBe(true);
  await app.press("close-confirm-cancel-btn");
  await app.waitUntil(() => !app.shows("close-confirm-dialog"), { timeout: 3000 });
  expect(app.shows("project-settings-editor")).toBe(true);

  await app.press("close-active-tab-btn");
  await app.waitUntil(() => app.shows("discard-settings-tab-btn"), { timeout: 3000 });
  await app.press("discard-settings-tab-btn");
  await app.waitUntil(() => !app.shows("id:workbench-tab-project:settings"), { timeout: 3000 });

  // 2. Create a temporary nested folder (`collections/order/refund_e2e_tmp`) via NewFolderModal
  const tmpFolderPath = "collections/order/refund_e2e_tmp";
  const tmpFolderTabId = `id:workbench-tab-folder:${tmpFolderPath}`;
  // Clean up first if an interrupted earlier test left it behind
  if (app.shows(`id:tree-item-folder:${tmpFolderPath}`)) {
    await app.press(`id:tree-item-folder:${tmpFolderPath}`);
    await app.waitUntil(() => app.shows("folder-delete-btn"), { timeout: 3000 });
    await app.press("folder-delete-btn");
    await app.press("folder-delete-confirm-btn");
    await app.waitUntil(() => !app.shows(`id:tree-item-folder:${tmpFolderPath}`), { timeout: 3000 });
  }

  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("new-folder-btn"), { timeout: 3000 });
  await app.press("new-folder-btn");
  await app.waitUntil(() => app.shows("new-folder-dialog"), { timeout: 3000 });
  await app.press("new-folder-parent-select");
  await app.waitUntil(() => app.shows("text:collections/order"), { timeout: 3000 });
  await app.press("text:collections/order");
  await app.type("new-folder-name-input", "退款测试");
  await app.type("new-folder-slug-input", "refund_e2e_tmp");
  await app.press("new-folder-submit-btn");

  await app.waitUntil(() => app.shows("folder-settings-editor"), { timeout: 4000 });
  expect(app.shows(tmpFolderTabId)).toBe(true);

  await app.press("folder-export-btn");
  await app.waitFor("export-dialog");
  expect(app.texts()).toContain("此目录及其子目录中没有接口。");
  expect(app.shows("export-preview")).toBe(false);
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));

  // 3. Configure folder service + path_prefix and verify live resolved base URL preview
  await app.press("folder-service-select");
  await app.waitUntil(() => app.shows("text:ai_gateway"), { timeout: 3000 });
  await app.press("text:ai_gateway");
  await app.type("folder-path-prefix-input", "/v2/refunds");
  await app.waitUntil(
    () => app.texts().join("\n").includes("https://api.openai.com/v2/refunds"),
    { timeout: 3000 },
  );

  // Toggle live _folder.yaml preview & save
  await app.press("folder-settings-yaml-toggle");
  await app.waitUntil(() => app.shows("folder-yaml-preview"), { timeout: 3000 });
  await app.press("folder-settings-save-btn");
  await app.waitUntil(() => app.texts().includes("已保存"), { timeout: 3000 });

  // 4. Verify folder Auth inherit provenance jump -> opens Project Settings directly on Auth sub-tab
  await app.press("folder-subtab-auth");
  await app.waitUntil(() => app.shows("folder-auth-jump-source-btn"), { timeout: 3000 });
  await app.press("folder-auth-jump-source-btn");
  await app.waitUntil(() => app.shows("project-auth-type-select"), { timeout: 3000 });
  expect(app.shows("project-settings-editor")).toBe(true);

  // 5. Verify Folder Params displays inherited rows from Project/Parent Folder
  await app.press(tmpFolderTabId);
  await app.waitUntil(() => app.shows("folder-subtab-params"), { timeout: 3000 });
  await app.press("folder-subtab-params");
  await app.waitUntil(() => app.shows("folder-header-inherited-0"), { timeout: 3000 });

  // 6. Verify downstream HttpPanel provenance badges & 1-click jumps to Folder / Project Settings
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("http-jump-folder-btn"), { timeout: 3000 });
  await app.press("http-subtab-headers");
  await app.waitUntil(() => app.shows("http-header-inherited-0"), { timeout: 3000 });
  await app.press("http-subtab-auth");
  await app.waitUntil(() => app.shows("http-auth-jump-source-btn"), { timeout: 3000 });
  await app.press("http-jump-folder-btn");
  await app.waitUntil(() => app.shows("folder-settings-editor"), { timeout: 3000 });
  expect(app.shows("id:workbench-tab-folder:collections/order")).toBe(true);

  // 7. Verify Import inside `+ ▾` menu defaults to root folder, and importing into a target folder places endpoints under that folder
  await openSidebarImport(app);
  await app.waitUntil(() => app.shows("import-folder-select"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("根目录 (collections/)");
  await app.press("关闭");
  await app.waitUntil(() => !app.shows("import-dialog"), { timeout: 3000 });

  await app.press(tmpFolderTabId);
  await app.waitUntil(() => app.shows("folder-import-btn"), { timeout: 3000 });
  await app.press("folder-import-btn");
  await app.waitUntil(() => app.shows("import-folder-select"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain(`${tmpFolderPath}/`);
  await app.type(
    "import-text-input",
    `curl -X POST https://httpbin.org/post -H "X-Import: ok" -d '{"refund":1}'`,
  );
  await app.press("import-submit-btn");
  await app.waitUntil(() => app.shows("import-diff-preview"), { timeout: 4000 });
  expect(app.texts().join("\n")).toContain("新增 +1");
  await app.press("import-confirm-btn");
  await app.waitUntil(() => !app.shows("import-dialog"), { timeout: 4000 });
  await app.waitUntil(
    () => app.shows(`id:tree-item-ep:${tmpFolderPath}/post_post.http.yaml`),
    { timeout: 4000 },
  );

  // 7b. Verify File Upload import mode with Swagger 2.0 YAML (definitions + paths) auto-detection into target subfolder
  const sampleSwaggerYaml = [
    'swagger: "2.0"',
    "info:",
    "  title: Refund Status API",
    "  version: 1.0.0",
    "definitions:",
    "  RefundItemE2eTmp:",
    "    type: object",
    "    properties:",
    "      itemCode:",
    "        type: string",
    "        description: 退款明细项编码",
    "  RefundStatusRespE2eTmp:",
    "    type: object",
    "    properties:",
    "      items:",
    "        type: array",
    "        description: 退款明细列表",
    "        items:",
    "          $ref: '#/definitions/RefundItemE2eTmp'",
    "          type: object",
    "      status:",
    "        type: string",
    "paths:",
    "  /v2/refund-status:",
    "    get:",
    "      summary: 查询退款状态",
    "      responses:",
    "        '200':",
    "          description: OK",
    "          schema:",
    "            $ref: '#/definitions/RefundStatusRespE2eTmp'",
  ].join("\n");
  app.onPick(() => [
    {
      name: "openapi.yaml",
      type: "application/yaml",
      data: new Uint8Array(Buffer.from(sampleSwaggerYaml, "utf-8")),
    },
  ]);

  await app.press(tmpFolderTabId);
  await app.waitUntil(() => app.shows("folder-import-btn"), { timeout: 3000 });
  await app.press("folder-import-btn");
  await app.waitUntil(() => app.shows("import-source-file"), { timeout: 3000 });
  await app.press("import-source-file");
  await app.waitUntil(() => app.shows("import-pick-file-btn"), { timeout: 3000 });
  await app.press("import-pick-file-btn");
  await app.waitUntil(() => app.texts().includes("openapi.yaml"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("已自动切换为 OpenAPI 3.x");
  await app.press("import-submit-btn");
  await app.waitUntil(() => app.shows("import-diff-preview"), { timeout: 4000 });
  expect(app.texts().join("\n")).toContain("数据模型 (2)");
  expect(app.texts().join("\n")).toContain("新增 +");
  await app.press("import-confirm-btn");
  await app.waitUntil(() => !app.shows("import-dialog"), { timeout: 4000 });
  await app.waitUntil(
    () => app.shows(`id:tree-item-ep:${tmpFolderPath}/get_v2_refund_status.http.yaml`),
    { timeout: 4000 },
  );
  // Verify Swagger 2.0 `definitions` models + nested `array<$ref>` embedded fields & jump link
  await app.press("nav-schemas");
  await app.waitUntil(
    () => app.shows("schema-item-schemas/refundstatusrespe2etmp.schema.yaml"),
    { timeout: 3000 },
  );
  await app.press("schema-item-schemas/refundstatusrespe2etmp.schema.yaml");
  await app.waitUntil(() => app.shows("schema-embedded-row-items.itemCode"), { timeout: 3000 });
  const nestedModelText = app.texts().join("\n");
  expect(app.shows("schema-visual-editor")).toBe(true);
  expect(nestedModelText).toContain("array<RefundItemE2eTmp>");
  expect(nestedModelText).toContain("itemCode");
  expect(nestedModelText).toContain("退款明细项编码");
  await app.press("schema-ref-jump-items");
  await app.waitUntil(
    () => app.shows("id:workbench-tab-schema:schemas/refunditeme2etmp.schema.yaml"),
    { timeout: 3000 },
  );
  // Child model also shows transitive/nested endpoint reference and parent model link
  const childModelText = app.texts().join("\n");
  expect(childModelText).toContain("查询退款状态");
  expect(childModelText).toContain("嵌套 · 响应 200");
  expect(childModelText).toContain("RefundStatusRespE2eTmp");
  await app.press("close-active-tab-btn");
  await app.press("close-active-tab-btn");
  await app.press("nav-collections");
  await app.waitUntil(() => app.shows("sidebar-collections-header"), { timeout: 3000 });

  // 7c. Verify URL Import mode UI & error banner on invalid URL scheme
  await app.press(tmpFolderTabId);
  await app.waitUntil(() => app.shows("folder-import-btn"), { timeout: 3000 });
  await app.press("folder-import-btn");
  await app.waitUntil(() => app.shows("import-source-url"), { timeout: 3000 });
  await app.press("import-source-url");
  await app.waitUntil(() => app.shows("import-url-input"), { timeout: 3000 });
  expect(app.shows("import-fetch-url-btn")).toBe(true);
  expect(app.shows("import-url-header-key")).toBe(true);
  expect(app.shows("import-url-insecure-tls")).toBe(true);
  await app.type("import-url-input", "ftp://invalid.local/spec.yaml");
  await app.press("import-fetch-url-btn");
  await app.waitUntil(() => app.shows("import-error-banner"), { timeout: 4000 });
  expect(app.texts().join("\n")).toContain("http://");
  await app.press("关闭");
  await app.waitUntil(() => !app.shows("import-dialog"), { timeout: 3000 });

  // 7d. Verify Import History persists prior imports and opens Diff Preview for one-click re-import
  await app.press(tmpFolderTabId);
  await app.waitUntil(() => app.shows("folder-import-btn"), { timeout: 3000 });
  await app.press("folder-import-btn");
  await app.waitUntil(() => app.shows("import-tab-history"), { timeout: 3000 });
  await app.press("import-tab-history");
  await app.waitUntil(() => app.shows("import-history-item-0"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("openapi.yaml");
  await app.press("import-history-reimport-0");
  await app.waitUntil(() => app.shows("import-diff-preview"), { timeout: 4000 });
  expect(app.texts().join("\n")).toContain("未变更");
  await app.press("关闭");
  await app.waitUntil(() => !app.shows("import-dialog"), { timeout: 3000 });

  // Replaying the same snapshot from another folder must preview the new target.
  await app.press("id:tree-item-folder:collections/ai");
  await app.press("folder-import-btn");
  await app.press("import-tab-history");
  await app.waitFor("import-history-reimport-0");
  await app.press("import-history-reimport-0");
  await app.waitFor("import-diff-preview");
  expect(app.texts().join("\n")).toContain("目标: collections/ai/");
  await app.press("关闭");
  await app.waitUntil(() => !app.shows("import-dialog"));

  // Export the nested import and verify the output destination.
  await app.press(tmpFolderTabId);
  await app.press("folder-export-btn");
  await app.press("export-format-openapi");
  await app.waitFor("export-preview");
  const exported = app.value("export-preview") || "";
  expect(exported).toContain("/v2/refunds/v2/refund-status");
  expect(exported).toContain("https://api.openai.com");
  expect(exported).toContain("https://httpbin.org");
  expect(exported).toContain("#/components/schemas/RefundItemE2eTmp");
  expect(exported).not.toContain("CreateOrderReq");
  const output = `exports/${tmpFolderPath}/openapi-3.1.yaml`;
  expect(app.texts()).toContain(output);
  await app.press("export-save-file-btn");
  await app.waitUntil(() => app.texts().some(t => t.startsWith("已导出文档至 ") && t.endsWith(output)));
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));

  // 8. Clean up temporary subfolder & temporary imported schema so demo-project stays spotless on disk
  await app.press("project-switcher");
  const demoRoot = app.texts().find((line) => line.endsWith("demo-project"));
  await app.keyboard.press("Escape");
  if (demoRoot) {
    await unlink(`${demoRoot}/${output}`).catch(() => {});
    await unlink(`${demoRoot}/schemas/refundstatusrespe2etmp.schema.yaml`).catch(() => {});
    await unlink(`${demoRoot}/schemas/refunditeme2etmp.schema.yaml`).catch(() => {});
  }
  await app.press(tmpFolderTabId);
  await app.waitUntil(() => app.shows("folder-delete-btn"), { timeout: 3000 });
  await app.press("folder-delete-btn");
  await app.waitUntil(() => app.shows("folder-delete-confirm-btn"), { timeout: 3000 });
  await app.press("folder-delete-confirm-btn");
  await app.waitUntil(() => !app.shows(tmpFolderTabId), { timeout: 4000 });
  await app.waitUntil(() => !app.shows(`id:tree-item-folder:${tmpFolderPath}`), { timeout: 4000 });
});

test("switches entire workbench, modals, and editors cleanly between zh-CN and en-US", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);

  // 1. Switch global language to en-US via Global Settings
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("settings-dialog"), { timeout: 3000 });
  await app.press("settings-nav-i18n");
  await app.waitUntil(() => app.shows("settings-lang-en-US"), { timeout: 3000 });
  await app.press("settings-lang-en-US");
  await app.waitUntil(() => app.texts().includes("Global Settings"), { timeout: 3000 });
  await app.press("settings-close-btn");
  await app.waitUntil(() => !app.shows("settings-dialog"), { timeout: 3000 });

  // 2. Verify Sidebar navigation, header, and create menu switch live to English
  await app.waitUntil(() => app.texts().includes("Collections"), { timeout: 3000 });
  const sidebarTexts = app.texts().join("\n");
  expect(sidebarTexts).toContain("APIs");
  expect(sidebarTexts).toContain("Models");
  expect(sidebarTexts).toContain("Runner");
  expect(sidebarTexts).toContain("History");
  expect(sidebarTexts).toContain("Collections");
  expect(sidebarTexts).not.toContain("接口集合");

  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.texts().includes("New Endpoint"), { timeout: 3000 });
  expect(app.texts()).toContain("New Folder");
  expect(app.texts()).toContain("Import APIs…");
  expect(app.texts()).toContain("Export Docs…");
  expect(app.texts()).toContain("New Scratchpad");
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("new-scratchpad-btn"), { timeout: 3000 });

  // 3. Verify HTTP Workbench, Case Bar, 4 View Modes, and UnifiedKvTable in English
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("save-case-btn"), { timeout: 3000 });
  const wbTexts = app.texts().join("\n");
  expect(wbTexts).toContain("Save Case ⌘S");
  expect(wbTexts).toContain("Sync to Spec ⌘⇧S");
  expect(app.texts()).toContain("Blended");
  expect(app.texts()).toContain("Split");
  expect(app.texts()).toContain("Debug");
  expect(app.texts()).toContain("Docs");
  expect(wbTexts).toContain("Bulk Edit");
  expect(wbTexts).toContain("Extract & Assert");
  expect(wbTexts).toContain("Pre/Post Scripts");

  // 4. Verify Project Settings Editor in English
  await app.press("sidebar-project-settings-btn");
  await app.waitUntil(() => app.shows("project-settings-editor"), { timeout: 3000 });
  const projSettingsTexts = app.texts().join("\n");
  expect(projSettingsTexts).toContain("Project Name");
  expect(projSettingsTexts).toContain("Overview");
  expect(projSettingsTexts).toContain("Globals");
  expect(projSettingsTexts).toContain("All Endpoints");
  await app.press("project-subtab-endpoints");
  expect(app.texts()).toContain("All protocols");
  expect(app.texts()).toContain("All statuses");

  // 5. Verify EnvManagerModal in English
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-manager-dialog"), { timeout: 3000 });
  const envTexts = app.texts().join("\n");
  expect(envTexts).toContain("Environments, Services & 4-Layer Variables");
  expect(envTexts).toContain("Save Environment");
  expect(envTexts).toContain("Set Active");
  await app.press("env-close-btn");
  await app.waitUntil(() => !app.shows("env-manager-dialog"), { timeout: 3000 });

  // 6. Verify separate import and export dialogs in English
  await openSidebarImport(app);
  const importTexts = app.texts().join("\n");
  expect(importTexts).toContain("Import APIs");
  expect(importTexts).toContain("Paste Text");
  expect(importTexts).toContain("Upload File");
  expect(importTexts).toContain("Import URL");
  expect(importTexts).toContain("Next: Diff & Import");
  await app.press("Close");
  await app.waitUntil(() => !app.shows("import-dialog"), { timeout: 3000 });

  await openSidebarExport(app);
  expect(app.texts()).toContain("Export Project Docs");
  expect(app.texts()).toContain("Export File");
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));

  // 7. Verify Command Palette in English
  await app.press("command-palette-trigger");
  await app.waitUntil(() => app.shows("command-palette-dialog"), { timeout: 3000 });
  const cmdTexts = app.texts().join("\n");
  expect(cmdTexts).toContain("ENDPOINTS & PROTOCOL ASSETS");
  expect(cmdTexts).toContain("SWITCH ENVIRONMENT");
  expect(cmdTexts).toContain("Back to Home");
  await app.back();

  // 8. Verify Bottom Drawer in English
  await app.press("toggle-drawer-btn");
  await app.waitUntil(() => app.texts().join("\n").includes("Console Logs"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("Console & MCP Terminal");
  expect(app.texts().join("\n")).toContain("Active Sessions");
  await app.press("toggle-drawer-btn");

  // 9. Verify HomePage in English
  await app.press("project-switcher");
  await app.waitUntil(() => app.shows("switch-home"), { timeout: 3000 });
  await app.press("switch-home");
  await app.waitUntil(() => app.texts().includes("Open Project"), { timeout: 3000 });
  expect(app.texts()).toContain("New Project");
  expect(app.texts()).toContain("Quick Import");
  expect(app.texts()).toContain("Recent Activity");

  // 10. Switch back to zh-CN and reset settings cleanly so persisted SQLite stays deterministic
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("settings-dialog"), { timeout: 3000 });
  await app.press("settings-nav-i18n");
  await app.waitUntil(() => app.shows("settings-lang-zh-CN"), { timeout: 3000 });
  await app.press("settings-lang-zh-CN");
  await app.waitUntil(() => app.texts().includes("全局设置"), { timeout: 3000 });
  await app.press("settings-reset-all-btn");
  await app.press("settings-close-btn");
  await app.waitUntil(() => !app.shows("settings-dialog"), { timeout: 3000 });
  await app.press("home-open-item-0");
  await app.waitUntil(() => app.texts().includes("接口集合"), { timeout: 3000 });
});

test("replays execution history with full request parameters and recorded response (including legacy records)", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await waitForDemoProject(app);

  // 1. Start local loopback HTTP echo server and point Local env `default` service to it
  const echoBaseUrl = (await app.fake(
    "wiredeck-native/test-support",
    "startEchoHttpServer",
    [],
  )) as string;
  expect(echoBaseUrl).toContain("http://127.0.0.1:");

  // Seed a legacy pre-upgrade HistoryEntry (no embedded `endpoint`, camelCase `statusCode`, snake_case `timing`)
  await app.fake("wiredeck-native/test-support", "seedHistory", [
    JSON.stringify({
      id: "legacy-replay-e2e-1",
      project_id: "",
      asset_rel_path: "collections/order/create_order.http.yaml",
      protocol: "http",
      method_or_rpc: "POST",
      target_url: `${echoBaseUrl}/anything/v1/orders?channel=legacyweb&projectId=legacy99`,
      env_name: "local",
      status_code: 200,
      status_text: "OK",
      duration_ms: 432,
      ttft_ms: 88,
      request_json: JSON.stringify({
        method: "POST",
        url: `${echoBaseUrl}/anything/v1/orders?channel=legacyweb&projectId=legacy99`,
        headers: [["accept", "*/*"], ["x-legacy-hdr", "legacy-val"]],
        body: '{"sku_id":"LEGACY_SKU_77","quantity":5}',
      }),
      response_json: JSON.stringify({
        statusCode: 200,
        statusText: "OK",
        timing: { dns_us: 100, tcp_us: 200, tls_us: 0, ttfb_us: 88000, download_us: 500, total_us: 432000 },
        headers: [{ key: "content-type", value: "application/json", enabled: true }],
        body: '{"status":"LEGACY_RESP_OK","projectId":"legacy99"}',
      }),
      created_at: Date.now(),
    }),
  ]);
  await app.wait(25);

  // Configure Local environment service URL to point to the loopback echo server and activate it
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-item-local"), { timeout: 3000 });
  await app.press("env-item-local");
  await app.waitUntil(() => app.shows("env-service-val-0"), { timeout: 3000 });
  await app.clear("env-service-val-0");
  await app.type("env-service-val-0", echoBaseUrl);
  await app.press("env-activate-btn");
  await app.press("env-close-btn");
  await app.waitUntil(() => !app.shows("env-manager-dialog"), { timeout: 3000 });

  // 2. Open `create_order.http.yaml`, add a custom query param `projectId=replay42`, and send a live HTTP request
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.shows("http-query-add-btn"), { timeout: 3000 });
  await app.press("http-query-add-btn");
  await app.waitUntil(() => app.shows("http-query-key-2"), { timeout: 3000 });
  await app.type("http-query-key-2", "projectId");
  await app.type("http-query-val-2", "replay42");
  await app.waitUntil(
    () => app.texts().join("\n").includes("projectId=replay42"),
    { timeout: 3000 },
  );

  await app.press("send-http-btn");
  await app.waitUntil(
    () => app.texts().join("\n").includes("200 OK") && app.texts().join("\n").includes("echoUrl"),
    { timeout: 5000 },
  );
  expect(app.texts().join("\n")).toContain("projectId=replay42");

  // 3. Reset draft and close tab so both parameters and response are completely cleared
  await app.press("reset-draft-btn");
  await app.waitUntil(() => !app.shows("http-query-key-2"), { timeout: 3000 });
  await app.press("close-active-tab-btn");
  await app.waitUntil(() => !app.shows("send-http-btn"), { timeout: 3000 });
  expect(app.texts().join("\n")).not.toContain("echoUrl");

  // 4. Open History sidebar: verify no "(SQLite)" in title and replay the live history record
  await app.press("nav-history");
  await app.waitUntil(() => app.shows("history-replay-btn-0"), { timeout: 3000 });
  const histTexts = app.texts().join("\n");
  expect(histTexts).toContain("本地执行历史");
  expect(histTexts).not.toContain("SQLite");

  await app.press("history-replay-btn-0");
  await app.waitUntil(() => app.shows("send-http-btn"), { timeout: 3000 });
  await app.waitUntil(
    () =>
      app.texts().join("\n").includes("projectId=replay42") &&
      app.texts().join("\n").includes("200 OK") &&
      app.texts().join("\n").includes("echoUrl"),
    { timeout: 3000 },
  );
  expect(app.shows("http-query-key-2")).toBe(true);

  // 5. Replay the seeded legacy pre-upgrade history record and verify params + response both populate
  await app.press("history-replay-btn-1");
  await app.waitUntil(
    () =>
      app.texts().join("\n").includes("projectId=legacy99") &&
      app.texts().join("\n").includes("LEGACY_RESP_OK"),
    { timeout: 3000 },
  );

  // Clean up draft & local service URL
  if (app.shows("reset-draft-btn")) {
    await app.press("reset-draft-btn");
  }
  await app.press("清空");
});

test("manages filtered endpoints in project and nested folder settings", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);
  const slug = `batch_${Date.now()}`;
  const folder = `collections/${slug}`;
  const first = `${folder}/bulk_first.http.yaml`;
  const second = `${folder}/child/bulk_second.http.yaml`;
  const moved = `${folder}/bulk_second.http.yaml`;
  const folderButton = `id:tree-item-folder:${folder}`;
  const createFolder = async (name: string) => {
    await app.type("new-folder-name-input", name);
    await app.type("new-folder-slug-input", name);
    await app.press("new-folder-submit-btn");
    await app.waitUntil(() => !app.shows("new-folder-dialog"), { timeout: 3000 });
  };
  const createEndpoint = async (name: string, path: string) => {
    await app.press("folder-new-endpoint-btn");
    await app.type("new-endpoint-name-input", name);
    await app.press("创建接口");
    await app.waitUntil(() => app.shows(`id:workbench-tab-tab:${path}`), { timeout: 4000 });
  };

  await app.press("sidebar-project-settings-btn");
  await app.press("project-subtab-endpoints");
  await app.press("endpoint-new-folder");
  await createFolder(slug);
  try {
    await createEndpoint("bulk_first", first);
    await app.press("sidebar-project-settings-btn");
    await app.press(`id:folder-add-child-${folder}`);
    await createFolder("child");
    await app.press("sidebar-project-settings-btn");
    await app.press("endpoint-manage-folders");
    await app.press("folder-empty-only");
    expect(app.shows(`id:folder-check-${folder}`)).toBe(false);
    expect(app.shows(`id:folder-check-${folder}/child`)).toBe(true);
    await app.press(`id:folder-edit-${folder}/child`);
    await app.clear("folder-settings-name-input");
    await app.type("folder-settings-name-input", "Nested bulk");
    await app.press("folder-settings-save-btn");
    await app.waitUntil(() => app.texts().includes("已保存"), { timeout: 3000 });
    await createEndpoint("bulk_second", second);
    await app.press("sidebar-project-settings-btn");
    await app.press("project-subtab-endpoints");
    await app.waitUntil(() => app.shows("endpoint-search"), { timeout: 3000 });
    expect(app.shows("id:endpoint-check-mcp/order_tools.mcp.yaml")).toBe(true);
    await app.press("endpoint-toggle-folders");
    expect(app.shows(`id:endpoint-open-${first}`)).toBe(false);
    await app.press(`id:folder-toggle-${folder}`);
    expect(app.shows(`id:endpoint-open-${first}`)).toBe(true);
    expect(app.shows(`id:endpoint-open-${second}`)).toBe(false);
    await app.press(`id:folder-check-${folder}`);
    expect(app.texts()).toContain("已选 2 项");
    await app.type("endpoint-search", "bulk_second");
    await app.press(`id:folder-check-${folder}`);
    expect(app.texts()).toContain("已选 1 项");
    await app.press("endpoint-search-clear");
    await app.type("endpoint-search", "BULK_");
    await app.press("endpoint-select-all");
    expect(app.texts()).toContain("已选 2 项");
    await app.press("endpoint-batch-delete");
    expect(app.texts()).toContain("永久删除 2 个接口及其用例？");
    await app.type("endpoint-search", "x");
    expect(app.shows("endpoint-batch-confirm")).toBe(false);
    expect(app.texts()).toContain("没有匹配的接口");
    await app.press("endpoint-search-clear");
    expect(app.shows("endpoint-selection-count")).toBe(false);
    await app.press("endpoint-protocol-filter");
    await app.press("text:WebSocket");
    expect(app.shows("id:endpoint-open-collections/order/order_events.ws.yaml")).toBe(true);
    expect(app.shows(`id:endpoint-open-${first}`)).toBe(false);
    await app.press("endpoint-status-filter");
    await app.press("text:设计中");
    expect(app.texts()).toContain("没有匹配的接口");

    await app.press(folderButton);
    await app.press("folder-subtab-endpoints");
    expect(app.texts()).toContain("全部接口 (2)");
    expect(app.shows(`id:endpoint-check-${second}`)).toBe(true);
    expect(app.shows("id:endpoint-check-mcp/order_tools.mcp.yaml")).toBe(false);
    await app.press("endpoint-recursive");
    expect(app.shows(`id:endpoint-check-${second}`)).toBe(false);
    await app.press("endpoint-recursive");
    await app.press("endpoint-manage-folders");
    expect(app.shows(`id:folder-check-${folder}`)).toBe(false);
    await app.press(`id:folder-check-${folder}/child`);
    await app.press("folder-batch-delete");
    expect(app.texts()).toContain("永久删除 1 个目录和 1 个接口？");
    await app.press("folder-delete-cancel-btn");
    await app.press("endpoint-manage-folders");
    await app.press(`id:endpoint-check-${first}`);
    await app.press("endpoint-select-all");
    expect(app.texts()).toContain("已选 2 项");
    await app.press("endpoint-batch-status");
    await app.press("text:已废弃");
    await app.press("endpoint-batch-confirm");
    await app.waitUntil(() => app.texts().includes("已更新 2 个接口的状态"), { timeout: 4000 });
    await app.press("project-switcher");
    await app.press("reload-project-btn");
    // The old list already shows the new status. Reloading clears its selection.
    await app.waitFor("text:已重新扫描磁盘 YAML 项目资产", { timeout: 4000 });
    expect(app.texts().filter((t) => t === "已废弃").length).toBe(2);

    await app.press("endpoint-select-all");
    await app.press("endpoint-batch-open");
    await app.waitUntil(() => app.shows("http-path-input"), { timeout: 3000 });
    expect(app.shows(`id:workbench-tab-tab:${first}`)).toBe(true);
    expect(app.shows(`id:workbench-tab-tab:${second}`)).toBe(true);
    await app.press(folderButton);
    await app.press(`id:endpoint-open-${second}`);
    await app.waitUntil(() => app.shows("http-path-input"), { timeout: 3000 });
    await app.type("http-path-input", "/unsaved");
    await app.press(folderButton);
    await app.press("endpoint-select-all");
    await app.press("endpoint-batch-delete");
    await app.press("endpoint-batch-confirm");
    expect(app.texts().join("\n")).toContain("请先保存或丢弃");
    expect(app.shows(`id:tree-item-ep:${first}`)).toBe(true);
    await app.press(`id:endpoint-open-${second}`);
    await app.press("reset-draft-btn");
    await app.press(folderButton);
    await app.press(`id:endpoint-check-${second}`);
    await app.press("endpoint-batch-move");
    await app.press(`text:${folder}`);
    await app.press("endpoint-batch-confirm");
    await app.waitUntil(() => app.shows(`id:endpoint-open-${moved}`), { timeout: 4000 });
    expect(app.shows(`id:workbench-tab-tab:${moved}`)).toBe(true);
    expect(app.shows(`id:tree-item-ep:${second}`)).toBe(false);
    await app.press("endpoint-select-all");
    await app.press("endpoint-batch-delete");
    await app.press("endpoint-batch-cancel");
    expect(app.shows(`id:endpoint-open-${first}`)).toBe(true);
    await app.press("endpoint-batch-delete");
    await app.press("endpoint-batch-confirm");
    await app.waitUntil(() => app.texts().includes("暂无接口"), { timeout: 4000 });
    expect(app.shows(`id:workbench-tab-tab:${moved}`)).toBe(false);
    expect(app.shows(`id:tree-item-ep:${first}`)).toBe(false);
    expect(app.shows("id:tree-item-ep:collections/order/create_order.http.yaml")).toBe(true);
    expect(app.shows(`id:folder-toggle-${folder}/child`)).toBe(true);
    await app.press("sidebar-project-settings-btn");
    await app.press("endpoint-manage-folders");
    await app.press("folder-empty-only");
    expect(app.shows("id:folder-check-collections/order")).toBe(false);
    expect(app.shows("id:folder-check-mcp")).toBe(false);
    await app.press("folder-select-all");
    expect(app.texts()).toContain("已选 2 个目录");
    await app.press("folder-select-all");
    await app.press(`id:folder-check-${folder}/child`);
    await app.press(`id:folder-check-${folder}`);
    expect(app.texts()).toContain("已选 2 个目录");
    await app.press("folder-batch-delete");
    expect(app.texts()).toContain("永久删除 2 个目录和 0 个接口？");
    await app.press("folder-delete-confirm-btn");
    await app.waitUntil(() => !app.shows(folderButton), { timeout: 4000 });
    expect(app.shows(`id:folder-toggle-${folder}`)).toBe(false);
    expect(app.shows(`id:workbench-tab-folder:${folder}/child`)).toBe(false);
    expect(app.shows("id:tree-item-ep:collections/order/create_order.http.yaml")).toBe(true);
  } finally {
    if (app.shows(folderButton)) {
      await app.press(folderButton);
      await app.press("folder-delete-btn");
      await app.press("folder-delete-confirm-btn");
      await app.waitUntil(() => !app.shows(folderButton), { timeout: 4000 });
    }
  }
});

test("keeps the selected project and request visible when both tab rows overflow", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1536, height: 860 });
  await app.waitUntil(() => app.shows("env-switcher"), { timeout: 5000 });
  await app.press("project-switcher");
  const root = app.texts().find((line) => line.endsWith("demo-project"));
  expect(Boolean(root)).toBe(true);
  await app.keyboard.press("Escape");

  // Reuse existing folders without writing any project files.
  const folders = ["collections", "collections/order", "collections/ai", "environments", "schemas", "protos", "protos/order", "protos/order/v1", "mcp"];
  for (const folder of folders) {
    await app.press("project-hub-btn");
    await app.type("open-project-path-input", `${root}/${folder}`);
    await app.press("open-project-submit-btn");
    await app.waitUntil(() => !app.shows("project-hub-dialog"));
  }
  await app.setViewport(960, 720);
  const strip = app.layout("project-tabs")!;
  const last = app.layout(`project-tab-${folders.length}`)!;
  expect(last.x).toBeGreaterThanOrEqual(strip.x);
  expect(app.layout("close-active-project")!.clipped).toBe(false);
  expect(app.layout("project-tab-0")!.clipped).toBe(true);
  await app.press("project-switcher");
  await app.press("switch-project-0");
  expect(app.layout("project-tab-0")!.clipped).toBe(false);

  const environment = app.layout("workbench-environment")!;
  for (let i = 0; i < 4; i++) {
    await app.keyboard.press("mod+n");
    await app.press("scratchpad-pick-http");
  }
  const close = app.layout("close-active-tab-btn")!;
  expect(close.clipped).toBe(false);
  expect(close.x + close.width).toBeLessThan(environment.x);
  expect(app.layout("workbench-environment")!.x).toBe(environment.x);
});

test("opens folder detail page on folder click and only expands or collapses on left chevron click", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);

  const folderItem = "id:tree-item-folder:collections/order";
  const folderToggle = "id:folder-toggle-btn-collections/order";
  const folderTab = "id:workbench-tab-folder:collections/order";
  const childEndpoint = "id:tree-item-ep:collections/order/create_order.http.yaml";

  // Right-side folder settings icon is removed and folder starts expanded
  expect(app.shows("id:folder-settings-btn-collections/order")).toBe(false);
  expect(app.shows(childEndpoint)).toBe(true);

  // Clicking the folder row opens its folder detail page without collapsing it
  await app.press(folderItem);
  await app.waitUntil(() => app.shows("folder-settings-editor"), { timeout: 3000 });
  expect(app.shows(folderTab)).toBe(true);
  expect(app.shows(childEndpoint)).toBe(true);

  // Switch to an endpoint tab and close the folder tab, then click the left chevron:
  // should collapse the folder WITHOUT opening the folder detail page
  await app.press(childEndpoint);
  await app.waitUntil(() => app.shows("http-path-input"), { timeout: 3000 });
  await app.press("id:close-tab-folder:collections/order");
  await app.waitUntil(() => !app.shows(folderTab), { timeout: 3000 });

  await app.press(folderToggle);
  await app.waitUntil(() => !app.shows(childEndpoint), { timeout: 3000 });
  expect(app.shows(folderTab)).toBe(false);
  expect(app.shows("folder-settings-editor")).toBe(false);
  expect(app.shows("http-path-input")).toBe(true);

  // Clicking the folder row while collapsed opens its detail page without expanding it
  await app.press(folderItem);
  await app.waitUntil(() => app.shows("folder-settings-editor"), { timeout: 3000 });
  expect(app.shows(folderTab)).toBe(true);
  expect(app.shows(childEndpoint)).toBe(false);

  // Clicking the left chevron expands the folder back
  await app.press(folderToggle);
  await app.waitUntil(() => app.shows(childEndpoint), { timeout: 3000 });
});

test("duplicates, splits right and down, and moves workbench tabs to a new window and back", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);

  const origTabId = "tab:collections/order/create_order.http.yaml";
  const origSelector = `id:workbench-tab-${origTabId}`;
  await app.waitFor(origSelector, { timeout: 4000 });

  // 1. Right-click workbench tab shows Beacon-style menu
  await app.rightClick(origSelector);
  const menuLabels = (app.menu() ?? []).map((item) => item.label);
  expect(menuLabels).toContain("复制标签页");
  expect(menuLabels).toContain("向右拆分 — 并排显示");
  expect(menuLabels).toContain("向下拆分 — 上下显示");
  expect(menuLabels).toContain("移至新窗口");
  expect(menuLabels).toContain("关闭标签页");
  expect(menuLabels).not.toContain("移至主窗口");

  // 2. Duplicate tab creates an independent copy right next to it
  await app.chooseMenuItem("复制标签页");
  const dup1Selector = `id:workbench-tab-${origTabId}#dup_1`;
  await app.waitFor(dup1Selector, { timeout: 3000 });
  await app.type("http-path-input", "/dup-only");
  await app.press(origSelector);
  expect(app.value("http-path-input") ?? "").not.toContain("/dup-only");
  await app.press(dup1Selector);
  await app.press("reset-draft-btn");
  await app.press("close-active-tab-btn");
  await app.waitUntil(() => !app.shows(dup1Selector), { timeout: 3000 });

  // 3. Split right — side by side
  await app.rightClick(origSelector);
  await app.chooseMenuItem("向右拆分 — 并排显示");
  const dup2Selector = `id:workbench-tab-${origTabId}#dup_2`;
  await app.waitFor("workbench-pane-1", { timeout: 3000 });
  expect(app.shows(dup2Selector)).toBe(true);
  expect(app.layout("workbench-pane-1")!.x).toBeGreaterThan(app.layout("workbench-pane-0")!.x);
  expect(app.count("workbench-environment")).toBe(1);

  // 4. Nested split down — stacked, then close to collapse
  await app.rightClick(dup2Selector);
  await app.chooseMenuItem("向下拆分 — 上下显示");
  await app.waitFor("workbench-pane-3", { timeout: 3000 });
  expect(app.layout("workbench-pane-3")!.y).toBeGreaterThan(app.layout("workbench-pane-1")!.y);
  await app.press("close-active-tab-btn");
  await app.waitUntil(() => !app.shows("workbench-pane-3"), { timeout: 3000 });

  // 5. Move tab to new window, then move back to main window
  await app.rightClick(dup2Selector);
  await app.chooseMenuItem("移至新窗口");
  await app.waitUntil(() => app.windowIds().length === 2, { timeout: 4000 });
  const secWinId = app.windowIds().find((id) => id !== "main")!;
  expect(app.window(secWinId).state()?.visible).toBe(true);
  expect(app.window("main").state()?.visible).toBe(true);
  await app.waitFor(dup2Selector, { timeout: 3000 });

  await app.rightClick(dup2Selector);
  const secMenuLabels = (app.menu() ?? []).map((item) => item.label);
  expect(secMenuLabels).toContain("移至主窗口");
  await app.chooseMenuItem("移至主窗口");
  await app.waitUntil(() => app.windowIds().length === 1, { timeout: 4000 });
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.shows(dup2Selector)).toBe(true);
  expect(app.quit()).toBe(false);
});

test("opens and moves projects into independent desktop windows", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);

  // Locate demo-project root path
  await app.press("project-switcher");
  const demoRoot = app.texts().find((line) => line.endsWith("demo-project"));
  expect(Boolean(demoRoot)).toBe(true);
  await app.keyboard.press("Escape");

  // 1. Right-clicking a project tab offers Open in new window & Move to new window
  await app.rightClick("project-tab-0");
  const projMenuLabels = (app.menu() ?? []).map((item) => item.label);
  expect(projMenuLabels).toContain("在新窗口打开");
  expect(projMenuLabels).toContain("移至新窗口");
  await app.closeMenu();

  // 2. Open another project folder directly into a new window from Project Hub
  await app.press("project-hub-btn");
  await app.waitFor("project-hub-dialog", { timeout: 3000 });
  await app.type("open-project-path-input", `${demoRoot}/collections`);
  await app.press("open-project-new-window-btn");
  await app.waitUntil(() => app.windowIds().length === 2, { timeout: 5000 });

  const win2Id = app.windowIds().find((id) => id !== "main")!;
  expect(app.window(win2Id).state()?.visible).toBe(true);
  expect(app.window("main").state()?.visible).toBe(true);

  // 3. Closing the secondary project window keeps main window alive without quitting
  await app.window(win2Id).pressClose();
  await app.waitUntil(() => app.windowIds().length === 1, { timeout: 4000 });
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.window("main").state()?.visible).toBe(true);
  expect(app.quit()).toBe(false);
});

test("prompts for confirmation before quitting via quitRequest or main window close", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);

  // 1. OS / Menu / Cmd+Q quitRequest opens quit confirmation dialog without exiting
  await app.quitRequest();
  await app.waitFor("close-confirm-quit-btn", { timeout: 3000 });
  expect(app.quit()).toBe(false);
  expect(app.texts().join("\n")).toContain("确认退出 Wiredeck？");

  // Cancelling dismisses the dialog and cancels the pending quit request
  await app.press("close-confirm-cancel-btn");
  await app.waitUntil(() => !app.shows("close-confirm-dialog"), { timeout: 3000 });
  expect(app.quit()).toBe(false);

  // 2. Main window close button also prompts before quitting; Escape cancels cleanly
  await app.window("main").pressClose();
  await app.waitFor("close-confirm-quit-btn", { timeout: 3000 });
  expect(app.quit()).toBe(false);
  await app.keyboard.press("Escape");
  await app.waitUntil(() => !app.shows("close-confirm-dialog"), { timeout: 3000 });
  expect(app.quit()).toBe(false);

  // 3. Repeating quitRequest and confirming actually exits the app
  await app.quitRequest();
  await app.waitFor("close-confirm-quit-btn", { timeout: 3000 });
  await app.press("close-confirm-quit-btn");
  if (!app.quit()) {
    await app.waitUntil(() => app.quit(), { timeout: 3000 });
  }
  expect(app.quit()).toBe(true);
});

test("reveals trailing more button on folder and endpoint hover and opens context menu on click", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);

  const folderRow = "id:tree-item-folder:collections/order";
  const folderMore = "id:folder-more-btn-collections/order";
  const folderTab = "id:workbench-tab-folder:collections/order";
  const childHttp = "id:tree-item-ep:collections/order/create_order.http.yaml";
  const wsRow = "id:tree-item-ep:collections/order/order_events.ws.yaml";
  const wsMore = "id:endpoint-more-btn-collections/order/order_events.ws.yaml";
  const wsTab = "id:workbench-tab-tab:collections/order/order_events.ws.yaml";

  // Hidden before hover
  expect(app.viewStyle(folderMore)?.opacity).toBe(0);
  expect(app.viewStyle(wsMore)?.opacity).toBe(0);

  // Hover folder -> reveal ... button -> press opens folder context menu without opening tab or collapsing
  await app.hover(folderRow);
  expect(app.viewStyle(folderMore)?.opacity).toBe(1);
  await app.press(folderMore);
  const folderLabels = (app.menu() ?? []).map((item) => item.label);
  expect(folderLabels).toContain("目录设置");
  expect(folderLabels).toContain("在此目录新建接口...");
  expect(folderLabels).toContain("删除此目录");
  expect(app.shows(folderTab)).toBe(false);
  expect(app.shows(childHttp)).toBe(true);
  await app.closeMenu();

  // Hover endpoint -> reveal ... button -> press opens endpoint context menu without switching tab
  await app.hover(wsRow);
  expect(app.viewStyle(wsMore)?.opacity).toBe(1);
  await app.press(wsMore);
  const epLabels = (app.menu() ?? []).map((item) => item.label);
  expect(epLabels).toContain("打开接口工作台");
  expect(epLabels).toContain("复制 cURL / grpcurl 命令");
  expect(epLabels).toContain("删除此接口");
  expect(app.shows(wsTab)).toBe(false);

  // Choosing an item from the menu acts on that endpoint
  await app.chooseMenuItem("打开接口工作台");
  await app.waitFor("ws-connect-btn", { timeout: 3000 });
  expect(app.shows(wsTab)).toBe(true);
});

test("gRPC keeps service and method in one row, searches RPCs and switches between files and reflection", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);
  await app.press("id:tree-item-ep:collections/order/watch_order.grpc.yaml");
  await app.waitFor("grpc-generate-example");
  const bar = app.layout("grpc-request-bar")!;
  const picker = app.layout("grpc-method-picker")!;
  const invoke = app.layout("grpc-invoke-btn")!;
  expect(bar.height).toBe(32);
  expect(picker.y).toBe(invoke.y);
  expect(picker.width).toBeGreaterThan(220);
  expect(picker.x + picker.width).toBeLessThan(invoke.x);
  expect(app.texts()).toContain("WatchOrder");
  await app.keyboard.press("mod+\\");
  await app.waitFor("workbench-pane-1");
  const narrow = app.layout("grpc-request-bar")!;
  const narrowPicker = app.layout("grpc-method-picker")!;
  const narrowInvoke = app.layout("grpc-invoke-btn")!;
  expect(narrowPicker.width).toBeGreaterThan(80);
  expect(narrowPicker.y).toBe(narrowInvoke.y);
  expect(narrowInvoke.x + narrowInvoke.width).toBeLessThan(narrow.x + narrow.width + 1);
  await app.keyboard.press("mod+\\");
  await app.waitUntil(() => !app.shows("workbench-pane-1"));
  expect(app.texts()).not.toContain("order/v1/order.proto");
  await app.press("grpc-method-picker");
  await app.waitFor("grpc-method-popup");
  expect(app.shows("grpc-proto-browse")).toBe(true);
  await app.press("grpc-proto-switch");
  const orderFile = "grpc-file-order/v1/order.proto";
  await app.waitFor(orderFile);
  await app.type("grpc-search", "order.proto");
  await app.press(orderFile);
  const get = "grpc-rpc-order.v1.OrderService/GetOrder";
  const watch = "grpc-rpc-order.v1.OrderService/WatchOrder";
  await app.waitFor(get);
  expect(app.shows(watch)).toBe(true);
  await app.type("grpc-search", "OrderReply");
  await app.waitUntil(() => !app.shows(watch));
  const original = app.value("grpc-message");
  await app.press(get);
  await app.waitUntil(() => !app.shows("grpc-method-popup"));
  expect(app.texts()).toContain("GetOrder");
  expect(app.texts()).toContain("调用");
  expect(app.value("grpc-message")).toBe(original);
  await app.type("grpc-address", "127.0.0.1:50052");
  await app.press("grpc-method-picker");
  await app.press("grpc-proto-switch");
  await app.press("grpc-proto-all");
  await app.waitFor(watch);
  await app.press(watch);
  expect(app.texts()).toContain("启动流");
  await app.press("grpc-source");
  await app.press("服务端反射");
  await app.press("grpc-method-picker");
  await app.waitFor("grpc-method-popup");
  expect(app.shows("grpc-proto-switch")).toBe(false);
  expect(app.shows("grpc-proto-browse")).toBe(false);
  expect(app.value("grpc-address")).toBe("127.0.0.1:50052");
  expect(app.shows("grpc-reload")).toBe(true);
  await app.keyboard.press("Escape");
  await app.press("grpc-source");
  await app.press("Proto 文件");
  await app.waitFor("grpc-generate-example");
  await app.press("grpc-target");
  await app.press("order_grpc");
  expect(app.value("grpc-address")).toBe("");
  expect(app.texts()).toContain("WatchOrder");
});

test("replays gRPC server reflection history and auto-discovers service and method without manual click", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await waitForDemoProject(app);

  const grpcAddr = (await app.fake(
    "wiredeck-native/test-support",
    "startGrpcReflectionServer",
    [],
  )) as string;
  expect(grpcAddr).toContain("127.0.0.1:");

  // Seed an offline reflection history entry before live invocations so it lands at index 2 after 2 live calls
  await app.fake("wiredeck-native/test-support", "seedHistory", [
    JSON.stringify({
      id: "offline-grpc-replay-1",
      project_id: "",
      asset_rel_path: "",
      protocol: "grpc",
      method_or_rpc: "order.v1.OrderService/GetOrder",
      target_url: "http://127.0.0.1:1/order.v1.OrderService/GetOrder",
      env_name: "local",
      status_code: 0,
      status_text: "OK",
      duration_ms: 12,
      ttft_ms: 4,
      request_json: JSON.stringify({
        body: '{"order_id":"ORD_OFFLINE"}',
        endpoint: {
          kind: "grpc",
          name: "Scratchpad GRPC",
          method: "GRPC",
          path: "127.0.0.1:1",
          grpc_schema_mode: "reflection",
          grpc_service: "order.v1.OrderService",
          grpc_method: "GetOrder",
          grpc_call_type: "unary",
          body: '{"order_id":"ORD_OFFLINE"}',
          headers: [],
        },
      }),
      response_json: JSON.stringify({
        status_code: 0,
        status_text: "OK",
        body: '{"orderId":"ORD_OFFLINE","status":"OFFLINE_SNAPSHOT"}',
      }),
      created_at: Date.now(),
    }),
  ]);
  await app.wait(25);

  // 1. Open a gRPC scratchpad tab, switch to Server Reflection, invoke GetOrder
  await app.press("sidebar-create-menu-btn");
  await app.waitUntil(() => app.shows("new-scratchpad-btn"), { timeout: 3000 });
  await app.press("new-scratchpad-btn");
  await app.waitFor("scratchpad-pick-grpc");
  await app.press("scratchpad-pick-grpc");
  await app.waitFor("grpc-request-bar");

  await app.press("grpc-source");
  await app.press("服务端反射");
  await app.clear("grpc-address");
  await app.type("grpc-address", grpcAddr);
  await app.press("grpc-method-picker");
  await app.waitFor("grpc-rpc-order.v1.OrderService/GetOrder", { timeout: 5000 });
  await app.press("grpc-rpc-order.v1.OrderService/GetOrder");
  await app.waitUntil(() => !app.shows("grpc-method-popup"), { timeout: 3000 });
  await app.waitFor("grpc-generate-example");

  await app.clear("grpc-message");
  await app.type("grpc-message", '{"order_id":"ORD_REPLAY_88"}');
  await app.press("grpc-invoke-btn");
  await app.waitUntil(
    () =>
      app.texts().join("\n").includes("grpc-status: 0 (OK)") &&
      app.texts().join("\n").includes("REFLECTED_OK") &&
      app.texts().join("\n").includes("ORD_REPLAY_88"),
    { timeout: 5000 },
  );

  // 2. Close the scratchpad tab so state is completely gone
  await app.press("close-active-tab-btn");
  await app.waitFor("text:放弃并关闭", { timeout: 3000 });
  await app.press("text:放弃并关闭");
  await app.waitUntil(() => !app.shows("grpc-method-picker"), { timeout: 3000 });

  // 3. Replay from History sidebar WITHOUT clicking grpc-method-picker
  await app.press("nav-history");
  await app.waitUntil(() => app.shows("history-replay-btn-0"), { timeout: 3000 });
  await app.press("history-replay-btn-0");
  await app.waitFor("grpc-method-picker", { timeout: 3000 });

  // Immediately displays recorded service/method and auto-discovers via reflection
  await app.waitUntil(
    () =>
      app.texts().includes("order.v1.OrderService") &&
      app.texts().includes("GetOrder") &&
      !app.texts().includes("选择服务 / 方法"),
    { timeout: 3000 },
  );
  await app.waitFor("grpc-generate-example", { timeout: 5000 });
  expect(app.value("grpc-address")).toBe(grpcAddr);
  expect(app.value("grpc-message")).toContain("ORD_REPLAY_88");
  expect(app.texts().join("\n")).toContain("grpc-status: 0 (OK)");
  expect(app.texts().join("\n")).toContain("REFLECTED_OK");

  // Can re-invoke directly without ever opening grpc-method-picker
  await app.clear("grpc-message");
  await app.type("grpc-message", '{"order_id":"ORD_REPLAY_99"}');
  await app.press("grpc-invoke-btn");
  await app.waitUntil(
    () => app.texts().join("\n").includes("ORD_REPLAY_99"),
    { timeout: 5000 },
  );

  // 4. Offline reflection server replay still shows the recorded service & method
  await app.waitUntil(() => app.shows("history-replay-btn-2"), { timeout: 3000 });
  await app.press("history-replay-btn-2");
  await app.waitUntil(
    () =>
      app.value("grpc-address") === "127.0.0.1:1" &&
      app.texts().includes("order.v1.OrderService") &&
      app.texts().includes("GetOrder") &&
      app.texts().join("\n").includes("OFFLINE_SNAPSHOT") &&
      !app.texts().includes("选择服务 / 方法"),
    { timeout: 3000 },
  );

  await app.press("清空");
});
