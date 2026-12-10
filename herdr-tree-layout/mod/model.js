// Pure helpers for the herdr-tree mod: no "herdr" import, so the tests run them under bun.

export const RANK = { blocked: 4, working: 3, done: 2, idle: 1 };
const ROLES = ["root", "project", "worker"];

export function statusOf(t) {
  if (t?.status === "error") return "blocked";
  return RANK[t?.status] ? t.status : "idle";
}

export function rollup(list) {
  return list.reduce((top, s) => (RANK[statusOf(s)] > RANK[top] ? statusOf(s) : top), "idle");
}

const byName = (a, b) => a.name.localeCompare(b.name);

// The tree from herdr's terminals(): { root, projects: [{ name, lead, workers, status }], sessions }
export function buildTree(terminals) {
  const sessions = terminals
    .filter((t) => t?.state === "live" && ROLES.includes(t.labels?.["tree.role"]))
    .map((t) => ({
      address: t.address,
      name: t.labels["tree.name"] ?? t.name ?? t.address,
      role: t.labels["tree.role"],
      project: t.labels["tree.project"] ?? "",
      parent: t.labels["tree.parent"] ?? "",
      // Which harness runs it: agent.harness, unset on a session started before harnesses (Claude Code)
      harness: t.labels["agent.harness"] ?? "claude",
      status: statusOf(t),
      created: t.created_ms ?? 0,
    }));
  const newestFirst = (a, b) => b.created - a.created;
  const root = sessions.filter((s) => s.role === "root").sort(newestFirst)[0] ?? null;
  const names = new Set(sessions.filter((s) => s.role !== "root").map((s) => s.project));
  const projects = [...names].map((name) => {
    const lead = sessions.filter((s) => s.role === "project" && s.project === name).sort(newestFirst)[0] ?? null;
    const workers = sessions.filter((s) => s.role === "worker" && s.project === name).sort(byName);
    return { name, lead, workers, status: rollup([lead, ...workers].filter(Boolean)) };
  }).sort(byName);
  return { root, projects, sessions };
}

export function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

// The commands a rail button runs: show its menu on it, or fold the menu when it already shows it
export function railClick(layout, menu, child) {
  const node = findNode(layout, menu);
  const active = node?.active ?? node?.children?.[0]?.id;
  const select = { name: "layout.select", args: { stack: menu, child } };
  if (node?.hidden) return [select, { name: "layout.show", args: { id: menu } }];
  if (active === child) return [{ name: "layout.hide", args: { id: menu } }];
  return [select];
}

// Open asks, oldest first, skipping anything that is not an ask
export function openAsks(list) {
  return list
    .filter((a) => a && typeof a === "object" && a.id && a.status === "open")
    .sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0));
}

// Agents outside the tree, so they stay reachable from the sidebar
export function otherAgents(agents, tree) {
  const inTree = new Set(tree.sessions.map((s) => s.address));
  return agents.filter((a) => !inTree.has(a.address));
}

// Herdr's "<agent> finished" toast, posted when an agent finishes while nobody is looking
export function isFinishedToast(p) {
  return p?.action?.name === "agent.focus" && / finished$/.test(p?.title ?? "");
}

// The pane `step` (+1 / -1) away from the focused one in `tab`, in panes() order, wrapping; null if none
export function cyclePane(panes, tab, step) {
  const list = (panes ?? []).filter((p) => p?.tab === tab);
  const at = list.findIndex((p) => p.focused);
  if (at >= 0 && list.length < 2) return null;
  if (at < 0) return list.length ? list[step > 0 ? 0 : list.length - 1].pane : null;
  return list[(at + step + list.length) % list.length].pane;
}

// cmd-b: hide the tree menu and the inbox together, or show both when either is hidden; the rail stays
export function toggleSides(layout, ids = ["menu", "inbox"]) {
  const nodes = ids.map((id) => findNode(layout, id)).filter(Boolean);
  const hidden = nodes.filter((n) => n.hidden);
  const [name, list] = hidden.length ? ["layout.show", hidden] : ["layout.hide", nodes];
  return list.map((n) => ({ name, args: { id: n.id } }));
}

// Tree sessions held up by a prompt (workspace trust, a permission dialog, any question), most senior first
export function blockedSessions(tree) {
  const rank = (s) => ROLES.indexOf(s.role);
  return (tree?.sessions ?? [])
    .filter((s) => s.status === "blocked")
    .sort((a, b) => rank(a) - rank(b) || byName(a, b));
}

// The inbox badge: open asks plus blocked sessions, or null when nothing needs the person
export function inboxBadge(asks, blocked) {
  const n = (asks?.length ?? 0) + (blocked?.length ?? 0);
  return n ? String(n) : null;
}

// The sidebar's word for a status
const LABEL = { working: "working", blocked: "blocked", idle: "idle", done: "finished" };
export const statusLabel = (status) => LABEL[status] ?? "idle";

// A coordinator's second line: "3 workers · 1 blocked · 2 working", most urgent first, idle left out
export function projectSummary(p) {
  const workers = p?.workers ?? [];
  if (!workers.length) return "no workers";
  const parts = [`${workers.length} worker${workers.length === 1 ? "" : "s"}`];
  for (const s of ["blocked", "working", "done"]) {
    const n = workers.filter((w) => statusOf(w) === s).length;
    if (n) parts.push(`${n} ${statusLabel(s)}`);
  }
  return parts.join(" · ");
}

// The root to reopen: the newest root record by when it last started, whatever its name; null if none
export function rootRecord(records) {
  const when = (r) => Date.parse(r.started) || 0;
  return (Array.isArray(records) ? records : [])
    .filter((r) => r && typeof r === "object" && r.role === "root" && r.name)
    .reduce((best, r) => (!best || when(r) > when(best) ? r : best), null);
}

// cmd-w: the command that closes `tab`, and the live tree sessions in it the person must confirm first
export function closeTab(tab, panes, terminals) {
  if (!tab) return null;
  const inTab = new Set((panes ?? []).filter((p) => p?.tab === tab && p.terminal).map((p) => p.terminal));
  const sessions = buildTree(terminals ?? []).sessions.filter((s) => inTab.has(s.address)).map((s) => s.name);
  return { command: { name: "tab.close", args: sessions.length ? { id: tab, confirmed: true } : { id: tab } }, sessions };
}

// The sidebar's rows, top to bottom, with the tree guides each one draws to its left. `lines` holds one
// lane per level: "│" passes by, "├" branches off, "└" ends, " " is blank. `stem` drops a line from the
// row's own icon to its first child. Main (or the start row, when there is no root) heads the tree;
// a "gap" row spaces the projects apart and carries main's line through.
export function treeRows(tree, isOpen) {
  const rows = [{ kind: "root", session: tree.root, lines: [], stem: tree.projects.length > 0 }];
  tree.projects.forEach((p, i) => {
    const last = i === tree.projects.length - 1;
    const open = isOpen(p.name);
    rows.push({ kind: "gap", lines: ["│"], stem: false });
    rows.push({ kind: "project", project: p, open, lines: [last ? "└" : "├"], stem: open && p.workers.length > 0 });
    if (!open) return;
    p.workers.forEach((w, j) => rows.push({
      kind: "worker", session: w, project: p, lines: [last ? " " : "│", j === p.workers.length - 1 ? "└" : "├"], stem: false,
    }));
  });
  return rows;
}
