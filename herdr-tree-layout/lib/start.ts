// Plans one `hc run` that starts a Claude session in the tree: its role, parent, model, space and tab.
// Pure: the CLI gathers the live tree, config and records, then runs what this returns.

import { newest, type Role, type Session } from "./tree";

export interface Model {
  model: string;
  effort: string;
  permissionMode: string;
}

export interface Caller {
  name: string;
  role: Role;
  project: string;
}

export interface Record {
  name: string;
  role: Role;
  project: string;
  cwd: string;
  sid: string;
}

export interface StartRequest {
  role?: Role;
  name: string;
  project?: string;
  cwd?: string;
  brief?: string;
  resume?: boolean;
}

export interface StartContext {
  caller: Caller | null;
  live: Session[];
  liveNames: string[];
  models: { [role in Role]: Model };
  prompts: { [role in Role]: string };
  records: { [name: string]: Record };
  cli: string;
  home: string;
  stateHome?: string;
  // How answers reach the session (config `delivery`); hc-send, the default, adds nothing to the launch
  delivery?: string;
  // Where per-session files go (the state folder), and plugin folders to load (config `pluginDirs`)
  stateDir?: string;
  pluginDirs?: string[];
  newId: (kind: "sp" | "tb", key: string) => string;
  uuid: () => string;
}

export interface Plan {
  hc: string[];
  files: { path: string; content: string }[];
  record: Record;
  renames: { command: string; args: { id: string; name: string } }[];
}

export const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function renderRole(template: string, vars: { [key: string]: string }): string {
  return template.replace(/\{\{(\w+)\}\}/g, (all, key) => (key in vars ? vars[key] : all));
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// Who may start what, so a session's parent is always the one that started it: the person starts
// main; main starts coordinators; a coordinator starts workers in its own project; workers start none.
function parentOf(role: Role, project: string, ctx: StartContext): string {
  const { caller, live } = ctx;
  if (caller?.role === "worker") throw new Error(`Workers don't start sessions: ask ${caller.name}'s coordinator to.`);
  if (role === "root") {
    if (caller) throw new Error("Only the person starts main, the root.");
    const root = newest(live, "root");
    if (root) throw new Error(`${root.name} is already the root.`);
    return "";
  }
  if (role === "project") {
    if (caller?.role === "project") throw new Error("Coordinators start workers, not other coordinators: ask main.");
    const lead = newest(live, "project", project);
    if (lead) throw new Error(`${lead.name} already coordinates ${project}: message it instead.`);
    if (caller?.role === "root") return caller.name;
    const root = newest(live, "root");
    if (!root) throw new Error("No root is running: start main first (herdr-tree start root).");
    return root.name;
  }
  if (caller?.role === "root") throw new Error("Main starts project coordinators, which start workers: message the coordinator.");
  if (caller?.role === "project") {
    if (project !== caller.project) throw new Error(`${caller.name} starts workers only in ${caller.project}.`);
    return caller.name;
  }
  const lead = newest(live, "project", project);
  if (!lead) throw new Error(`No coordinator is running for ${project}: start one first.`);
  return lead.name;
}

export function plan(req: StartRequest, ctx: StartContext): Plan {
  const record = req.resume ? ctx.records[req.name] : null;
  if (req.resume && !record) throw new Error(`No record of ${req.name}: it was never started with herdr-tree.`);
  const name = req.name;
  const role = record?.role ?? req.role;
  if (!role) throw new Error("Give a role: root, project or worker.");
  if (!NAME.test(name)) throw new Error(`${name}: names take lowercase letters, digits and dashes, up to 32.`);
  if (ctx.liveNames.includes(name)) throw new Error(`${name} is already running.`);

  const project = record?.project ?? (role === "root" ? "main" : role === "project" ? req.project ?? name : req.project ?? ctx.caller?.project);
  if (!project) throw new Error("Give the worker's project: --project <name>.");
  if (!NAME.test(project)) throw new Error(`${project}: project names take lowercase letters, digits and dashes.`);
  const parent = parentOf(role, project, ctx);
  const cwd = record?.cwd ?? req.cwd ?? ctx.home;
  const sid = record?.sid ?? ctx.uuid();

  // A project's sessions share a space; each session gets a tab of its own
  const kin = role === "root" ? null : ctx.live.find((s) => s.project === project && s.space);
  const space = kin?.space ?? ctx.newId("sp", project);
  const tab = ctx.newId("tb", name);
  const renames = [
    ...(kin ? [] : [{ command: "space.rename", args: { id: space, name: project } }]),
    { command: "tab.rename", args: { id: tab, name } },
  ];

  const labels = {
    "tree.role": role, "tree.name": name, "tree.project": project, "tree.parent": parent,
    "claude.sid": sid, "herdr.space": space, "herdr.tab": tab,
  };
  const env = {
    TREE_NAME: name, TREE_ROLE: role, TREE_PROJECT: project, TREE_PARENT: parent,
    ...(ctx.stateHome ? { HERDR_TREE_HOME: ctx.stateHome } : {}),
  };
  const model = ctx.models[role];
  const prompt = renderRole(ctx.prompts[role], { name, role, project, parent, cli: ctx.cli });
  const settings = { hooks: { PreToolUse: [{ matcher: "SendMessage", hooks: [{ type: "command", command: `${quote(ctx.cli)} guard` }] }] } };
  const claude = [
    "claude", "--name", name, "--model", model.model, "--effort", model.effort, "--permission-mode", model.permissionMode,
    ...(record ? ["--resume", sid] : ["--session-id", sid]),
    "--append-system-prompt", prompt,
    "--settings", JSON.stringify(settings),
    ...(req.brief && !record ? [req.brief] : []),
  ];
  const hc = [
    "run", "--bg", "--json", "--no-parent", "--no-notify", "--keep", "--name", name, "--cwd", cwd,
    ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
    "--", "env", ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ...claude,
  ];
  return { hc, files: [], record: { name, role, project, cwd, sid }, renames };
}
