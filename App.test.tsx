import { expect, open, test } from "nsh/test";

test("loads multi-protocol YAML project and switches all 4 workbench modes", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await app.waitUntil(() => app.texts().includes("Payment Platform API"), { timeout: 5000 });
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.texts().join("\n").includes("📝 创建主订单"), { timeout: 3000 });
  const allTexts = app.texts().join("\n");
  expect(allTexts).toContain("创建主订单");
  expect(allTexts).toContain("订单状态实时推送");
  expect(allTexts).toContain("订单智能客服对话");
  expect(allTexts).toContain("监听订单状态流");
  expect(allTexts).toContain("Order Tools MCP");

  // Switch to Pure Doc Studio mode (📖 纯文档)
  await app.press("mode-doc");
  await app.waitUntil(() => app.texts().join("\n").includes("客户端调用代码生成 (Codegen)"), {
    timeout: 3000,
  });
  expect(app.texts().join("\n")).toContain("请求参数与 Header 规范");

  // Switch to Split mode (◫ 分屏): both Doc Studio & Send button visible side-by-side
  await app.press("mode-split");
  await app.waitUntil(() => app.texts().join("\n").includes("Send ⌘↩"), { timeout: 3000 });
  expect(app.texts().join("\n")).toContain("客户端调用代码生成 (Codegen)");

  // Switch to Zen Debug mode (⚡ 纯调试): doc summary banner & codegen hidden
  await app.press("mode-debug");
  await app.wait(50);
  expect(app.texts().join("\n")).not.toContain("客户端调用代码生成 (Codegen)");
  expect(app.texts().join("\n")).toContain("Send ⌘↩");

  // Switch back to Blended mode (🔀 融合)
  await app.press("mode-blended");
  await app.waitUntil(() => app.texts().join("\n").includes("📝 创建主订单"), { timeout: 3000 });
});

test("switches multi-service environment and updates resolved URL", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await app.waitUntil(() => app.texts().includes("Payment Platform API"), { timeout: 5000 });
  await app.press("id:tree-item-ep:collections/order/create_order.http.yaml");
  await app.waitUntil(() => app.texts().join("\n").includes("📝 创建主订单"), { timeout: 3000 });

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

  // Restore Staging environment so repeated test runs remain deterministic
  await app.press("env-manager-btn");
  await app.waitUntil(() => app.shows("env-item-staging"), { timeout: 3000 });
  await app.press("env-item-staging");
  await app.press("设为激活环境");
  await app.press("关闭");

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

  await app.waitUntil(() => app.texts().includes("Payment Platform API"), { timeout: 5000 });

  await app.press("import-btn");
  await app.waitUntil(() => app.texts().includes("解析并导入"), { timeout: 3000 });

  await app.type(
    "import-text-input",
    `curl -X POST https://api.openai.com/v1/chat/completions -H "Authorization: Bearer sk-demo" -d '{"model":"gpt-4.1","stream":true,"messages":[{"role":"user","content":"hello"}]}'`,
  );
  await app.press("import-submit-btn");

  await app.waitUntil(() => app.texts().join("\n").includes("AI SSE"), { timeout: 4000 });
  expect(app.texts().join("\n")).toContain("Stream ⌘↩");
});

test("exports OpenAPI 3.1 / interactive HTML docs and opens Project Hub", async () => {
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1280,
    height: 800,
  });

  await app.waitUntil(() => app.texts().includes("Payment Platform API"), { timeout: 5000 });

  // Open Import / Export modal and test Export formats (OpenAPI 3.1 YAML + Single-file HTML)
  await app.press("import-btn");
  await app.waitUntil(() => app.shows("import-tab-export"), { timeout: 3000 });
  await app.press("import-tab-export");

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

  await app.waitUntil(() => app.texts().includes("Payment Platform API"), { timeout: 5000 });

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

  // 4. TitleBar flush popovers must sit directly below the 44px TitleBar (never shifted down by +44px)
  await app.press("project-switcher");
  await app.waitUntil(() => app.shows("project-switcher-popover"), { timeout: 3000 });
  const projPopBox = app.layout("project-switcher-popover");
  expect(projPopBox).not.toBeNull();
  expect(projPopBox!.y).toBeGreaterThanOrEqual(36);
  expect(projPopBox!.y).toBeLessThanOrEqual(52);
  await app.back();

  await app.press("env-switcher");
  await app.waitUntil(() => app.shows("env-switcher-popover"), { timeout: 3000 });
  const envPopBox = app.layout("env-switcher-popover");
  expect(envPopBox).not.toBeNull();
  expect(envPopBox!.y).toBeGreaterThanOrEqual(36);
  expect(envPopBox!.y).toBeLessThanOrEqual(52);
  expect(envPopBox!.x).toBeGreaterThan(700);
  await app.back();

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

  // 6. Dropdown Select (`AppSelect`) must open below its trigger (`cover={false}`), not covering it
  await app.press("new-scratchpad-btn");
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
  await app.press("reload-project-btn");
  await app.waitUntil(() => app.shows("toast-stack-box"), { timeout: 3000 });
  const toastBox = app.layout("toast-stack-box");
  expect(toastBox).not.toBeNull();
  expect(toastBox!.x).toBeGreaterThan(700);
  expect(toastBox!.y).toBeGreaterThan(500);
});
