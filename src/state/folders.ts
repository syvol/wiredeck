import type { EndpointDoc, FolderDoc } from "wiredeck-native";

export function endpointsInFolder(endpoints: EndpointDoc[], folder: string) {
  const prefix = folder + "/";
  return endpoints.filter((ep) => ep.folderPath === folder || ep.folderPath?.startsWith(prefix));
}

export function parentFolderPathOf(folderPath: string): string {
  const clean = folderPath.replace(/^\/+|\/+$/g, "");
  const idx = clean.lastIndexOf("/");
  return idx > 0 ? clean.slice(0, idx) : "";
}

export function hasSelectedAncestor(path: string, roots: Set<string>) {
  for (let dir = parentFolderPathOf(path); dir; dir = parentFolderPathOf(dir)) {
    if (roots.has(dir)) return true;
  }
  return false;
}

export interface FolderNode {
  path: string;
  name: string;
  order: number;
  children: FolderNode[];
  endpoints: EndpointDoc[];
  // Includes descendants even when the row is collapsed.
  endpointPaths: string[];
}

/** Match the sidebar order and keep folders that have no endpoints or metadata. */
export function buildFolderTree(
  folders: FolderDoc[], endpoints: EndpointDoc[], scope = "", includeFolder = (_path: string) => true,
) {
  const nodes = new Map<string, FolderNode>();
  const metadata = new Map(folders.map((folder) => [folder.relPath, folder]));
  const ensure = (path: string): FolderNode => {
    const existing = nodes.get(path);
    if (existing) return existing;
    const info = metadata.get(path);
    const node: FolderNode = {
      path,
      name: info?.name || (path === "mcp" ? "MCP Servers" : path.split("/").pop() || path),
      order: info?.order ?? (path === "mcp" ? 999 : 500),
      children: [],
      endpoints: [],
      endpointPaths: [],
    };
    nodes.set(path, node);
    if (path !== scope) {
      const parent = parentFolderPathOf(path);
      ensure(!scope && parent === "collections" ? "" : parent).children.push(node);
    }
    return node;
  };
  const root = ensure(scope);
  for (const folder of folders) {
    const path = folder.relPath;
    if (path && path !== "collections" && (!scope || path.startsWith(scope + "/")) && includeFolder(path)) {
      ensure(path);
    }
  }
  for (const ep of endpoints) {
    const path = ep.folderPath || (ep.kind === "mcp" ? "mcp" : "collections");
    if (scope && path !== scope && !path.startsWith(scope + "/")) continue;
    const parent = !scope && path === "collections" ? root : ensure(path);
    parent.endpoints.push(ep);
  }
  function index(node: FolderNode) {
    node.children.sort((a, b) => a.order - b.order || a.path.localeCompare(b.path));
    for (const child of node.children) {
      index(child);
      for (const path of child.endpointPaths) node.endpointPaths.push(path);
    }
    for (const ep of node.endpoints) if (ep.relPath) node.endpointPaths.push(ep.relPath);
  }
  index(root);
  nodes.delete(scope);
  return { root, nodes };
}

export type FolderRow =
  | { key: string; depth: number; folder: FolderNode; endpoint?: never }
  | { key: string; depth: number; endpoint: EndpointDoc; folder?: never };

export function folderRows(root: FolderNode, collapsed: Set<string>, foldersOnly: boolean, emptyOnly: boolean) {
  const rows: FolderRow[] = [];
  function visit(node: FolderNode, depth: number) {
    for (const folder of node.children) {
      if (foldersOnly && !folder.path.startsWith("collections/")) continue;
      // An empty subtree can be nested under a non-empty parent.
      if (emptyOnly && folder.endpointPaths.length) {
        visit(folder, depth);
        continue;
      }
      rows.push({ key: "folder:" + folder.path, depth, folder });
      if (!collapsed.has(folder.path)) visit(folder, depth + 1);
    }
    if (!foldersOnly) {
      for (const endpoint of node.endpoints) {
        rows.push({ key: "ep:" + endpoint.relPath, depth, endpoint });
      }
    }
  }
  visit(root, 0);
  return rows;
}
