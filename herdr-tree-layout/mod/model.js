// Pure helpers for the herdr-tree mod: no "herdr" import, so the tests run them under bun.

export const RANK = { blocked: 4, working: 3, done: 2, idle: 1 };

export function statusOf(t) {
  return "idle";
}

export function rollup(list) {
  return "idle";
}

// The tree from herdr's terminals(): { root, projects: [{ name, lead, workers, status }], sessions }
export function buildTree(terminals) {
  return { root: null, projects: [], sessions: [] };
}

export function findNode(node, id) {
  return null;
}

// The commands a rail button runs: show its menu on it, or fold the menu when it already shows it
export function railClick(layout, menu, child) {
  return [];
}

// Open asks, oldest first, skipping anything that is not an ask
export function openAsks(list) {
  return [];
}

// Agents outside the tree, so they stay reachable from the sidebar
export function otherAgents(agents, tree) {
  return [];
}
