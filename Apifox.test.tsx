import { type App, expect, open, test } from "nsh/test";
import { createCatalog, importResult } from "./src/apifox/catalog";
import { buildImport, defaultDestination } from "./src/apifox/payload";
import { exportRows, indexProject, selection, toggleRow } from "./src/apifox/selection";
import { folderDocument } from "./src/exports/folder";

async function openExport(app: App) {
  await app.waitFor("workbench-tab-bar", { timeout: 5000 });
  await app.press("sidebar-create-menu-btn");
  await app.press("sidebar-export-btn");
  await app.waitFor("export-format-apifox");
  if (!app.shows("apifox-tree")) await app.press("export-format-apifox");
  await app.waitFor("apifox-tree");
}

async function openTokens(app: App) {
  await app.keyboard.press("mod+,");
  await app.waitFor("settings-nav-tokens");
  await app.press("settings-nav-tokens");
}

test("Apifox split export supports selection, offline preview, and returning to local formats", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await openExport(app);
  await app.waitFor("apifox-token");
  expect(app.shows("export-save-file-btn")).toBe(false);
  expect(app.texts().join(" ")).toContain("2 个模型");
  await app.type("apifox-token", "dummy-for-dismiss-test");
  await app.type("apifox-search", "CreateOrderReq");
  await app.waitUntil(() => app.texts().includes("CreateOrderReq"));
  await app.press("apifox-clear");
  await app.press("apifox-check-endpoints");
  await app.press("apifox-check-endpoints");
  await app.press("apifox-new");
  await app.type("apifox-module-name", "New module");
  await app.press("apifox-root-auth");
  await app.press("apifox-preview");
  await app.waitFor("apifox-review");
  expect(app.shows("apifox-payload")).toBe(true);
  const preview = app.value("apifox-payload") || "";
  expect(preview).toContain('"$ref": "#/components/schemas/CreateOrderReq"');
  expect(preview).toContain('"$ref": "#/components/schemas/ApiError"');
  expect(preview).not.toContain("x-wiredeck-ref");
  expect(preview).not.toContain("dummy-for-dismiss-test");
  expect(app.texts().join(" ").includes("离线预览")).toBe(true);
  await app.press("apifox-back");
  await app.waitFor("apifox-tree");
  expect(app.value("apifox-module-name")).toBe("New module");
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));
  await app.press("sidebar-create-menu-btn");
  await app.press("sidebar-export-btn");
  await app.waitFor("apifox-token");
  expect(app.value("apifox-token")).toBe("");
  await app.press("export-format-html");
  await app.waitFor("export-save-file-btn");
  await app.press("export-close-btn");
});

test("Apifox auto-connects with a saved token and supports replacement and local deletion", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await openExport(app);
  await app.waitFor("apifox-token");
  await app.type("apifox-token", "fake-first");
  await app.press("apifox-remember");
  await app.press("apifox-connect");
  await app.waitFor("apifox-disconnect");
  await app.waitUntil(() => app.texts().includes("已连接 · 断开"));
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));
  await openExport(app);
  await app.waitFor("apifox-disconnect");
  expect(app.shows("apifox-connect")).toBe(false);
  expect(app.shows("apifox-team")).toBe(true);
  expect(app.shows("apifox-token")).toBe(false);
  expect(app.texts().join(" ")).not.toContain("fake-first");
  await app.press("apifox-team");
  await app.waitFor("text:Studio");
  expect(app.texts()).not.toContain("团队 #10");
  await app.press("text:Studio");
  await app.press("apifox-project");
  await app.waitFor("text:Storefront");
  expect(app.texts()).not.toContain("Inventory");
  await app.press("text:Storefront");
  expect(app.texts()).toContain("Studio");
  await app.press("apifox-team");
  await app.press("text:Warehouse");
  await app.waitUntil(() => !app.texts().includes("Storefront"));
  await app.press("apifox-disconnect");
  await app.waitFor("apifox-token-saved");
  await app.press("apifox-switch-token");
  expect(app.value("apifox-token")).toBe("");
  await app.type("apifox-token", "expired");
  await app.press("apifox-remember");
  await app.press("apifox-connect");
  await app.waitUntil(() => app.texts().join(" ").includes("401"));
  await app.press("apifox-switch-token");
  await app.waitFor("apifox-disconnect");
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));

  await openTokens(app);
  await app.waitFor("settings-token-saved");
  await app.press("settings-token-replace");
  expect(app.value("settings-token-input")).toBe("");
  await app.type("settings-token-input", "expired");
  await app.press("settings-token-confirm");
  await app.waitFor("settings-token-error");
  await app.press("settings-token-cancel");
  await app.waitFor("settings-token-saved");
  await app.press("settings-token-replace");
  expect(app.value("settings-token-input")).toBe("");
  await app.type("settings-token-input", "fake-replacement");
  await app.press("settings-token-confirm");
  await app.waitFor("settings-token-saved");
  await app.press("settings-token-remove");
  await app.press("settings-token-cancel");
  await app.waitFor("settings-token-saved");
  await app.press("settings-token-remove");
  await app.fake("wiredeck-native/apifox", "failNext", []);
  await app.press("settings-token-confirm");
  await app.waitFor("settings-token-error");
  await app.press("settings-token-confirm");
  await app.waitFor("settings-token-input");
  await app.press("settings-close-btn");
  await app.waitUntil(() => !app.shows("settings-dialog"));
  await openExport(app);
  await app.waitFor("apifox-token");
  expect(app.value("apifox-token")).toBe("");
  expect(app.shows("apifox-token-saved")).toBe(false);
});

test("Apifox offers both folder trees for the default module and uses the selected IDs in the preview", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await openExport(app);
  await app.waitFor("apifox-token");
  await app.type("apifox-token", "temporary");
  await app.press("apifox-connect");
  await app.waitFor("apifox-disconnect");
  await app.press("apifox-team");
  await app.press("text:Studio");
  await app.press("apifox-project");
  await app.press("text:Storefront");
  await app.waitFor("text:Store");

  await app.press("apifox-endpoints");
  await app.waitFor("text:Sales / Orders");
  expect(app.texts()).not.toContain("Items");
  await app.press("text:Sales / Orders");
  await app.press("apifox-schemas");
  await app.waitFor("text:Models / Order");
  expect(app.texts()).not.toContain("Item");
  await app.press("text:Models / Order");
  await app.press("apifox-preview");
  await app.waitFor("apifox-payload");
  const payload = JSON.parse(app.value("apifox-payload")!);
  expect(payload).toMatchObject({ apiFolderId: 102, schemaFolderId: 202 });
  expect(payload.data.extra.moduleSettings[0]).toMatchObject({
    importTo: "defaultModule", apiFolderId: 102, schemaFolderId: 202,
  });
  await app.press("apifox-back");
  await app.press("apifox-module");
  await app.press("text:Inventory");
  expect(app.texts()).not.toContain("Sales / Orders");
  expect(app.texts()).not.toContain("Models / Order");
  await app.press("apifox-endpoints");
  await app.waitFor("text:Items");
  expect(app.texts()).not.toContain("Sales / Orders");
  await app.press("text:Items");
  await app.press("apifox-schemas");
  await app.waitFor("text:Item");
  expect(app.texts()).not.toContain("Models / Order");
});

test("Apifox handles a locked credential store without persisting a temporary token", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1280, height: 800 });
  await app.fake("wiredeck-native/apifox", "failNext", []);
  await openExport(app);
  await app.waitFor("apifox-token-error");
  expect(app.texts().join(" ")).not.toContain("private-test-value");
  expect(app.shows("apifox-remember")).toBe(false);
  await app.type("apifox-token", "temporary");
  await app.press("apifox-connect");
  await app.waitFor("apifox-disconnect");
  await app.press("export-close-btn");
  await app.waitUntil(() => !app.shows("export-dialog"));
  await openExport(app);
  await app.waitFor("apifox-token");
  expect(app.value("apifox-token")).toBe("");
  await app.type("apifox-token", "failed-save");
  await app.press("apifox-remember");
  await app.fake("wiredeck-native/apifox", "failNext", []);
  await app.press("apifox-connect");
  await app.waitFor("apifox-token-error");
  expect(app.shows("apifox-disconnect")).toBe(true);
  expect(app.texts().join(" ")).toContain("令牌未保存");
});

const options = { security: true, generate: true, rootAuth: true, conflict: "merge" } as const;
function fixture() {
  return indexProject({
    name: "Wiredeck", auth: { authType: "bearer", token: "never-send" },
    localSecrets: { token: "never-send" }, runtimeVars: { api_key: "never-send" },
    folders: [{ relPath: "collections/a", name: "父目录", pathPrefix: "/admin" }, { relPath: "collections/a/b", name: "子目录" }],
    endpoints: [
      { kind: "http", method: "POST", path: "/orders/:id?token=never-send", name: "创建订单", relPath: "one", folderPath: "collections/a/b",
        headers: [{ key: "Authorization", value: "never-send" }], bodyType: "json", body: '{"password":"never-send","id":"{{id}}"}',
        bodySchemaRef: "../../schemas/order.schema.yaml",
        cases: [{ name: "失败", body: '{"id":"0"}' }, { name: "成功", body: '{"id":"2"}' }] },
      { kind: "http", method: "GET", path: "/other", relPath: "two", folderPath: "collections/a", name: "Other" },
      { kind: "grpc", name: "unrelated", relPath: "three" },
    ],
    schemas: [
      { name: "Order", relPath: "schemas/order.schema.yaml", schemaJson: '{"properties":{"user":{"$ref":"#/components/schemas/User"}}}' },
      { name: "User", relPath: "schemas/user.schema.yaml", schemaJson: '{"$ref":"#/components/schemas/Order"}' },
      { name: "NotSelected", relPath: "unused" },
    ],
  });
}

test("folder export keeps descendants, inherited prefixes and recursive models, excluding similarly named siblings", () => {
  const p = fixture().project;
  const scope = "collections/a/b";
  p.endpoints!.push(
    { kind: "aisse", method: "POST", path: "/nested", relPath: "nested", folderPath: scope + "/c" },
    { kind: "http", path: "/sibling", relPath: "sibling", folderPath: scope + "-old" },
  );
  const local = folderDocument(p, scope);
  expect(local.endpoints?.map(e => e.relPath)).toEqual(["one", "nested"]);
  expect(local.endpoints?.[1].path).toBe("/admin/nested");
  expect(local.schemas?.map(s => s.name)).toEqual(["Order", "User"]);
  expect(local.localSecrets).toBe(undefined);
  expect(local.runtimeVars).toBe(undefined);
  expect(folderDocument(p, scope + "/empty").endpoints).toEqual([]);
  const index = indexProject(p, scope);
  const rows = exportRows(index, "", new Set(), false);
  expect(rows[0].items).toEqual(["nested", "one"]);
  expect(rows.map(r => r.name)).not.toContain("父目录");
  expect(index.schemas.map(s => s.name)).toEqual(["Order", "User"]);
  const { data } = buildImport(index, index.initial, defaultDestination(), options);
  expect(data.httpCollection[0].children[0]).toMatchObject({
    name: "子目录", children: [{ name: "c", items: [{ path: "/admin/nested" }] }],
    items: [{ path: "/admin/orders/{id}" }],
  });
  expect(data.dataSchemaCollection[0].items.length).toBe(2);
  const keys = toggleRow(index, index.initial, rows[0], false);
  expect(selection(index, keys).schemas.length).toBe(0);
  expect(indexProject(p, scope + "/empty").initial.size).toBe(0);
});

test("Apifox scopes search selection, nested folders, recursive refs, cases, destination and secrets", () => {
  const index = fixture();
  expect(selection(index, index.initial).schemas.length).toBe(3);
  const match = exportRows(index, "创建订单", new Set(), false);
  expect(match[0].items).toEqual(["one"]);
  let keys = toggleRow(index, index.initial, match[0], false);
  expect(selection(index, keys).endpoints.length).toBe(1);
  expect(selection(index, keys).schemas.length).toBe(3);
  const modelGroup = exportRows(index, "", new Set(), false).find(r => r.id === "models")!;
  keys = toggleRow(index, keys, modelGroup, false);
  expect(selection(index, keys).schemas.length).toBe(0);
  keys = toggleRow(index, new Set(), match.find(r => r.name === "成功")!, true);
  const picked = selection(index, keys);
  expect(picked.schemas.length).toBe(2);
  expect(picked.cases).toBe(1);
  expect(picked.locked.size).toBe(2);
  const body = buildImport(index, keys, { ...defaultDestination(), branch: "88", module: "45", endpoints: "44", schemas: "9" }, options);
  expect(body.targetBranchId).toBe(88);
  expect(body.deleteUnmatchedResources).toBe(false);
  expect(body.setProjectAuthAsRootSecurity).toBe(true);
  expect(body.data.extra.moduleSettings[0]).toMatchObject({ moduleId: 45, importTo: "existingModule", apiFolderId: 44, schemaFolderId: 9 });
  expect(body.data.httpCollection[0].children[0].children[0]).toMatchObject({
    name: "子目录", items: [{ path: "/admin/orders/{id}", method: "post",
      requestBody: { jsonSchema: { $ref: "#/components/schemas/Order" } },
      cases: [{ name: "成功" }, { name: "默认用例" }] }],
  });
  expect(body.data.securitySchemeCollection[0].items.length).toBe(1);
  const json = JSON.stringify(body);
  expect(json).not.toContain("never-send");
  expect(json).not.toContain("NotSelected");
  expect(json).not.toContain("Other");
  expect(json).toContain("{{id}}");
});

test("Apifox honors new modules, disabled switches, selected dataset and form attachments", () => {
  const index = indexProject({ name: "Demo", endpoints: [{
    kind: "http", relPath: "one", method: "POST", path: "/form", bodyType: "form-data",
    body: JSON.stringify([{ key: "photo", file: { name: "local.png", base64: "never-send" } }, { key: "text", value: "hello" }]),
  }] });
  const keys = new Set(["one", "dataset"]);
  const body = buildImport(index, keys, { ...defaultDestination(), datasets: "66", endpoints: "34", module: "2", newModule: "New" },
    { ...options, security: false, generate: false, conflict: "ignore" }, [{ item: "new", secret: "never-send" }]);
  expect(body.importSecurityScheme).toBe(false);
  expect(body.setProjectAuthAsRootSecurity).toBe(false);
  expect(body.apiFolderId).toBe(0);
  expect(body.apiTestDataFolderId).toBe(66);
  expect(body.data.extra.moduleSettings[0].importTo).toBe("newModule");
  expect(body.data.httpCollection[0].items).toMatchObject([{ cases: [], requestBody: { type: "multipart/form-data" } }]);
  expect(JSON.stringify(body)).not.toContain("never-send");
  expect(JSON.stringify(body)).toContain("hello");
  expect(() => buildImport(index, new Set(), defaultDestination(), options)).toThrow();
  expect(() => buildImport(index, keys, defaultDestination(), options)).toThrow();
});

test("Apifox links Swagger, expanded and nested references to model IDs in the same module", () => {
  const index = indexProject({
    name: "Demo",
    endpoints: [{
      kind: "http", relPath: "post", method: "POST", path: "/orders", bodyType: "json",
      bodySchemaRef: "#/definitions/Order",
      responseSchemas: {
        "200": '{"type":"object","properties":{"name":{"type":"string"}},"x-wiredeck-ref":"../../schemas/user.schema.yaml"}',
        "400": '{"type":"array","items":{"type":"object","x-wiredeck-ref":"#/definitions/Order","nullable":true}}',
        "409": '{"type":"object"}',
      },
      sourceSchemas: { "409": '{"oneOf":[{"$ref":"#/definitions/Order"},{"$ref":"#/components/schemas/User"}]}' },
    }],
    schemas: [
      { name: "Order", relPath: "schemas/order.schema.yaml", schemaJson: '{"type":"object","properties":{"buyer":{"$ref":"#/definitions/User"}}}' },
      { name: "User", relPath: "schemas/user.schema.yaml", schemaJson: '{"type":"object","properties":{"name":{"type":"string"}}}' },
      { name: "Unrelated", relPath: "schemas/other.schema.yaml", schemaJson: "{}" },
    ],
  });
  const group = exportRows(index, "", new Set(), false).find(r => r.id === "models")!;
  const keys = toggleRow(index, index.initial, group, false);
  expect(selection(index, keys).locked.size).toBe(2);
  const { data } = buildImport(index, keys, defaultDestination(), options);
  const models = data.dataSchemaCollection[0];
  expect(models.moduleId).toBe(data.httpCollection[0].moduleId);
  expect(models.items.map(m => m.id)).toEqual(["#/components/schemas/Order", "#/components/schemas/User"]);
  const order = { $ref: models.items[0].id };
  const user = { $ref: models.items[1].id };
  expect(models.items[0].jsonSchema).toMatchObject({ properties: { buyer: user } });
  expect(data.httpCollection[0].items).toMatchObject([{
    requestBody: { jsonSchema: order },
    responses: [
      { code: "200", jsonSchema: user },
      { code: "400", jsonSchema: { type: "array", items: { ...order, nullable: true } } },
      { code: "409", jsonSchema: { oneOf: [order, user] } },
    ],
  }]);
  expect(JSON.stringify(data)).not.toContain("x-wiredeck-ref");
  expect(JSON.stringify(data)).not.toContain("#/definitions/");
});

test("Apifox preserves local JSON Schema definitions and rejects missing project models", () => {
  const local = {
    definitions: { User: { type: "string" } }, $defs: { Order: { type: "integer" } },
    anyOf: [{ $ref: "#/definitions/User" }, { $ref: "#/$defs/Order" }],
  };
  const ep = { kind: "http", relPath: "one", method: "GET", path: "/self" } as const;
  const index = indexProject({
    endpoints: [{ ...ep, responseSchemas: { "200": JSON.stringify(local) } }],
    schemas: [{ name: "User", schemaJson: '{"type":"object"}' }],
  });
  const body = buildImport(index, new Set(["one"]), defaultDestination(), options);
  expect(body.data.httpCollection[0].items).toMatchObject([{ responses: [{ jsonSchema: local }] }]);
  expect(body.data.dataSchemaCollection[0].items.length).toBe(0);
  const invalid = indexProject({ endpoints: [{ ...ep, responseSchemas: { "200": '{"$ref":"#/definitions/Missing"}' } }] });
  expect(() => buildImport(invalid, invalid.initial, defaultDestination(), options)).toThrow("Missing");
});

test("Apifox scopes projects by team ID and drops previous project results on team switch", async () => {
  const client = createCatalog();
  let finish = () => {};
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await client.connect({ async request(kind) {
    if (kind === "teams") return "[]";
    if (kind === "projects") return JSON.stringify([
      { id: 1, name: "Old", team: { id: 10, name: "Shared" } },
      { id: 2, name: "New", team: { id: 20, name: "Shared" } },
      { id: 3, name: "Other", team: { id: 10, name: "Shared" } },
      { id: 4, name: "Personal" },
    ]);
    await pending;
    return '[{"id":5,"name":"Old folder"}]';
  } });
  expect(client.teams().length).toBe(3);
  expect(client.teams().slice(0, 2).map(t => t.subtitle)).toEqual(["#10", "#20"]);
  expect(client.teamId()).toBe("");
  expect(client.projects().length).toBe(0);
  client.chooseTeam("10");
  expect(client.projects().map(p => p.title)).toEqual(["Old", "Other"]);
  const loading = client.chooseProject("1");
  client.chooseTeam("20");
  expect(client.busy()).toBe(false);
  expect(client.projects().map(p => p.title)).toEqual(["New"]);
  await client.chooseProject("1");
  expect(client.projectId()).toBe("");
  finish();
  await loading;
  expect(client.destinations().endpoints.length).toBe(1);
  client.chooseTeam("ungrouped");
  expect(client.projects().map(p => p.title)).toEqual(["Personal"]);
  client.disconnect();
  expect(client.teams().length).toBe(0);
});

test("Apifox joins team names by ID, preserving them across project and branch changes", async () => {
  const client = createCatalog();
  await client.connect({ async request(kind, project, branch) {
    if (kind === "teams" && !project && !branch) return JSON.stringify([
      { id: 21, name: "Unused" }, { id: 42, name: "支付研发" },
    ]);
    if (kind === "projects") return JSON.stringify([
      { id: 1, name: "API", teamId: 42 },
      { id: 2, name: "Web", team: { id: 42, name: "Old team name" } },
    ]);
    return "[]";
  } });
  expect(client.teamId()).toBe("42");
  expect(client.teams()).toEqual([{ value: "42", title: "支付研发", subtitle: "" }]);
  await client.chooseProject("1");
  await client.setField("branch", "9");
  expect(client.teams()[0].title).toBe("支付研发");
  expect(client.projects().length).toBe(2);
  client.disconnect();
  expect(client.teams()).toEqual([]);
});

test("Apifox can still select projects if the team directory is unavailable, without repeated IDs", async () => {
  const client = createCatalog();
  await client.connect({ async request(kind) {
    if (kind === "teams") throw new Error("403");
    if (kind === "projects") return JSON.stringify([
      { id: 1, name: "API", teamId: 15 }, { id: 2, name: "Web", teamId: 15, teamName: "Operations" },
      { id: 3, name: "Reports", teamId: 16 },
    ]);
    return "[]";
  } });
  expect(client.connected()).toBe(true);
  expect(client.teams()[0].title).toBe("Operations");
  expect(client.teams()[1]).toMatchObject({ title: "团队 #16", subtitle: "" });
  client.chooseTeam("16");
  expect(client.projects().map(p => p.title)).toEqual(["Reports"]);
});

test("Apifox prevents collisions and unresolved references from reaching an import", () => {
  const e = { kind: "http", relPath: "a", method: "POST", path: "/orders" } as const;
  const dup = indexProject({ endpoints: [e, { ...e, relPath: "b" }] });
  expect(() => buildImport(dup, dup.initial, defaultDestination(), options)).toThrow("POST /orders");
  const dangling = indexProject({ endpoints: [{ ...e, responseSchemas: { "200": '{"$ref":"#/components/schemas/Missing"}' } }] });
  expect(() => buildImport(dangling, dangling.initial, defaultDestination(), options)).toThrow("Missing");
  expect(() => importResult('{"errors":[{}]}')).toThrow();
  expect(() => importResult('{"httpCollection":{"item":{"failCount":1}}}')).toThrow();
  expect(importResult('{"apiCollection":{"item":{"createCount":7,"updateCount":5}}}')).toContain("7");
});

test("Apifox matches folder owners across numeric and string IDs and resolves the default again per branch", async () => {
  const client = createCatalog();
  await client.connect({ async request(kind, _, branch) {
    if (kind === "projects") return '[{"id":1,"name":"Shop"}]';
    if (kind === "modules") return JSON.stringify([
      { id: "7", name: "One", isDefault: !branch },
      { id: 9, name: "Two", moduleType: branch ? "DEFAULT" : "NORMAL" },
    ]);
    if (kind === "endpoints" || kind === "schemas") return JSON.stringify([
      { id: "11", name: "First", moduleId: 7 },
      { id: 12, name: "Child", parentId: "11", moduleId: "0" },
      { id: "13", name: "Second", moduleId: "9" },
    ]);
    return "[]";
  } });
  await client.chooseProject("1");
  expect(client.destinations().endpoints.map(f => f.title)).toEqual(["根目录", "First", "First / Child"]);
  expect(client.destinations().schemas[2].value).toBe("12");
  await client.setField("schemas", "12");
  await client.setField("branch", "42");
  expect(client.target().schemas).toBe("");
  expect(client.destinations().schemas.map(f => f.title)).toEqual(["根目录", "Second"]);
  expect(client.destinations().endpoints[1].value).toBe("13");
});

test("Apifox ignores stale project results and resets folder selection on branch changes", async () => {
  let unblock = () => {};
  const pending = new Promise<void>(resolve => { unblock = resolve; });
  const client = createCatalog();
  await client.connect({ async request(kind, id, branch) {
    if (kind === "projects") return '[{"id":1,"name":"One"},{"id":2,"name":"Two"}]';
    if (id === "1") await pending;
    if (kind === "endpoints") return '[{"id":3,"name":"A","moduleId":55},{"id":4,"name":"B","parentId":3}]';
    if (kind === "modules") return JSON.stringify([{ id: 55, name: id + "-" + branch }]);
    return "[]";
  } });
  const first = client.chooseProject("1");
  await client.chooseProject("2");
  unblock();
  await first;
  expect(client.modules()[1].title).toBe("2-");
  expect(client.destinations().endpoints[2].title).toBe("A / B");
  await client.setField("module", "55");
  expect(client.destinations().endpoints[2].title).toBe("A / B");
  await client.setField("endpoints", "4");
  await client.setField("branch", "9");
  expect(client.modules()[1].title).toBe("2-9");
  expect(client.target().endpoints).toBe("");
  client.disconnect();
  expect(client.connected()).toBe(false);
  expect(client.projectId()).toBe("");
});
