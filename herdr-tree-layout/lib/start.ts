// Plans one `hc run` that starts a Claude session in the tree: its role, parent, model, space and tab.
// Pure: the CLI gathers the live tree, config and records, then runs what this returns.

import { ANSWERED } from "./events";
import { DEFAULT_WORKER_ADVISOR } from "./harness/claude";
import { DEFAULT_HARNESS, HARNESSES, harnessById } from "./harness/registry";
import type { Harness, Model } from "./harness/port";
import { RECEIVED } from "./messages";
import { newest, type Role, type Session } from "./tree";

export type { Model };
export { DEFAULT_WORKER_ADVISOR };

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
  // The harness that runs it (a record from before harnesses has none: Claude Code)
  harness?: string;
  // The Herdr space and tab it was put in, reused on resume while they still exist
  space?: string;
  tab?: string;
  // When it last started or resumed (written by the CLI)
  started?: string;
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
  // The harness a new session of each role runs on (config `harness`): Claude Code unless given. A
  // resumed session keeps its record's.
  roleHarness?: { [role in Role]?: string };
  // The harness by id, for tests that stand one in
  harnesses?: { [id: string]: Harness };
  caller: Caller | null;
  live: Session[];
  liveNames: string[];
  // Herdr spaces and tabs that still hold a live terminal (any, not only tree sessions)
  liveSpaces?: string[];
  liveTabs?: string[];
  models: { [role in Role]: Model };
  prompts: { [role in Role]: string };
  records: { [name: string]: Record };
  cli: string;
  home: string;
  stateHome?: string;
  // Where per-session files go (the state folder), and plugin folders to load (config `pluginDirs`)
  stateDir?: string;
  // Whether the session's events polyfill already watches these events (lib/watches.ts), by its
  // MCP_EVENTS_STATE folder and working folder
  isWatching?: (state: string, cwd: string, events: string[]) => boolean;
  // Whether a resumed session's history is only in a harness's shared store (see LaunchSpec.shared)
  isShared?: (sid: string) => boolean;
  pluginDirs?: string[];
  // Where new projects get their folder when started without --cwd (config `projectsRoot`)
  projectsRoot?: string;
  // The advisor workers consult (config `workerAdvisor`): unset means DEFAULT_WORKER_ADVISOR, and a
  // falsy value or "off" turns it off
  workerAdvisor?: string | null | false;
  newId: (kind: "sp" | "tb", key: string) => string;
  uuid: () => string;
}

export interface Plan {
  hc: string[];
  files: { path: string; content: string }[];
  links?: { path: string; target: string }[];
  // Folders to create before the session starts
  dirs: string[];
  record: Record;
  renames: { command: string; args: { id: string; name: string } }[];
  // The advisor model it consults, if any, and what the person should know, such as an advisor left off
  advisor?: string;
  notes: string[];
}

export const DEFAULT_PROJECTS_ROOT = "~/projects";

export const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function renderRole(template: string, vars: { [key: string]: string }): string {
  return template.replace(/\{\{(\w+)\}\}/g, (all, key) => (key in vars ? vars[key] : all));
}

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

// What reaches a session arrives as MCP events from its own herdr-tree MCP server (lib/mcp.ts): Main and
// coordinators hear the person's answers (ask.answered) and messages (message.received); a worker, only
// messages. How a harness subscribes to them is its adapter's business.
const eventsOf = (role: Role) => (role === "worker" ? [RECEIVED] : [ANSWERED, RECEIVED]);

// The server learns whose it is from its args, never its env: the Claude Code events polyfill
// redacts every env value of a stdio server as a secret (AgentPolyfill c7c888b,
// claude-code/src/helper.ts:302), and would blank "main", "rokid" or "project" wherever they appear in
// an event. It redacts no args.
const serverOf = (name: string, ctx: StartContext, who: { role: Role; project: string; parent: string }) => ({
  command: ctx.cli,
  args: ["mcp", "--name", name, "--role", who.role, "--project", who.project, "--parent", who.parent, "--home", ctx.stateDir!],
});

// `start <role> [name]`: resume the named session when it has a record and a transcript, and a root
// start with no record of its own resumes the newest root record. `fresh` (--new) starts a new one.
export function resolveStart(
  req: { role: Role; name?: string; fresh?: boolean },
  records: { [name: string]: Record },
  hasTranscript: (sid: string) => boolean,
): { name: string; resume: boolean } {
  const fallback = req.name ?? (req.role === "root" ? "main" : "");
  if (req.fresh) return { name: fallback, resume: false };
  const when = (r: Record) => Date.parse(r.started ?? "") || 0;
  const own = req.name ? records[req.name] : undefined;
  const newestRoot = Object.values(records).filter((r) => r?.role === "root").sort((a, b) => when(b) - when(a))[0];
  const record = own ?? (req.role === "root" ? newestRoot : undefined);
  if (!record) return { name: fallback, resume: false };
  if (record.role !== req.role) {
    throw new Error(`${record.name} is a ${record.role}, not a ${req.role}: pick another name, or --new to replace it.`);
  }
  return hasTranscript(record.sid) ? { name: record.name, resume: true } : { name: fallback, resume: false };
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
  const harnessId = record ? record.harness ?? DEFAULT_HARNESS : ctx.roleHarness?.[role] ?? DEFAULT_HARNESS;
  const harness = (ctx.harnesses ?? HARNESSES)[harnessId] ?? harnessById(harnessId);
  // A new project without --cwd gets <projectsRoot>/<project>, created if missing
  const own = !record && !req.cwd && role === "project";
  const root = (ctx.projectsRoot ?? DEFAULT_PROJECTS_ROOT).replace(/^~(?=\/|$)/, ctx.home).replace(/\/+$/, "");
  const cwd = record?.cwd ?? req.cwd ?? (own ? `${root}/${project}` : ctx.home);
  const sid = record?.sid ?? harness.newSessionId(ctx.uuid);

  // A project's sessions share a space; each session gets a tab of its own
  // A resumed session goes back to its recorded space (and tab) while they still hold terminals
  const kin = role === "root" ? null : ctx.live.find((s) => s.project === project && s.space);
  const home = record?.space && ctx.liveSpaces?.includes(record.space) ? record.space : null;
  const space = home ?? kin?.space ?? ctx.newId("sp", project);
  const tab = home && record?.tab && ctx.liveTabs?.includes(record.tab) ? record.tab : ctx.newId("tb", name);
  const renames = [
    ...(home || kin ? [] : [{ command: "space.rename", args: { id: space, name: project } }]),
    { command: "tab.rename", args: { id: tab, name } },
  ];

  const labels = {
    "tree.role": role, "tree.name": name, "tree.project": project, "tree.parent": parent,
    "agent.sid": sid, "agent.harness": harness.id, "herdr.space": space, "herdr.tab": tab,
  };
  const env = {
    TREE_NAME: name, TREE_ROLE: role, TREE_PROJECT: project, TREE_PARENT: parent,
    ...(ctx.stateHome ? { HERDR_TREE_HOME: ctx.stateHome } : {}),
  };
  const model = ctx.models[role];
  if (!ctx.stateDir) throw new Error("A session needs the state folder for its MCP server.");
  const { advisor, notes } = role === "worker" ? harness.advisor(ctx.workerAdvisor, model.model) : { notes: [] as string[] };
  const launch = harness.launch({
    name, role, project, parent, cwd, model, sid, resume: Boolean(record), cli: ctx.cli, advisor, brief: req.brief,
    prompt: renderRole(ctx.prompts[role], { name, role, project, parent, cli: ctx.cli }),
    events: eventsOf(role), server: serverOf(name, ctx, { role, project, parent }), stateDir: ctx.stateDir,
    pluginDirs: ctx.pluginDirs ?? [], isWatching: ctx.isWatching, shared: Boolean(record && ctx.isShared?.(sid)),
  });
  const hc = [
    "run", "--bg", "--json", "--no-parent", "--no-notify", "--keep", "--name", name, "--cwd", cwd,
    ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
    "--", "env", ...Object.entries({ ...env, ...launch.env }).map(([k, v]) => `${k}=${v}`), ...launch.argv,
  ];
  return { hc, files: launch.files, ...(launch.links?.length ? { links: launch.links } : {}), dirs: own ? [cwd] : [], record: { name, role, project, cwd, sid, harness: harness.id, space, tab }, renames, advisor, notes };
}

// A record as the CLI writes it: the plan's record and when it started
export function recordFile(record: Record, now: Date): string {
  return `${JSON.stringify({ ...record, started: now.toISOString() }, null, 2)}\n`;
}
