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
  // How answers reach the session (config `delivery`); hc-send, the default, adds nothing to the launch
  delivery?: string;
  // Where per-session files go (the state folder), and plugin folders to load (config `pluginDirs`)
  stateDir?: string;
  // Whether the session's events polyfill already watches ask.answered (lib/watches.ts), by its
  // MCP_EVENTS_STATE folder and working folder
  isWatching?: (state: string, cwd: string) => boolean;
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

export const DEFAULT_WORKER_ADVISOR = "opus";

// Claude Code's advisor tool (what `/advisor opus` turns on) as the advisorModel setting, which
// Claude Code reads at launch from the merged settings, --settings included (2.1.337: `Vn=s??yes()`,
// where yes() reads `advisorModel` from vt()). `/advisor` itself would write it to the user's own
// settings, for every session. The advisor must be at least as capable as the main model, or Claude
// Code leaves it off; the families it ranks are checked here too, so the launch can say so.
const FAMILIES = ["haiku", "sonnet", "opus", "fable"];
const rank = (model: string) => FAMILIES.findIndex((f) => model.toLowerCase().includes(f));

function workerAdvisor(ctx: StartContext, model: string): { advisor?: string; notes: string[] } {
  const advisor = ctx.workerAdvisor === undefined ? DEFAULT_WORKER_ADVISOR : ctx.workerAdvisor;
  if (!advisor || advisor === "off") return { notes: [] };
  const [a, m] = [rank(advisor), rank(model)];
  if (a >= 0 && m >= 0 && a < m) {
    return { notes: [`Advisor ${advisor} is less capable than the worker's model ${model}, so it is off: set workerAdvisor to one at least as capable.`] };
  }
  return { advisor, notes: [] };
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

// Answers as MCP events (config `delivery: "mcp-events"`): the session gets its own herdr-tree MCP
// server (lib/mcp.ts), and the AgentPolyfill mcp-events plugin, from `pluginDirs` or installed, is its
// Events client. The plugin reads servers from MCP_EVENTS_CONFIG, not --mcp-config, so one file serves
// both. Workers raise no asks and launch as before.
//
// The polyfill subscribes only when Claude calls its watch_event tool, hence the line in the prompt.
// Once Claude Code supports Events natively it subscribes by itself: drop the prompt line, the
// MCP_EVENTS_* variables and the plugin, and keep the server.
// What a session needs to keep receiving answers: a stopped watch is not re-made blindly. herdr-tree
// itself changes the server's command now and then, which the polyfill reports as the server pointing
// somewhere else; the session re-watches only once its own config still runs the local herdr-tree as itself.
const KEEP = (config: string, cli: string, name: string) =>
  `While no watch runs, answers do NOT reach you: check \`herdr-tree asks --all\`. ` +
  `If mcp-events says the herdr-tree watch stopped because the server changed, read ${config}: ` +
  `if it still runs ${cli} with \`mcp\` and \`--name ${name}\`, unwatch_event the stopped watch and watch ask.answered again; ` +
  `if not, raise an ask instead of watching.`;

const WATCH = (keep: string) => "\n\nThe person's answers to your inbox asks arrive as MCP events from the herdr-tree server. " +
  "At the start of the session, before anything else, call watch_event for herdr-tree's ask.answered event, once. " +
  `When an event wakes you, read it with get_event. ${keep}`;

// The first turn of a session resumed, or started without a brief, that does not watch yet: a saved
// watch resumes by itself when the session starts, and a second watch_event would add a duplicate
const WATCH_NOW = (keep: string) => "Check list_watches for a watch on herdr-tree's ask.answered event. If there is none, call watch_event for it, once. " +
  `${keep} Then wait: do nothing more until a message or an event arrives.`;

// The server learns whose it is from its args, never its env: the polyfill redacts every env value of
// a stdio server as a secret (AgentPolyfill c7c888b, claude-code/src/helper.ts:302), and would blank
// "main", "rokid" or "project" wherever they appear in an event. It redacts no args.
function eventsLaunch(name: string, ctx: StartContext, who: { role: Role; project: string; parent: string }) {
  if (!ctx.stateDir) throw new Error("mcp-events delivery needs the state folder.");
  const config = `${ctx.stateDir}/mcp/${name}.json`;
  const server = {
    command: ctx.cli,
    args: ["mcp", "--name", name, "--role", who.role, "--project", who.project, "--parent", who.parent, "--home", ctx.stateDir],
  };
  const state = `${ctx.stateDir}/mcp-events/${name}`;
  return {
    isWatching: (cwd: string) => ctx.isWatching?.(state, cwd) ?? false,
    files: [{ path: config, content: `${JSON.stringify({ mcpServers: { "herdr-tree": server } }, null, 2)}\n` }],
    claude: ["--mcp-config", config, ...(ctx.pluginDirs ?? []).flatMap((d) => ["--plugin-dir", d])],
    env: {
      MCP_EVENTS_CONFIG: config, MCP_EVENTS_SERVERS: "herdr-tree",
      MCP_EVENTS_STATE: state,
      // Answers wake the session at once and are never throttled. In AgentPolyfill c7c888b, 0 turns
      // off the per-watch gap and the hourly cap (core/src/wake.ts:14-15, 39-44, 169), and the batch
      // wait is a plain timeout of BATCH_MS (claude-code/src/helper.ts:101, 139-146)
      MCP_EVENTS_WAKE_GAP_S: "0", MCP_EVENTS_WAKES_PER_HOUR: "0", MCP_EVENTS_BATCH_MS: "0",
    },
    prompt: WATCH(KEEP(config, ctx.cli, name)),
    first: WATCH_NOW(KEEP(config, ctx.cli, name)),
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

  const labels = {
    "tree.role": role, "tree.name": name, "tree.project": project, "tree.parent": parent,
    "claude.sid": sid, "herdr.space": space, "herdr.tab": tab,
  };
  const env = {
    TREE_NAME: name, TREE_ROLE: role, TREE_PROJECT: project, TREE_PARENT: parent,
    ...(ctx.stateHome ? { HERDR_TREE_HOME: ctx.stateHome } : {}),
  };
  const model = ctx.models[role];
  const events = ctx.delivery === "mcp-events" && role !== "worker" ? eventsLaunch(name, ctx, { role, project, parent }) : null;
  const prompt = renderRole(ctx.prompts[role], { name, role, project, parent, cli: ctx.cli }) + (events?.prompt ?? "");
  const { advisor, notes } = role === "worker" ? workerAdvisor(ctx, model.model) : { notes: [] as string[] };
  const settings = {
    ...(advisor ? { advisorModel: advisor } : {}),
    hooks: {
      PreToolUse: [{ matcher: "SendMessage", hooks: [{ type: "command", command: `${quote(ctx.cli)} guard` }] }],
      // Coordinators only: Main's chat is read directly, and workers ask their coordinator
      ...(role === "project" ? { Stop: [{ hooks: [{ type: "command", command: `${quote(ctx.cli)} stop-guard` }] }] } : {}),
    },
  };
  const claude = [
    "claude", "--name", name, "--model", model.model, "--effort", model.effort, "--permission-mode", model.permissionMode,
    ...(record ? ["--resume", sid] : ["--session-id", sid]),
    "--append-system-prompt", prompt,
    "--settings", JSON.stringify(settings),
    ...(events?.claude ?? []),
    ...(req.brief ? [req.brief] : events && !events.isWatching(cwd) ? [events.first] : []),
  ];
  const hc = [
    "run", "--bg", "--json", "--no-parent", "--no-notify", "--keep", "--name", name, "--cwd", cwd,
    ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]),
    "--", "env", ...Object.entries({ ...env, ...events?.env }).map(([k, v]) => `${k}=${v}`), ...claude,
  ];
  return { hc, files: events?.files ?? [], dirs: own ? [cwd] : [], record: { name, role, project, cwd, sid, space, tab }, renames, advisor, notes };
}

// A record as the CLI writes it: the plan's record and when it started
export function recordFile(record: Record, now: Date): string {
  return `${JSON.stringify({ ...record, started: now.toISOString() }, null, 2)}\n`;
}
