//! Recursive split-pane layout model for Wiredeck Workbench (modeled after Beacon).
//! Tab contents live in Workspace.openTabs so moving or splitting tabs across panes
//! preserves request state, drafts, results, and active stream sessions cleanly.

export type SplitDirection = "left" | "right" | "up" | "down";

export interface EditorPane {
  id: number;
  tabIds: string[];
  activeTabId: string;
}

export type LayoutNode =
  | { kind: "pane"; pane: EditorPane }
  | {
      kind: "split";
      id: number;
      axis: "horizontal" | "vertical";
      first: LayoutNode;
      second: LayoutNode;
    };

export interface PaneLayoutState {
  root: LayoutNode;
  focusedPaneId: number;
  nextId: number;
}

export function createInitialLayout(): PaneLayoutState {
  return {
    root: { kind: "pane", pane: { id: 0, tabIds: [], activeTabId: "" } },
    focusedPaneId: 0,
    nextId: 1,
  };
}

/** Normalized coordinates [0, 1]: outer 22% edges split in that direction; center merges. */
export function splitAt(normX: number, normY: number): SplitDirection | null {
  const candidates: [number, SplitDirection][] = [
    [normX, "left"],
    [1 - normX, "right"],
    [normY, "up"],
    [1 - normY, "down"],
  ];
  let best: [number, SplitDirection] | null = null;
  for (const item of candidates) {
    if (item[0] < 0.22 && (!best || item[0] < best[0])) {
      best = item;
    }
  }
  return best ? best[1] : null;
}

export function listPanes(node: LayoutNode): EditorPane[] {
  if (node.kind === "pane") return [node.pane];
  return [...listPanes(node.first), ...listPanes(node.second)];
}

export function findPane(node: LayoutNode, paneId: number): EditorPane | null {
  if (node.kind === "pane") return node.pane.id === paneId ? node.pane : null;
  return findPane(node.first, paneId) ?? findPane(node.second, paneId);
}

export function ownerPaneIdOfTab(node: LayoutNode, tabId: string): number | null {
  if (node.kind === "pane") return node.pane.tabIds.includes(tabId) ? node.pane.id : null;
  return ownerPaneIdOfTab(node.first, tabId) ?? ownerPaneIdOfTab(node.second, tabId);
}

/** Top-rightmost pane ID — hosts the single EnvironmentSwitcher in the workbench header. */
export function topRightPaneId(node: LayoutNode): number {
  if (node.kind === "pane") return node.pane.id;
  return node.axis === "horizontal"
    ? topRightPaneId(node.second)
    : topRightPaneId(node.first);
}

function mapPanes(node: LayoutNode, fn: (pane: EditorPane) => EditorPane): LayoutNode {
  if (node.kind === "pane") {
    return { kind: "pane", pane: fn(node.pane) };
  }
  return {
    ...node,
    first: mapPanes(node.first, fn),
    second: mapPanes(node.second, fn),
  };
}

function collapseNode(node: LayoutNode): LayoutNode | null {
  if (node.kind === "pane") {
    return node.pane.tabIds.length > 0 ? node : null;
  }
  const first = collapseNode(node.first);
  const second = collapseNode(node.second);
  if (first && second) {
    return { ...node, first, second };
  }
  return first ?? second ?? null;
}

export function collapseEmptyPanes(node: LayoutNode, fallbackPaneId = 0): LayoutNode {
  return (
    collapseNode(node) ?? {
      kind: "pane",
      pane: { id: fallbackPaneId, tabIds: [], activeTabId: "" },
    }
  );
}

function removeTabFromNode(node: LayoutNode, tabId: string): LayoutNode {
  return mapPanes(node, (pane) => {
    const idx = pane.tabIds.indexOf(tabId);
    if (idx < 0) return pane;
    const nextTabs = pane.tabIds.filter((id) => id !== tabId);
    let nextActive = pane.activeTabId;
    if (nextActive === tabId || !nextTabs.includes(nextActive)) {
      nextActive = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? "";
    }
    return { ...pane, tabIds: nextTabs, activeTabId: nextActive };
  });
}

function replacePaneNode(
  node: LayoutNode,
  targetPaneId: number,
  replacement: (pane: EditorPane) => LayoutNode,
): LayoutNode {
  if (node.kind === "pane") {
    return node.pane.id === targetPaneId ? replacement(node.pane) : node;
  }
  return {
    ...node,
    first: replacePaneNode(node.first, targetPaneId, replacement),
    second: replacePaneNode(node.second, targetPaneId, replacement),
  };
}

export function syncLayoutWithTabIds(
  state: PaneLayoutState,
  validTabIds: string[],
  activeTabId: string,
): PaneLayoutState {
  const validSet = new Set(validTabIds);
  const seen = new Set<string>();

  // 1. Prune stale/duplicate tab IDs per pane and keep each pane's activeTabId valid.
  let root = mapPanes(state.root, (pane) => {
    const prevActiveIdx = pane.tabIds.indexOf(pane.activeTabId);
    const nextTabs: string[] = [];
    for (const id of pane.tabIds) {
      if (validSet.has(id) && !seen.has(id)) {
        seen.add(id);
        nextTabs.push(id);
      }
    }
    let nextActive = pane.activeTabId;
    if (!nextTabs.includes(nextActive)) {
      const idx = prevActiveIdx >= 0 ? Math.min(prevActiveIdx, nextTabs.length - 1) : nextTabs.length - 1;
      nextActive = nextTabs[idx] ?? "";
    }
    return { ...pane, tabIds: nextTabs, activeTabId: nextActive };
  });

  // 2. Collapse empty split branches.
  root = collapseEmptyPanes(root, state.focusedPaneId);

  // 3. Ensure focusedPaneId exists.
  const panesAfterCollapse = listPanes(root);
  let focusedPaneId = panesAfterCollapse.some((p) => p.id === state.focusedPaneId)
    ? state.focusedPaneId
    : panesAfterCollapse[0].id;

  // 4. Append any newly created tabs into the focused pane.
  const missing = validTabIds.filter((id) => !seen.has(id));
  if (missing.length > 0) {
    root = mapPanes(root, (pane) => {
      if (pane.id !== focusedPaneId) return pane;
      const nextTabs = [...pane.tabIds, ...missing];
      let nextActive = pane.activeTabId;
      if (!nextActive || !nextTabs.includes(nextActive) || missing.includes(activeTabId)) {
        nextActive = missing.includes(activeTabId) ? activeTabId : nextTabs[nextTabs.length - 1] ?? "";
      }
      return { ...pane, tabIds: nextTabs, activeTabId: nextActive };
    });
  }

  // 5. Align pane activeTabId & focusedPaneId with activeTabId if it exists in the layout.
  if (activeTabId) {
    const ownerId = ownerPaneIdOfTab(root, activeTabId);
    if (ownerId !== null) {
      focusedPaneId = ownerId;
      root = mapPanes(root, (pane) =>
        pane.id === ownerId && pane.activeTabId !== activeTabId
          ? { ...pane, activeTabId }
          : pane,
      );
    }
  }

  return {
    root,
    focusedPaneId,
    nextId: Math.max(state.nextId, focusedPaneId + 1),
  };
}

export function insertTabIntoPane(
  state: PaneLayoutState,
  tabId: string,
  paneId: number,
  pos?: { afterTabId?: string; beforeTabId?: string },
): PaneLayoutState {
  if (!findPane(state.root, paneId)) return state;
  let root = removeTabFromNode(state.root, tabId);
  root = mapPanes(root, (pane) => {
    if (pane.id !== paneId) return pane;
    const nextTabs = [...pane.tabIds];
    if (pos?.afterTabId) {
      const idx = nextTabs.indexOf(pos.afterTabId);
      if (idx >= 0) nextTabs.splice(idx + 1, 0, tabId);
      else nextTabs.push(tabId);
    } else if (pos?.beforeTabId) {
      const idx = nextTabs.indexOf(pos.beforeTabId);
      if (idx >= 0) nextTabs.splice(idx, 0, tabId);
      else nextTabs.push(tabId);
    } else {
      nextTabs.push(tabId);
    }
    return { ...pane, tabIds: nextTabs, activeTabId: tabId };
  });
  root = collapseEmptyPanes(root, paneId);
  const resolvedFocus = findPane(root, paneId) ? paneId : listPanes(root)[0].id;
  return {
    ...state,
    root,
    focusedPaneId: resolvedFocus,
  };
}

export function splitPaneWithNewTab(
  state: PaneLayoutState,
  sourcePaneId: number,
  newTabId: string,
  direction: SplitDirection,
): PaneLayoutState {
  if (!findPane(state.root, sourcePaneId)) return state;
  const cleaned = removeTabFromNode(state.root, newTabId);
  const newPaneId = state.nextId;
  const splitId = state.nextId + 1;
  const newPaneNode: LayoutNode = {
    kind: "pane",
    pane: { id: newPaneId, tabIds: [newTabId], activeTabId: newTabId },
  };
  const axis: "horizontal" | "vertical" =
    direction === "left" || direction === "right" ? "horizontal" : "vertical";
  const before = direction === "left" || direction === "up";
  let root = replacePaneNode(cleaned, sourcePaneId, (pane) => {
    const oldNode: LayoutNode = { kind: "pane", pane };
    return {
      kind: "split",
      id: splitId,
      axis,
      first: before ? newPaneNode : oldNode,
      second: before ? oldNode : newPaneNode,
    };
  });
  root = collapseEmptyPanes(root, newPaneId);
  const resolvedFocus = findPane(root, newPaneId) ? newPaneId : listPanes(root)[0].id;
  return {
    root,
    focusedPaneId: resolvedFocus,
    nextId: state.nextId + 2,
  };
}

export function moveTabInLayout(
  state: PaneLayoutState,
  tabId: string,
  targetPaneId: number,
  options?: { beforeTabId?: string | null; split?: SplitDirection | null },
): PaneLayoutState {
  const targetPane = findPane(state.root, targetPaneId);
  const sourcePaneId = ownerPaneIdOfTab(state.root, tabId);
  if (!targetPane || sourcePaneId === null) return state;

  if (options?.split) {
    if (sourcePaneId === targetPaneId && targetPane.tabIds.length <= 1) {
      return state;
    }
    return splitPaneWithNewTab(state, targetPaneId, tabId, options.split);
  }

  return insertTabIntoPane(state, tabId, targetPaneId, {
    beforeTabId: options?.beforeTabId ?? undefined,
  });
}

export function replaceTabIdsInLayout(
  state: PaneLayoutState,
  moved: Map<string, string>,
): PaneLayoutState {
  if (moved.size === 0) return state;
  const root = mapPanes(state.root, (pane) => ({
    ...pane,
    tabIds: pane.tabIds.map((id) => moved.get(id) ?? id),
    activeTabId: moved.get(pane.activeTabId) ?? pane.activeTabId,
  }));
  return { ...state, root };
}

export function collapseAllSplitsToSinglePane(
  state: PaneLayoutState,
  activeTabId: string,
): PaneLayoutState {
  const panes = listPanes(state.root);
  const tabIds: string[] = [];
  const seen = new Set<string>();
  for (const pane of panes) {
    for (const id of pane.tabIds) {
      if (!seen.has(id)) {
        seen.add(id);
        tabIds.push(id);
      }
    }
  }
  const active = tabIds.includes(activeTabId) ? activeTabId : tabIds[0] ?? "";
  return {
    root: { kind: "pane", pane: { id: 0, tabIds, activeTabId: active } },
    focusedPaneId: 0,
    nextId: Math.max(state.nextId, 1),
  };
}
