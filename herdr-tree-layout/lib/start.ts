// Plans one `hc run` that starts a Claude session in the tree: its role, parent, model, space and tab.
// Pure: the CLI gathers the live tree, config and records, then runs what this returns.

import { ANSWERED } from "./events";
import { claude, DEFAULT_WORKER_ADVISOR } from "./harness/claude";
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
  // The harness that runs the session: Claude Code unless given
  harness?: Harness;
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

// What reaches a session arrives as MCP events: the session gets its own herdr-tree MCP server
// (lib/mcp.ts), and the AgentPolyfill mcp-events plugin, from `pluginDirs` or installed, is its
// Events client. The plugin reads servers from MCP_EVENTS_CONFIG, not --mcp-config, so one file serves
// both. Main and coordinators hear the person's answers (ask.answered) and messages (message.received);
// a worker, only messages.
//
// The polyfill subscribes only when Claude calls its watch_event tool, hence the line in the prompt.
// Once Claude Code supports Events natively it subscribes by itself: drop the prompt line, the
// MCP_EVENTS_* variables and the plugin, and keep the server.
// What a session needs to keep receiving them: a stopped watch is not re-made blindly. herdr-tree
// itself changes the server's command now and then, which the polyfill reports as the server pointing
// somewhere else; the session re-watches only once its own config still runs the local herdr-tree as itself.
const eventsOf = (role: Role) => (role === "worker" ? [RECEIVED] : [ANSWERED, RECEIVED]);

const KEEP = (config: string, cli: string, name: string, events: string[]) =>
  `While a watch is not running you do NOT receive ${events.includes(ANSWERED) ? "answers or messages" : "messages"}` +
  `${events.includes(ANSWERED) ? ": check `herdr-tree asks --all` for answers" : ""}. ` +
  `If mcp-events says a herdr-tree watch stopped because the server changed, read ${config}: ` +
  `if it still runs ${cli} with \`mcp\` and \`--name ${name}\`, unwatch_event the stopped watch and watch that event again; ` +
  `if not, ${events.includes(ANSWERED) ? "raise an ask instead of watching" : "carry on without watching"}.`;

const names = (events: string[]) => events.map((e) => `herdr-tree's ${e} event`).join(" and ");

const WATCH = (events: string[], keep: string) =>
  `\n\nWhat reaches you arrives as MCP events from the herdr-tree server: ${events.includes(ANSWERED) ? "the person's answers to your inbox asks (ask.answered), and " : ""}messages from your parent and children (message.received). ` +
  `At the start of the session, before anything else, call watch_event once for ${names(events)}. ` +
  `When an event wakes you, read it with get_event. ${keep}`;

// The first turn of a session resumed, or started without a brief, that does not watch yet: a saved
// watch resumes by itself when the session starts, and a second watch_event would add a duplicate
const WATCH_NOW = (events: string[], keep: string) =>
  `Check list_watches for a watch on ${names(events)}. For each one without a watch, call watch_event for it, once. ` +
  `${keep} Then wait: do nothing more until an event arrives.`;

// The server learns whose it is from its args, never its env: the polyfill redacts every env value of
// a stdio server as a secret (AgentPolyfill c7c888b, claude-code/src/helper.ts:302), and would blank
// "main", "rokid" or "project" wherever they appear in an event. It redacts no args.
function eventsLaunch(name: string, ctx: StartContext, who: { role: Role; project: string; parent: string }) {
  if (!ctx.stateDir) throw new Error("A session needs the state folder for its MCP server.");
  const config = `${ctx.stateDir}/mcp/${name}.json`;
  const events = eventsOf(who.role);
  const server = {
    command: ctx.cli,
    args: ["mcp", "--name", name, "--role", who.role, "--project", who.project, "--parent", who.parent, "--home", ctx.stateDir],
  };
  const state = `${ctx.stateDir}/mcp-events/${name}`;
  const keep = KEEP(config, ctx.cli, name, events);
  return {
    isWatching: (cwd: string) => ctx.isWatching?.(state, cwd, events) ?? false,
    files: [{ path: config, content: `${JSON.stringify({ mcpServers: { "herdr-tree": server } }, null, 2)}\n` }],
    args: ["--mcp-config", config, ...(ctx.pluginDirs ?? []).flatMap((d) => ["--plugin-dir", d])],
    env: {
      MCP_EVENTS_CONFIG: config, MCP_EVENTS_SERVERS: "herdr-tree",
      MCP_EVENTS_STATE: state,
      // Events wake the session at once and are never throttled. In AgentPolyfill c7c888b, 0 turns
      // off the per-watch gap and the hourly cap (core/src/wake.ts:14-15, 39-44, 169), and the batch
      // wait is a plain timeout of BATCH_MS (claude-code/src/helper.ts:101, 139-146)
      MCP_EVENTS_WAKE_GAP_S: "0", MCP_EVENTS_WAKES_PER_HOUR: "0", MCP_EVENTS_BATCH_MS: "0",
    },
    prompt: WATCH(events, keep),
    first: WATCH_NOW(events, keep),
  };
}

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
  // A new project without --cwd gets <projectsRoot>/<project>, created if missing
  const own = !record && !req.cwd && role === "project";
  const root = (ctx.projectsRoot ?? DEFAULT_PROJECTS_ROOT).replace(/^~(?=\/|$)/, ctx.home).replace(/\/+$/, "");
  const cwd = record?.cwd ?? req.cwd ?? (own ? `${root}/${project}` : ctx.home);
  const sid = record?.sid ?? ctx.uuid();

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

  const harness = ctx.harness ?? claude;
  const labels = {
    "tree.role": role, "tree.name": name, "tree.project": project, "tree.parent": parent,
    [harness.sidLabel]: sid, "herdr.space": space, "herdr.tab": tab,
  };
  const env = {
    TREE_NAME: name, TREE_ROLE: role, TREE_PROJECT: project, TREE_PARENT: parent,
    ...(ctx.stateHome ? { HERDR_TREE_HOME: ctx.stateHome } : {}),
  };
  const model = ctx.models[role];
  const events = eventsLaunch(name, ctx, { role, project, parent });
  const prompt = renderRole(ctx.prompts[role], { name, role, project, parent, cli: ctx.cli }) + events.prompt;
  const { advisor, notes } = role === "worker" ? harness.advisor(ctx.workerAdvisor, model.model) : { notes: [] as string[] };
  const argv = harness.launch({
    name, role, model, sid, resume: Boolean(record), prompt, cli: ctx.cli, advisor, extraArgs: events.args,
    firstPrompt: req.brief || (events.isWatching(cwd) ? undefined : events.first),
  });
  const hc = [
    "run", "--bg", "--json", "--no-parent", "--no-notify", "--keep", "--name", name, "--cwd", cwd,
    ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
    "--", "env", ...Object.entries({ ...env, ...events.env }).map(([k, v]) => `${k}=${v}`), ...argv,
  ];
  return { hc, files: events.files, dirs: own ? [cwd] : [], record: { name, role, project, cwd, sid, space, tab }, renames, advisor, notes };
}

// A record as the CLI writes it: the plan's record and when it started
export function recordFile(record: Record, now: Date): string {
  return `${JSON.stringify({ ...record, started: now.toISOString() }, null, 2)}\n`;
}
