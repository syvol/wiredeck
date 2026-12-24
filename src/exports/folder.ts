import type { ProjectData } from "wiredeck-native";
import { endpointsInFolder } from "../state/folders";
import { indexSchemas, modelId } from "./schemas";

// Keep the original relative path so identically named folders in different
// branches of the tree never share an output file.
export function documentPath(folder: string, filename: string) {
  return folder ? `exports/${folder}/${filename}` : `exports/${filename}`;
}

export function folderDocument(project: ProjectData, folder: string): ProjectData {
  const endpoints = endpointsInFolder(project.endpoints || [], folder);
  const schemas = project.schemas || [];
  const graph = indexSchemas(endpoints, schemas);
  const required = graph.referenced(endpoints.map(ep => ep.relPath!));
  const folders = (project.folders || []).filter(f => f.relPath && (
    f.relPath === folder || f.relPath.startsWith(folder + "/") || folder.startsWith(f.relPath + "/")
  ));
  const current = folders.find(f => f.relPath === folder);
  const byPath = new Map(folders.map(f => [f.relPath, f]));

  // Only pass document inputs to the native renderer. In particular, HTML
  // snippets must not resolve .env.local secrets or live runtime variables.
  return {
    name: [project.name, current?.name || folder.split("/").pop()].filter(Boolean).join(" / "),
    description: current?.description || "",
    version: project.version,
    activeEnvironment: project.activeEnvironment,
    environments: project.environments?.map(({ id, name, services }) => ({ id, name, services })),
    headers: project.headers,
    query: project.query,
    auth: project.auth,
    // Prefixes are baked into the documented paths below. HTML code generation
    // still uses these folders for inherited services, parameters and auth.
    folders: folders.map(f => ({ ...f, pathPrefix: "" })),
    schemas: schemas.filter(s => required.has(modelId(s))).map(s => ({
      ...s, schemaJson: JSON.stringify(graph.models.get(modelId(s))) ?? s.schemaJson,
    })),
    endpoints: endpoints.map(ep => {
      const parts = ep.folderPath!.split("/");
      const parents = parts.map((_, i) => byPath.get(parts.slice(0, i + 1).join("/")));
      const prefixes = parents.map(p => p?.pathPrefix?.trim().replace(/^\/+|\/+$/g, "")).filter(Boolean);
      const path = ep.path || "";
      const addPrefix = prefixes.length && ["http", "aisse", "ws"].includes(ep.kind || "") && !/^\w+:\/\//i.test(path);
      const def = graph.definitions.get(ep.relPath!)!;
      return {
        ...ep,
        path: addPrefix ? "/" + [...prefixes, path.replace(/^\/+/, "")].join("/") : path,
        bodySchemaJson: JSON.stringify(def.body) ?? ep.bodySchemaJson,
        responseSchemas: Object.fromEntries(def.responses.map(({ code, schema }) =>
          [code, JSON.stringify(schema) ?? ep.responseSchemas?.[code] ?? ""])),
      };
    }),
  };
}
