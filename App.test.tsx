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
