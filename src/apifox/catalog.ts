import { computed, signal } from "nsh";
import type { ApifoxSession } from "wiredeck-native";
import { tr } from "../i18n";
import { defaultDestination, type Destination } from "./payload";

type Resource = "projects" | "teams" | "versions" | "branches" | "modules" | "endpoints" | "schemas" | "datasets";
type Session = Pick<ApifoxSession, "request">;

interface Remote {
  id: number;
  name: string;
  parentId?: number;
  moduleId?: number;
  moduleType?: string;
  isMain?: boolean;
  isDefault?: boolean;
  team?: { id?: number; name?: string };
  teamId?: number;
  teamName?: string;
}

function remoteId(value: unknown) {
  const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

function readRows(raw: string): Remote[] {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows)) throw new Error(tr("目录格式异常", "Unexpected catalog format"));
  const result: Remote[] = [];
  for (const row of rows) {
    const id = remoteId(row?.id);
    if (id && typeof row.name === "string") {
      result.push({ ...row, id, parentId: remoteId(row.parentId), moduleId: remoteId(row.moduleId) });
    }
  }
  return result;
}

function teamKey(project: Remote) {
  const id = project.team?.id || project.teamId;
  if (id) return String(id);
  const name = project.team?.name?.trim() || project.teamName?.trim();
  return name ? "name:" + name : "ungrouped";
}

// Project rows often contain only teamId. Use the account directory for
// names, but offer only teams with projects this token can actually access.
function teamOptions(projects: Remote[], teams: Remote[]) {
  const directory = new Map(teams.map(t => [String(t.id), t.name.trim()]));
  const names = new Map<string, string>();
  for (const project of projects) {
    const key = teamKey(project);
    const name = directory.get(key) || project.team?.name?.trim() || project.teamName?.trim();
    if (!names.get(key)) names.set(key, name || "");
  }
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) || 0) + 1);
  return [...names].map(([value, name]) => ({
    value,
    title: name || (value === "ungrouped" ? tr("未分组", "Ungrouped") : tr("团队", "Team") + " #" + value),
    subtitle: name && (counts.get(name) ?? 0) > 1 && !value.startsWith("name:") ? "#" + value : "",
  }));
}

type Catalog = Record<Resource, Remote[]>;
const emptyCatalog = (account?: Catalog): Catalog => ({
  projects: account?.projects ?? [], teams: account?.teams ?? [],
  versions: [], branches: [], modules: [], endpoints: [], schemas: [], datasets: [],
});

function choices(rows: Remote[], module?: string) {
  const byId = new Map(rows.map(r => [r.id, r]));
  const result = [];
  for (const row of rows) {
    let current: Remote | undefined = row;
    const names = [];
    const seen = new Set<number>();
    let owner: number | undefined;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      owner ||= current.moduleId;
      names.unshift(current.name);
      current = byId.get(current.parentId || 0);
    }
    if (module !== undefined && owner && String(owner) !== module) continue;
    result.push({ value: String(row.id), title: names.join(" / "), subtitle: "#" + row.id });
  }
  return result;
}

export function createCatalog() {
  let session: Session | null = null;
  const teamId = signal("");
  const projectId = signal("");
  const target = signal(defaultDestination());
  const catalog = signal(emptyCatalog());
  const busy = signal(false);
  const connected = signal(false);
  const warning = signal("");
  let generation = 0;

  const teams = computed(() => teamOptions(catalog().projects, catalog().teams));
  const projects = computed(() => choices(catalog().projects.filter(p => teamKey(p) === teamId())));
  const branches = computed(() => {
    const map = new Map([...catalog().versions, ...catalog().branches].map(v => [v.id, v]));
    return [{ value: "", title: tr("主分支", "Main branch") }, ...choices([...map.values()].filter(b => !b.isMain))];
  });
  // The import payload uses an empty selection for defaultModule, but both
  // folder lists refer to that module by its actual numeric ID.
  const defaultModule = computed(() => {
    const rows = catalog().modules;
    return rows.find(m => m.moduleType === "DEFAULT") ?? rows.find(m => m.isDefault);
  });
  const modules = computed(() => {
    const main = defaultModule();
    return [
      { value: "", title: main?.name || tr("默认模块", "Default module") },
      ...choices(catalog().modules.filter(m => m.id !== main?.id)),
    ];
  });
  const folderModule = computed(() => {
    if (target().module) return target().module;
    const rows = catalog().modules;
    // Older projects can have a single module without a default flag.
    const main = defaultModule() ?? (rows.length === 1 ? rows[0] : undefined);
    return main ? String(main.id) : "";
  });
  const folders = (key: "endpoints" | "schemas" | "datasets") => {
    const module = key === "datasets" ? undefined : folderModule();
    return [{ value: "", title: tr("根目录", "Root") }, ...choices(catalog()[key], module)];
  };
  const destinations = computed(() => ({
    endpoints: folders("endpoints"), schemas: folders("schemas"), datasets: folders("datasets"),
  }));

  async function load(resources: Resource[]) {
    const access = session;
    if (!access) return;
    const request = ++generation;
    busy.set(true);
    warning.set("");
    const id = projectId();
    const branch = target().branch;
    const results = await Promise.all(resources.map(async key => {
      try {
        const raw = await access.request(key, id, ["branches", "versions"].includes(key) ? "" : branch);
        return { key, items: readRows(raw) };
      } catch (err) {
        return { key, error: String(err) };
      }
    }));
    if (request !== generation) return;
    const updated = { ...catalog() };
    for (const result of results) if (result.items) updated[result.key] = result.items;
    catalog.set(updated);
    busy.set(false);
    const failed = results.find(r => r.error);
    if (!id) {
      teamId.set(teams().length === 1 ? teams()[0].value : "");
      connected.set(!!updated.projects.length);
    }
    if (failed) {
      const labels = {
        projects: tr("项目", "Projects"), teams: tr("团队名称", "Team names"), versions: tr("主分支和版本", "Versions"),
        branches: tr("分支", "Branches"), modules: tr("模块", "Modules"),
        endpoints: tr("接口目录", "Endpoint folders"), schemas: tr("模型目录", "Model folders"),
        datasets: tr("测试数据目录", "Test data folders"),
      };
      warning.set(labels[failed.key] + " · " + failed.error);
    }
    else if (!id && !updated.projects.length) warning.set(tr("令牌没有可访问的项目", "No projects available for this token"));
  }

  function disconnect() {
    generation++;
    busy.set(false);
    warning.set("");
    connected.set(false);
    teamId.set("");
    projectId.set("");
    catalog.set(emptyCatalog());
    target.set(defaultDestination());
    session = null;
  }

  async function connect(access: Session) {
    if (session) disconnect();
    session = access;
    await load(["projects", "teams"]);
    if (session !== access) return false;
    if (!connected()) session = null;
    return connected();
  }

  async function submit(payload: string) {
    if (!session || !connected() || !projectId()) throw new Error(tr("请先连接 Apifox", "Connect to Apifox first"));
    return session.request("import", projectId(), target().branch, payload);
  }

  function chooseTeam(id: string) {
    if (teamId() === id || !teams().some(t => t.value === id)) return;
    // An earlier project's folder requests can finish after the team changes.
    generation++;
    busy.set(false);
    warning.set("");
    teamId.set(id);
    projectId.set("");
    target.set(defaultDestination());
    catalog.set(emptyCatalog(catalog()));
  }

  async function chooseProject(id: string) {
    if (!projects().some(p => p.value === id)) return;
    projectId.set(id);
    target.set(defaultDestination());
    catalog.set(emptyCatalog(catalog()));
    await load(["versions", "branches", "modules", "endpoints", "schemas", "datasets"]);
  }

  async function setField(key: keyof Destination, value: string) {
    if (key === "branch") {
      target.set({ ...defaultDestination(), branch: value });
      const { branches, versions } = catalog();
      catalog.set({ ...emptyCatalog(catalog()), branches, versions });
      await load(["modules", "endpoints", "schemas", "datasets"]);
    } else {
      const reset = key === "module" || key === "newModule" ? { endpoints: "", schemas: "" } : {};
      target.set({ ...target(), ...reset, [key]: value });
    }
  }
  return { teamId, projectId, busy, connected, warning, teams, projects, branches, modules, destinations, target,
    connect, disconnect, submit, chooseTeam, chooseProject, setField };
}

export function importResult(raw: string) {
  const result = JSON.parse(raw);
  if (result?.jobId || result?.status === "PENDING") return tr("任务已提交，请在 Apifox 查看进度", "Import queued. Check progress in Apifox.");
  if (!result || typeof result !== "object" || result?.errors?.length || result?.status === "FAILED") {
    throw new Error(tr("未能确认全部成功，请在 Apifox 核对结果", "Import not confirmed. Check the result in Apifox."));
  }
  const stats = [result.httpCollection || result.apiCollection, result.dataSchemaCollection || result.schemaCollection, result.apiTestDataCollection];
  const summary = stats.map(c => c?.item).filter(Boolean);
  if (stats.some(c => c?.item?.failCount || c?.item?.failedCount || c?.item?.errorCount || c?.errors?.length)) {
    throw new Error(tr("部分导出失败，请在 Apifox 核对结果", "Some items failed. Check the result in Apifox."));
  }
  if (!summary.length) return tr("Apifox 已接受导出请求", "Apifox accepted the export.");
  const sum = (field: string) => summary.reduce((n, item) => n + (Number(item[field]) || 0), 0);
  return tr(`已新增 ${sum("createCount")} 项，更新 ${sum("updateCount")} 项`, `Created ${sum("createCount")} · Updated ${sum("updateCount")}`);
}
