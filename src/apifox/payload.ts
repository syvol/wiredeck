// The client import contract accepts a single, module-aware collection, including
// checked cases. No additional POST is required to create a module.
import type { AuthConfig, EndpointDoc, KvParam, SavedCase } from "wiredeck-native";
import { tr } from "../i18n";
import { bodyType } from "../protocols/bodyTypes";
import { formRows } from "../protocols/formRows";
import { modelId, schemaRef } from "../exports/schemas";
import { caseId, selection, type Index } from "./selection";

export interface Destination {
  branch: string;
  module: string;
  newModule: string;
  endpoints: string;
  schemas: string;
  datasets: string;
}

export const defaultDestination = (): Destination => ({
  branch: "", module: "", newModule: "", endpoints: "", schemas: "", datasets: "",
});

export interface ExportOptions {
  generate: boolean;
  security: boolean;
  rootAuth: boolean;
  conflict: "merge" | "ignore" | "overwrite";
}

const media = {
  "none": "none", "form-data": "multipart/form-data", "x-www-form-urlencoded": "application/x-www-form-urlencoded",
  json: "application/json", xml: "application/xml", text: "text/plain", binary: "application/octet-stream",
  graphql: "graphql", msgpack: "application/x-msgpack",
};
const sensitive = /authorization|cookie|token|password|passwd|secret|api[-_ ]?key|credential|private[-_ ]?key|signature/i;
const template = /^\{\{[^{}]+\}\}$/;
const safeValue = (name: string, value = "") => sensitive.test(name) && !template.test(value.trim()) ? "" : value;

function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sensitive.test(k)
    ? safeValue(k, typeof v === "string" ? v : "") : scrub(v)]));
}

function parameters(layers: (KvParam[] | undefined)[], isCase: boolean, apiKey: string, header = false) {
  const merged = new Map<string, KvParam>();
  for (const params of layers) for (const param of params || []) {
    const name = param.key?.trim();
    if (!name || name.toLowerCase() === apiKey || (header && /^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(name))) continue;
    merged.set(header ? name.toLowerCase() : name, param);
  }
  return [...merged.values()].map((p, i) => {
    const name = p.key!.trim();
    const enable = p.enabled !== false;
    const value = safeValue(name, p.value || p.example);
    if (isCase) return { name, enable, value };
    const type = p.paramType && p.paramType !== "enum" ? p.paramType : "string";
    return { id: name + "#" + i, name, enable, type, description: p.description || "", required: !!p.required,
      example: safeValue(name, p.example || p.value), schema: { type, enum: p.enumValues?.length ? p.enumValues : undefined } };
  });
}

function requestBody(ep: EndpointDoc, schema: unknown, saved?: SavedCase) {
  const text = saved?.bodyType || saved?.body ? saved.body || "" : ep.body || "";
  const kind = bodyType(saved?.bodyType || ep.bodyType);
  const type = kind === "json" && !text && !schema ? "none" : media[kind];
  const fields = kind === "form-data" || kind === "x-www-form-urlencoded";
  const params = fields ? formRows(text).map(p => {
    const name = p.key || "";
    const value = p.file ? "" : safeValue(name, p.value);
    return { name, enable: p.enabled !== false, type: p.file ? "file" : "string", required: !!p.required,
      description: p.description, ...(saved ? { value } : { example: value }) };
  }) : [];
  let data: string | undefined;
  if (!fields && type !== "none" && kind !== "binary" && text) {
    data = text;
    if (kind === "json" || kind === "graphql" || kind === "msgpack") {
      try { data = JSON.stringify(scrub(JSON.parse(text))); }
      catch { /* Keep templated request text as written. */ }
    }
  }
  return saved ? { type, data, parameters: params, generateMode: "normal" }
    : { type, mediaType: type === "none" ? undefined : type, example: data, jsonSchema: schema,
        parameters: params, required: type !== "none", additionalContent: [], oasExtensions: "" };
}

type Folder = { name: string; children: Folder[]; items: unknown[] };
const folder = (name: string) => ({ name, children: [] as Folder[], items: [] as unknown[],
  inheritPreProcessors: {}, inheritPostProcessors: {} });
const inheritance = {
  inheritPreProcessors: { enable: {}, defaultEnable: {} },
  inheritPostProcessors: { enable: {}, defaultEnable: {} },
};

function schemeFor(auth: AuthConfig | undefined, schemes: Map<string, unknown>) {
  const type = auth?.authType;
  if (!auth || !type || !["apiKey", "basic", "bearer"].includes(type)) return undefined;
  const apiKey = type === "apiKey";
  const location = auth.apiKeyIn || "header";
  const field = auth.apiKeyName?.trim() || "X-API-Key";
  const name = apiKey ? "apiKey_" + location + "_" + field : type + "Auth";
  const authConfigs = apiKey ? { type, in: location, name: field } : { type: "http", scheme: type };
  schemes.set(name, { name, type: "securityScheme", authType: type.toLowerCase(), oasAuthType: authConfigs.type, authConfigs });
  const id = "wiredeck-" + schemes.size + "-" + name;
  return { auth: { type: "securityscheme" }, securityScheme: {
    schemeGroups: [{ id, schemeIds: [name] }], required: true, use: { id, configs: {} }, scopes: { [id]: { [name]: [] } },
  } };
}

function numeric(id: string) {
  if (id && (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)))) throw new Error(tr("目标 ID 无效", "Invalid destination ID"));
  return Number(id || 0);
}

export function buildImport(index: Index, keys: Set<string>, target: Destination, options: ExportOptions, dataset?: Record<string, string>[]) {
  const { project } = index;
  const picked = selection(index, keys);
  const root = folder("Root");
  const moduleId = crypto.randomUUID();
  const byFolder = new Map((project.folders || []).map(f => [f.relPath, f]));
  const schemes = new Map<string, unknown>();
  const security = !!picked.endpoints.length && options.security;
  const rootScheme = security && options.rootAuth ? schemeFor(project.auth, schemes) : undefined;
  const paths = new Set<string>();
  const names = new Set<string>();
  if (!picked.endpoints.length && !picked.schemas.length && !picked.dataset) throw new Error(tr("请选择导出内容", "Select content to export"));
  if (picked.dataset && !dataset?.length) throw new Error(tr("测试数据为空", "Test data is empty"));
  const check = (key: string, name?: string) => {
    if (index.errors.has(key)) throw new Error((name || key) + " · " + index.errors.get(key));
  };
  const models = picked.schemas.map(m => {
    check(modelId(m), m.name);
    if (!m.name || names.has(m.name)) throw new Error(tr("模型缺少名称或名称重复", "Missing or duplicate model name") + " · " + m.name);
    names.add(m.name);
    return { id: schemaRef(m), name: m.name, jsonSchema: index.models.get(modelId(m)) ?? {}, description: m.description || "" };
  });
  for (const ep of picked.endpoints) {
    check(ep.relPath!, ep.name);
    const ancestors = index.ancestors(ep);
    const parents = ancestors.map(a => byFolder.get(a.path));
    let group: Folder = root;
    for (const a of ancestors) {
      // Keep parent settings for inheritance without recreating directories above the selection.
      if (a.path === "collections" || index.folder.startsWith(a.path + "/")) continue;
      let child = group.children.find(f => f.name === a.name);
      if (!child) { child = folder(a.name); group.children.push(child); }
      group = child;
    }
    const method = (ep.method || "GET").trim().toLowerCase();
    const raw = (ep.path || "").trim().split(/[?#]/)[0];
    const absolute = /^https?:\/\//i.test(raw);
    const prefix = absolute ? [] : parents.map(f => f?.pathPrefix || "");
    const path = "/" + [...prefix, raw.replace(/^https?:\/\/[^/]+/i, "")].map(p => p.replace(/^\/+|\/+$/g, ""))
      .filter(Boolean).join("/").replace(/(^|\/):([\w-]+)/g, "$1{$2}");
    const route = method.toUpperCase() + " " + path;
    if (paths.has(route)) throw new Error(tr("存在同方法同路径的接口，请只选一个", "Choose one endpoint per method and path") + " · " + route);
    paths.add(route);
    const layers = [project, ...parents, ep];
    const auth = layers.map(l => l?.auth).reverse().find(a => a?.authType && a.authType !== "inherit");
    const apiKey = auth?.authType === "apiKey" ? (auth.apiKeyName || "X-API-Key").toLowerCase() : "";
    const params = (c?: SavedCase) => ({
      path: parameters([ep.pathParams, c?.pathParams], !!c, ""),
      header: parameters([...layers.map(l => l?.headers), c?.headers], !!c, apiKey, true),
      query: parameters([...layers.map(l => l?.query), c?.query], !!c, apiKey),
      cookie: [],
    });
    const def = index.definitions.get(ep.relPath!)!;
    const responses = (def.responses.length ? def.responses : [{ code: "200", schema: {} }]).map((r, i) => ({
      id: String(i + 1), name: "", code: r.code, description: "HTTP " + r.code, contentType: "json",
      mediaType: ep.kind === "aisse" ? "text/event-stream" : "application/json", jsonSchema: r.schema || {}, headers: [], oasExtensions: "",
    }));
    const cases = (ep.cases || []).filter((_, i) => keys.has(caseId(ep, i)));
    if (options.generate) {
      let name = tr("默认用例", "Default case");
      while (cases.some(c => c.name === name)) name += " · Wiredeck";
      cases.push({ name });
    }
    const scheme = security && !(rootScheme && auth === project.auth) ? schemeFor(auth, schemes) : undefined;
    group.items.push({
      name: ep.name || route, method, path, description: ep.description || "", tags: ep.tags || [], status: ep.status,
      parameters: params(), requestBody: requestBody(ep, def.body), responses, commonParameters: {}, responseExamples: [],
      ...inheritance, mocks: [], customApiFields: "{}", codeSamples: [], fullPath: "", oasExtensions: "", callbacks: "",
      ...(scheme || (security && auth?.authType === "none" ? { auth: { type: "noauth" } } : {})),
      cases: cases.map(c => ({ ...inheritance, name: c.name, type: "http", path: null, responseId: responses[0].id,
        parameters: params(c), requestBody: requestBody(ep, def.body, c) })),
    });
  }
  const creating = !!target.newModule.trim();
  const apiFolderId = creating ? 0 : numeric(target.endpoints);
  const schemaFolderId = creating ? 0 : numeric(target.schemas);
  const mode = options.conflict;
  const settings = {
    id: moduleId, name: target.newModule.trim() || project.name,
    openApiInfo: { title: project.name, version: project.version || "1.0.0" },
    importTo: creating ? "newModule" : target.module ? "existingModule" : "defaultModule",
    moduleId: !creating && target.module ? numeric(target.module) : undefined,
    apiFolderId, schemaFolderId,
  };
  const data = {
    Project: "1.1.0",
    socketCollection: [], docCollection: [], oasComponentCollection: [], requestCollection: [],
    webSocketCollection: [], socketIOCollection: [], environments: [], httpCommonResponses: [],
    hasFullPath: false, contentMimeTypes: [],
    httpCollection: [{ ...root, moduleId, ...rootScheme }],
    dataSchemaCollection: [{ name: "Root", children: [], items: models, moduleId }],
    securitySchemeCollection: [{ name: "Root", children: [], items: [...schemes.values()], moduleId }],
    apiTestDataCollection: picked.dataset ? [{ name: "Root", children: [], items: [{
      name: project.name + " · Runner", type: "STATIC", relatedType: "PUBLIC",
      data: JSON.stringify(scrub(dataset)),
    }] }] : [],
    extra: { moduleSettings: [settings] },
  };
  return {
    importFormat: "openapi", importFullPath: false, importEnvironment: false, deleteUnmatchedResources: false,
    overwriteOpenApiInfo: false, requestFolderId: 0, testCaseFolderId: 0, testSuiteFolderId: 0,
    docOverwriteMode: "ignore", testCaseOverwriteMode: "ignore", testSuiteOverwriteMode: "ignore",
    requestOverwriteBehavior: "KEEP_EXISTING",
    targetBranchId: numeric(target.branch), moduleId: 0, apiFolderId, schemaFolderId, apiTestDataFolderId: numeric(target.datasets),
    syncApiFolder: false, importSecurityScheme: security, setProjectAuthAsRootSecurity: !!rootScheme,
    securityAuthMode: "security", noSecurityAuthMode: "inherit",
    apiOverwriteMode: mode === "overwrite" ? "methodAndPath" : mode,
    schemaOverwriteMode: mode === "overwrite" ? "name" : mode,
    componentOverwriteBehavior: mode === "ignore" ? "KEEP_EXISTING" : mode === "merge" ? "MERGE" : "OVERWRITE_EXISTING",
    apiTestDataOverwriteMode: mode === "overwrite" ? "name" : "ignore",
    data,
  };
}
