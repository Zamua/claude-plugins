import { describe, expect, test } from "bun:test";
import { plan, recordFile, renderRole, resolveStart, type StartContext } from "../lib/start";
import { sessionOf, newest, type Session } from "../lib/tree";

const models = {
  root: { model: "claude-opus-5-5", effort: "medium", permissionMode: "bypassPermissions" },
  project: { model: "claude-opus-5-5", effort: "medium", permissionMode: "bypassPermissions" },
  worker: { model: "claude-sonnet-5-5", effort: "medium", permissionMode: "bypassPermissions" },
};
const prompts = {
  root: "root {{name}}",
  project: "coordinator {{name}} of {{project}} under {{parent}}",
  worker: "worker {{name}} in {{project}} under {{parent}} via {{cli}}",
};
const s = (o: Partial<Session>): Session => ({
  address: "t1", name: "x", role: "worker", project: "p", parent: "", space: "sp1", tab: "tb1", status: "idle", created: 0, ...o,
});
const main = s({ address: "t1", name: "main", role: "root", project: "main", space: "spmain" });
const rokid = s({ address: "t2", name: "rokid", role: "project", project: "rokid", parent: "main", space: "sprokid" });

const ctx = (o: Partial<StartContext> = {}): StartContext => ({
  caller: null,
  live: [main, rokid],
  liveNames: ["main", "rokid"],
  models,
  prompts,
  records: {},
  stateDir: "/state",
  stateHome: "/state",
  cli: "/bin/herdr-tree",
  home: "/h",
  newId: (kind, key) => `${kind}-${key}-new`,
  uuid: () => "uuid-1",
  ...o,
});
const fromMain = { name: "main", role: "root" as const, project: "main" };
const fromRokid = { name: "rokid", role: "project" as const, project: "rokid" };

const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1];
const hcFlags = (hc: string[]) => hc.slice(0, hc.indexOf("--"));
const labels = (hc: string[]) => {
  const flags = hcFlags(hc);
  return Object.fromEntries(flags.flatMap((a, i) => (flags[i - 1] === "--label" ? [a] : [])).map((l) => {
    const at = l.indexOf("=");
    return [l.slice(0, at), l.slice(at + 1)];
  }));
};
const envOf = (hc: string[]) => {
  const rest = hc.slice(hc.indexOf("--") + 1);
  expect(rest[0]).toBe("env");
  return Object.fromEntries(rest.slice(1, rest.indexOf("claude")).map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
};
const claudeArgs = (hc: string[]) => hc.slice(hc.indexOf("claude") + 1);

describe("starting main", () => {
  test("the person starts main as the root on the root model, in a space of its own", () => {
    const p = plan({ role: "root", name: "main", cwd: "/w" }, ctx({ live: [], liveNames: [] }));
    expect(p.hc[0]).toBe("run");
    expect(hcFlags(p.hc)).toEqual(expect.arrayContaining(["--bg", "--json", "--no-parent", "--no-notify", "--keep"]));
    expect(after(p.hc, "--name")).toBe("main");
    expect(after(p.hc, "--cwd")).toBe("/w");
    expect(labels(p.hc)).toEqual({
      "tree.role": "root", "tree.name": "main", "tree.project": "main", "tree.parent": "",
      "agent.sid": "uuid-1", "agent.harness": "claude", "herdr.space": "sp-main-new", "herdr.tab": "tb-main-new",
    });
    const c = claudeArgs(p.hc);
    expect(after(c, "--name")).toBe("main");
    expect(after(c, "--model")).toBe("claude-opus-5-5");
    expect(after(c, "--effort")).toBe("medium");
    expect(after(c, "--session-id")).toBe("uuid-1");
    expect(p.renames).toEqual([
      { command: "space.rename", args: { id: "sp-main-new", name: "main" } },
      { command: "tab.rename", args: { id: "tb-main-new", name: "main" } },
    ]);
    expect(p.record).toEqual({ name: "main", role: "root", project: "main", cwd: "/w", sid: "uuid-1", harness: "claude", space: "sp-main-new", tab: "tb-main-new" });
  });

  test("only one root runs at a time", () => {
    expect(() => plan({ role: "root", name: "chief", cwd: "/w" }, ctx())).toThrow(/main is already the root/);
  });

  test("a tree session cannot start a root", () => {
    expect(() => plan({ role: "root", name: "chief", cwd: "/w" }, ctx({ live: [], liveNames: [], caller: fromRokid }))).toThrow(/only the person starts main/i);
  });

  test("the session learns who it is through its environment", () => {
    const p = plan({ role: "root", name: "main", cwd: "/w" }, ctx({ live: [], liveNames: [], stateHome: "/state" }));
    expect(envOf(p.hc)).toMatchObject({ TREE_NAME: "main", TREE_ROLE: "root", TREE_PROJECT: "main", TREE_PARENT: "", HERDR_TREE_HOME: "/state" });
  });
});

describe("starting a project coordinator", () => {
  test("main starts a coordinator under itself, named for its project, on the coordinator model", () => {
    const p = plan({ role: "project", name: "inkframe", cwd: "/w/inkframe", brief: "Ship the e-ink app" }, ctx({ caller: fromMain }));
    expect(labels(p.hc)).toMatchObject({ "tree.role": "project", "tree.name": "inkframe", "tree.project": "inkframe", "tree.parent": "main" });
    expect(envOf(p.hc)).toMatchObject({ TREE_PARENT: "main", TREE_PROJECT: "inkframe" });
    const c = claudeArgs(p.hc);
    expect(after(c, "--model")).toBe("claude-opus-5-5");
    expect(c[c.length - 1]).toBe("Ship the e-ink app");
    expect(p.renames[0]).toEqual({ command: "space.rename", args: { id: "sp-inkframe-new", name: "inkframe" } });
  });

  test("the person can start a coordinator too: it goes under the live root", () => {
    const p = plan({ role: "project", name: "inkframe", cwd: "/w" }, ctx());
    expect(labels(p.hc)["tree.parent"]).toBe("main");
  });

  test("a coordinator needs a live root", () => {
    expect(() => plan({ role: "project", name: "inkframe", cwd: "/w" }, ctx({ live: [rokid], liveNames: ["rokid"] }))).toThrow(/start main first/i);
  });

  test("a coordinator cannot start another coordinator", () => {
    expect(() => plan({ role: "project", name: "inkframe", cwd: "/w" }, ctx({ caller: fromRokid }))).toThrow(/coordinators start workers/i);
  });

  test("a project has one coordinator", () => {
    expect(() => plan({ role: "project", name: "rokid2", project: "rokid", cwd: "/w" }, ctx({ caller: fromMain }))).toThrow(/rokid already coordinates rokid/);
  });
});

describe("starting a worker", () => {
  test("a coordinator starts a worker in its own project's space, on the worker model", () => {
    const p = plan({ role: "worker", name: "rokid-sdk", cwd: "/w/rokid", brief: "Read the SDK" }, ctx({ caller: fromRokid }));
    expect(labels(p.hc)).toMatchObject({
      "tree.role": "worker", "tree.name": "rokid-sdk", "tree.project": "rokid", "tree.parent": "rokid",
      "herdr.space": "sprokid", "herdr.tab": "tb-rokid-sdk-new",
    });
    expect(after(claudeArgs(p.hc), "--model")).toBe("claude-sonnet-5-5");
    expect(p.renames).toEqual([{ command: "tab.rename", args: { id: "tb-rokid-sdk-new", name: "rokid-sdk" } }]);
  });

  test("a coordinator starts workers only in its own project", () => {
    expect(() => plan({ role: "worker", name: "w1", project: "other", cwd: "/w" }, ctx({ caller: fromRokid }))).toThrow(/only in rokid/);
  });

  test("main does not start workers: that skips the coordinator", () => {
    expect(() => plan({ role: "worker", name: "w1", project: "rokid", cwd: "/w" }, ctx({ caller: fromMain }))).toThrow(/main starts project coordinators/i);
  });

  test("a worker starts nothing", () => {
    const caller = { name: "rokid-sdk", role: "worker" as const, project: "rokid" };
    expect(() => plan({ role: "worker", name: "w2", cwd: "/w" }, ctx({ caller }))).toThrow(/workers don't start sessions/i);
  });

  test("the person starts a worker under the project's live coordinator", () => {
    const p = plan({ role: "worker", name: "w1", project: "rokid", cwd: "/w" }, ctx());
    expect(labels(p.hc)["tree.parent"]).toBe("rokid");
  });

  test("a worker needs its project's coordinator to be running", () => {
    expect(() => plan({ role: "worker", name: "w1", project: "ghost", cwd: "/w" }, ctx())).toThrow(/no coordinator is running for ghost/i);
  });
});

describe("names, models and prompts", () => {
  test("names are short lowercase words with dashes", () => {
    expect(() => plan({ role: "project", name: "Bad Name", cwd: "/w" }, ctx({ caller: fromMain }))).toThrow(/lowercase/);
  });

  test("a name is unique among live terminals", () => {
    expect(() => plan({ role: "project", name: "busy", cwd: "/w" }, ctx({ caller: fromMain, liveNames: ["main", "rokid", "busy"] }))).toThrow(/busy is already running/);
  });

  test("each role runs the model its config names", () => {
    const m = { ...models, worker: { model: "claude-haiku-5-5", effort: "low", permissionMode: "bypassPermissions" } };
    const c = claudeArgs(plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid, models: m })).hc);
    expect(after(c, "--model")).toBe("claude-haiku-5-5");
    expect(after(c, "--effort")).toBe("low");
  });

  test("each role runs in the permission mode its config names", () => {
    const c = claudeArgs(plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid })).hc);
    expect(after(c, "--permission-mode")).toBe("bypassPermissions");
    const m = { ...models, worker: { ...models.worker, permissionMode: "auto" } };
    expect(after(claudeArgs(plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid, models: m })).hc), "--permission-mode")).toBe("auto");
  });

  test("the role prompt is appended with the session's place in the tree filled in", () => {
    const c = claudeArgs(plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid })).hc);
    expect(after(c, "--append-system-prompt").startsWith("worker w1 in rokid under rokid via /bin/herdr-tree\n\n")).toBe(true);
  });

  test("renderRole fills every placeholder and leaves unknown ones", () => {
    expect(renderRole("{{a}} and {{a}} but {{b}}", { a: "x" })).toBe("x and x but {{b}}");
  });

  test("every session gets the messaging guard; only coordinators get the asks guard on Stop", () => {
    const guard = [{ matcher: "SendMessage", hooks: [{ type: "command", command: "'/bin/herdr-tree' guard" }] }];
    const settings = (p: { hc: string[] }) => JSON.parse(after(claudeArgs(p.hc), "--settings"));
    expect(settings(plan({ role: "root", name: "main", cwd: "/w" }, ctx({ live: [], liveNames: [] })))).toEqual({ hooks: { PreToolUse: guard } });
    expect(settings(plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid, workerAdvisor: "off" })))).toEqual({ hooks: { PreToolUse: guard } });
    expect(settings(plan({ role: "project", name: "inkframe", cwd: "/w" }, ctx({ caller: fromMain })))).toEqual({
      hooks: { PreToolUse: guard, Stop: [{ hooks: [{ type: "command", command: "'/bin/herdr-tree' stop-guard" }] }] },
    });
  });
});

describe("the worker advisor", () => {
  const advisorOf = (p: { hc: string[] }) => JSON.parse(after(claudeArgs(p.hc), "--settings")).advisorModel;
  const worker = (o: Partial<StartContext> = {}) => plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid, ...o }));

  test("workers get the Opus advisor by default, through the advisorModel setting", () => {
    expect(advisorOf(worker())).toBe("opus");
    expect(worker().advisor).toBe("opus");
    expect(claudeArgs(worker().hc)).not.toContain("--advisor");
  });

  test("main and coordinators get no advisor", () => {
    expect(advisorOf(plan({ role: "root", name: "main", cwd: "/w" }, ctx({ live: [], liveNames: [], workerAdvisor: "opus" })))).toBeUndefined();
    expect(advisorOf(plan({ role: "project", name: "inkframe", cwd: "/w" }, ctx({ caller: fromMain, workerAdvisor: "opus" })))).toBeUndefined();
  });

  test("config workerAdvisor names the advisor; a falsy value or off turns it off", () => {
    expect(advisorOf(worker({ workerAdvisor: "fable" }))).toBe("fable");
    for (const off of ["off", "", null, false] as const) expect(advisorOf(worker({ workerAdvisor: off }))).toBeUndefined();
  });

  test("a resumed worker gets the advisor too", () => {
    const record = { name: "w1", role: "worker" as const, project: "rokid", cwd: "/w", sid: "sid-w1" };
    const p = plan({ name: "w1", resume: true }, ctx({ caller: fromRokid, records: { w1: record } }));
    expect(after(claudeArgs(p.hc), "--resume")).toBe("sid-w1");
    expect(advisorOf(p)).toBe("opus");
  });

  test("an advisor weaker than the worker's model is left off, with a note", () => {
    const opusWorker = { ...models, worker: { ...models.worker, model: "claude-opus-5-5" } };
    const weaker = worker({ models: opusWorker, workerAdvisor: "sonnet" });
    expect(advisorOf(weaker)).toBeUndefined();
    expect(weaker.notes.join(" ")).toMatch(/sonnet.*less capable.*claude-opus-5-5/);
    expect(advisorOf(worker({ models: opusWorker }))).toBe("opus");
    expect(worker().notes).toEqual([]);
    const haikuWorker = { ...models, worker: { ...models.worker, model: "claude-haiku-5-5" } };
    expect(advisorOf(worker({ models: haikuWorker, workerAdvisor: "claude-sonnet-5-5" }))).toBe("claude-sonnet-5-5");
  });

  test("names it can't rank pass through: Claude Code checks them itself", () => {
    expect(advisorOf(worker({ workerAdvisor: "some-new-model" }))).toBe("some-new-model");
    const custom = { ...models, worker: { ...models.worker, model: "custom-model" } };
    expect(advisorOf(worker({ models: custom }))).toBe("opus");
  });
});

describe("what reaches a session, as MCP events", () => {
  const glasses = () => plan({ role: "project", name: "glasses", cwd: "/w" }, ctx({ caller: fromMain }));

  test("a coordinator gets its own herdr-tree MCP server, knowing who it serves", () => {
    const p = glasses();
    expect(p.files.map((f) => f.path)).toEqual(["/state/mcp/glasses.json"]);
    expect(JSON.parse(p.files[0].content)).toEqual({
      mcpServers: {
        "herdr-tree": {
          command: "/bin/herdr-tree",
          args: ["mcp", "--name", "glasses", "--role", "project", "--project", "glasses", "--parent", "main", "--home", "/state"],
        },
      },
    });
    expect(after(claudeArgs(p.hc), "--mcp-config")).toBe("/state/mcp/glasses.json");
  });

  test("so does a worker, which hears messages from its coordinator", () => {
    const p = plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid }));
    expect(JSON.parse(p.files[0].content).mcpServers["herdr-tree"].args).toEqual(
      ["mcp", "--name", "w1", "--role", "worker", "--project", "rokid", "--parent", "rokid", "--home", "/state"]);
    expect(after(claudeArgs(p.hc), "--mcp-config")).toBe("/state/mcp/w1.json");
    expect(envOf(p.hc)).toMatchObject({ MCP_EVENTS_SERVERS: "herdr-tree", MCP_EVENTS_STATE: "/state/mcp-events/w1" });
  });

  // AgentPolyfill c7c888b redacts every value of a stdio server's env as a secret
  // (claude-code/src/helper.ts:302), which blanked names like "main" and "rokid" out of events
  test("the server config has no env, so no tree name is redacted as a secret", () => {
    for (const p of [glasses(), plan({ role: "root", name: "main", cwd: "/w" }, ctx({ live: [], liveNames: [] }))]) {
      const server = JSON.parse(p.files[0].content).mcpServers["herdr-tree"];
      expect(server.env).toBeUndefined();
    }
  });

  test("the events polyfill is pointed at that server alone, with state and wakes of the session's own", () => {
    expect(envOf(glasses().hc)).toMatchObject({
      MCP_EVENTS_CONFIG: "/state/mcp/glasses.json", MCP_EVENTS_SERVERS: "herdr-tree",
      MCP_EVENTS_STATE: "/state/mcp-events/glasses",
    });
  });

  test("events wake the session at once, never throttled: no gap, no hourly cap, no batching wait", () => {
    expect(envOf(glasses().hc)).toMatchObject({ MCP_EVENTS_WAKE_GAP_S: "0", MCP_EVENTS_WAKES_PER_HOUR: "0", MCP_EVENTS_BATCH_MS: "0" });
  });

  test("Main and coordinators watch answers and messages; a worker, messages alone", () => {
    const text = (p: { hc: string[] }) => after(claudeArgs(p.hc), "--append-system-prompt");
    const lead = text(glasses());
    expect(lead.startsWith("coordinator glasses of glasses under main")).toBe(true);
    expect(lead).toContain("watch_event");
    expect(lead).toContain("herdr-tree's ask.answered event and herdr-tree's message.received event");
    const worker = text(plan({ role: "worker", name: "w1", cwd: "/w" }, ctx({ caller: fromRokid })));
    expect(worker).toContain("herdr-tree's message.received event");
    expect(worker).not.toContain("ask.answered");
  });

  test("plugin folders from config are loaded", () => {
    const c = claudeArgs(plan({ role: "root", name: "main", cwd: "/w" }, ctx({ live: [], liveNames: [], pluginDirs: ["/scratch/mod"] })).hc);
    expect(after(c, "--plugin-dir")).toBe("/scratch/mod");
  });

  test("the SendMessage hook is still set, so a send to a tree session is pointed at send_message", () => {
    const settings = JSON.parse(after(claudeArgs(glasses().hc), "--settings"));
    expect(settings.hooks.PreToolUse[0]).toMatchObject({ matcher: "SendMessage", hooks: [{ command: "'/bin/herdr-tree' guard" }] });
  });
});

describe("making sure a session watches", () => {
  const record = { name: "main", role: "root" as const, project: "main", cwd: "/w/old", sid: "old-sid" };
  const last = (hc: string[]) => hc[hc.length - 1];
  const resume = (o: Partial<StartContext> = {}) => plan({ name: "main", resume: true }, ctx({ live: [], liveNames: [], records: { main: record }, ...o }));

  test("a resumed session with no watch is told to watch, then wait", () => {
    const seen: [string, string, string[]][] = [];
    const p = resume({ isWatching: (state, cwd, events) => (seen.push([state, cwd, events]), false) });
    expect(seen).toEqual([["/state/mcp-events/main", "/w/old", ["ask.answered", "message.received"]]]);
    expect(last(p.hc)).toContain("list_watches");
    expect(last(p.hc)).toContain("watch_event");
    expect(last(p.hc)).toContain("ask.answered");
    expect(last(p.hc)).toContain("message.received");
    expect(last(p.hc)).toMatch(/wait/i);
  });

  test("both prompts say a stopped herdr-tree watch is re-made, and that unwatched, nothing arrives", () => {
    const role = after(claudeArgs(resume({ isWatching: () => false }).hc), "--append-system-prompt");
    for (const text of [role, last(resume({ isWatching: () => false }).hc)]) {
      expect(text).toContain("unwatch_event");
      expect(text).toMatch(/server changed/i);
      expect(text).toContain("herdr-tree asks");
      // Re-watch only after checking the session's own config still runs the local herdr-tree as itself
      expect(text).toContain("/state/mcp/main.json");
      expect(text).toContain("/bin/herdr-tree");
      expect(text).toContain("--name main");
      expect(text).toMatch(/raise an ask/i);
    }
  });

  test("a resumed session whose watches are saved resumes them by itself: no prompt", () => {
    expect(last(resume({ isWatching: () => true }).hc)).not.toContain("watch_event");
  });

  test("a coordinator started without a brief is told to watch", () => {
    const p = plan({ role: "project", name: "glasses", cwd: "/w" }, ctx({ caller: fromMain, isWatching: () => false }));
    expect(last(p.hc)).toContain("watch_event");
  });

  test("with a brief, the brief alone: the role prompt says to watch first", () => {
    const p = plan({ role: "project", name: "glasses", cwd: "/w", brief: "Do X" }, ctx({ caller: fromMain, isWatching: () => false }));
    expect(last(p.hc)).toBe("Do X");
  });

  test("a resumed worker is told to watch for messages", () => {
    const w = { name: "w1", role: "worker" as const, project: "rokid", cwd: "/w", sid: "w-sid" };
    const worker = plan({ name: "w1", resume: true }, ctx({ live: [main, rokid], records: { w1: w }, isWatching: () => false }));
    expect(last(worker.hc)).toContain("message.received");
    expect(last(worker.hc)).not.toContain("ask.answered");
  });
});

describe("resuming", () => {
  const record = { name: "main", role: "root" as const, project: "main", cwd: "/w/old", sid: "old-sid" };

  test("a closed session comes back with its conversation, folder and place", () => {
    const p = plan({ name: "main", resume: true }, ctx({ live: [], liveNames: [], records: { main: record } }));
    const c = claudeArgs(p.hc);
    expect(after(c, "--resume")).toBe("old-sid");
    expect(c).not.toContain("--session-id");
    expect(after(p.hc, "--cwd")).toBe("/w/old");
    expect(labels(p.hc)["agent.sid"]).toBe("old-sid");
    // An old record without a space gets the new place it was put in
    expect(p.record).toEqual({ ...record, harness: "claude", space: "sp-main-new", tab: "tb-main-new" });
  });

  test("resuming needs a record of the session", () => {
    expect(() => plan({ name: "ghost", resume: true }, ctx())).toThrow(/no record of ghost/i);
  });
});

describe("the live tree", () => {
  const t = (labels: Record<string, string>, o: any = {}) => ({ address: "t9", name: "n", state: "live", status: "idle", created_ms: 5, labels, ...o });

  test("a terminal labelled with a tree role is a session", () => {
    expect(sessionOf(t({ "tree.role": "worker", "tree.name": "w1", "tree.project": "p", "tree.parent": "c", "herdr.space": "sp", "herdr.tab": "tb" }))).toEqual({
      address: "t9", name: "w1", role: "worker", project: "p", parent: "c", space: "sp", tab: "tb", status: "idle", created: 5,
    });
  });

  test("hc reports a live agent's status as an object; the session keeps its state word", () => {
    expect(sessionOf(t({ "tree.role": "root", "tree.name": "m" }, { status: { app: "claude-code", msg: "x", state: "working" } }))?.status).toBe("working");
    expect(sessionOf(t({ "tree.role": "root", "tree.name": "m" }, { status: null }))?.status).toBe("idle");
  });

  test("unlabelled, unknown-role and finished terminals are not", () => {
    expect(sessionOf(t({}))).toBeNull();
    expect(sessionOf(t({ "tree.role": "boss" }))).toBeNull();
    expect(sessionOf(t({ "tree.role": "root" }, { state: "finished" }))).toBeNull();
  });

  test("the newest session of a role wins while a restart overlaps", () => {
    const a = s({ name: "a", role: "root", created: 1 });
    const b = s({ name: "b", role: "root", created: 2 });
    expect(newest([a, b], "root")?.name).toBe("b");
    expect(newest([rokid], "project", "rokid")?.name).toBe("rokid");
    expect(newest([rokid], "project", "other")).toBeNull();
  });
});

describe("project folders", () => {
  test("a project started without --cwd gets its own folder under ~/projects, created", () => {
    const p = plan({ role: "project", name: "inkframe", brief: "b" }, ctx({ caller: fromMain }));
    expect(after(p.hc, "--cwd")).toBe("/h/projects/inkframe");
    expect(p.record.cwd).toBe("/h/projects/inkframe");
    expect(p.dirs).toEqual(["/h/projects/inkframe"]);
  });

  test("config projectsRoot moves that folder, with ~ for home", () => {
    expect(plan({ role: "project", name: "inkframe" }, ctx({ caller: fromMain, projectsRoot: "~/proj" })).record.cwd).toBe("/h/proj/inkframe");
    expect(plan({ role: "project", name: "inkframe" }, ctx({ caller: fromMain, projectsRoot: "/srv/p/" })).record.cwd).toBe("/srv/p/inkframe");
  });

  test("an explicit --cwd wins and nothing is created", () => {
    const p = plan({ role: "project", name: "inkframe", cwd: "/w/inkframe" }, ctx({ caller: fromMain }));
    expect(p.record.cwd).toBe("/w/inkframe");
    expect(p.dirs).toEqual([]);
  });

  test("a resumed project keeps its recorded folder", () => {
    const records = { inkframe: { name: "inkframe", role: "project" as const, project: "inkframe", cwd: "/old/inkframe", sid: "s1" } };
    const p = plan({ name: "inkframe", resume: true }, ctx({ caller: fromMain, records }));
    expect(p.record.cwd).toBe("/old/inkframe");
    expect(p.dirs).toEqual([]);
  });
});

describe("resuming into the recorded space", () => {
  const rec = { name: "main", role: "root" as const, project: "main", cwd: "/w", sid: "s1", space: "spold", tab: "tbold" };
  const resume = (o: Partial<StartContext>) => plan({ name: "main", resume: true }, ctx({ live: [], liveNames: [], records: { main: rec }, ...o }));

  test("a new session records its space and tab", () => {
    const p = plan({ role: "root", name: "main", cwd: "/w" }, ctx({ live: [], liveNames: [] }));
    expect(p.record.space).toBe(labels(p.hc)["herdr.space"]);
    expect(p.record.tab).toBe(labels(p.hc)["herdr.tab"]);
  });

  test("resume goes back to the recorded space while it still holds terminals, in a new tab", () => {
    const p = resume({ liveSpaces: ["spold"], liveTabs: [] });
    expect(labels(p.hc)["herdr.space"]).toBe("spold");
    expect(labels(p.hc)["herdr.tab"]).toBe("tb-main-new");
    expect(p.renames.map((r) => r.command)).toEqual(["tab.rename"]);
    expect(p.record.space).toBe("spold");
  });

  test("and into the recorded tab when that is still there too", () => {
    const p = resume({ liveSpaces: ["spold"], liveTabs: ["tbold"] });
    expect(labels(p.hc)["herdr.tab"]).toBe("tbold");
  });

  test("a gone space falls back to a new one", () => {
    const p = resume({ liveSpaces: ["spother"], liveTabs: [] });
    expect(labels(p.hc)["herdr.space"]).toBe("sp-main-new");
  });
});

describe("start resumes a session it already knows", () => {
  const rec = (name: string, role: "root" | "project" | "worker", sid: string, started = "2026-12-05T10:00:00Z") =>
    ({ name, role, project: role === "root" ? "main" : "p", cwd: "/w", sid, started });
  const records = {
    "macbook-d5": rec("macbook-d5", "root", "sid-d5", "2026-12-05T17:13:55Z"),
    old: rec("old", "root", "sid-old", "2026-11-01T00:00:00Z"),
    rokid: rec("rokid", "project", "sid-rokid"),
    gone: rec("gone", "worker", "sid-gone"),
  };
  const has = (sid: string) => sid !== "sid-gone";

  test("start <role> <name> with a record and a transcript resumes it", () => {
    expect(resolveStart({ role: "project", name: "rokid" }, records, has)).toEqual({ name: "rokid", resume: true });
  });

  test("a record without a transcript starts a new conversation", () => {
    expect(resolveStart({ role: "worker", name: "gone" }, records, has)).toEqual({ name: "gone", resume: false });
  });

  test("an unknown name starts new", () => {
    expect(resolveStart({ role: "worker", name: "fresh" }, records, has)).toEqual({ name: "fresh", resume: false });
  });

  test("--new always starts a new conversation", () => {
    expect(resolveStart({ role: "project", name: "rokid", fresh: true }, records, has)).toEqual({ name: "rokid", resume: false });
  });

  test("start root resumes the newest root record, whatever its name", () => {
    expect(resolveStart({ role: "root" }, records, has)).toEqual({ name: "macbook-d5", resume: true });
    expect(resolveStart({ role: "root", name: "main" }, records, has)).toEqual({ name: "macbook-d5", resume: true });
  });

  test("start root with no root record, or with --new, starts main", () => {
    expect(resolveStart({ role: "root" }, { rokid: records.rokid }, has)).toEqual({ name: "main", resume: false });
    expect(resolveStart({ role: "root", fresh: true }, records, has)).toEqual({ name: "main", resume: false });
    expect(resolveStart({ role: "root", name: "chief", fresh: true }, records, has)).toEqual({ name: "chief", resume: false });
  });

  test("a root named in full resumes that root", () => {
    expect(resolveStart({ role: "root", name: "old" }, records, has)).toEqual({ name: "old", resume: true });
  });

  test("a name recorded under another role is not silently replaced", () => {
    expect(() => resolveStart({ role: "worker", name: "rokid" }, records, has)).toThrow(/rokid is a project.*--new/);
  });

  test("a resumed session keeps the parent and role rules", () => {
    const r = { rokid: { ...records.rokid, project: "rokid" } };
    expect(() => plan({ name: "rokid", resume: true }, ctx({ caller: fromRokid, live: [main], liveNames: ["main"], records: r }))).toThrow(/coordinators start workers/i);
  });

  test("a brief given to a resumed session is its first message", () => {
    const r = { w1: { name: "w1", role: "worker" as const, project: "rokid", cwd: "/w", sid: "s1" } };
    const p = plan({ name: "w1", resume: true, brief: "Pick up X" }, ctx({ caller: fromRokid, records: r }));
    expect(p.hc[p.hc.length - 1]).toBe("Pick up X");
  });
});

describe("records", () => {
  const roles = [
    { role: "root" as const, caller: null, live: [] as Session[] },
    { role: "project" as const, caller: fromMain, live: [main] },
    { role: "worker" as const, caller: fromRokid, live: [main, rokid] },
  ];

  test("every role's record keeps its sid, cwd, space and tab on start and on resume", () => {
    for (const { role, caller, live } of roles) {
      const started = plan({ role, name: "n1", project: role === "worker" ? "rokid" : undefined, cwd: "/w" }, ctx({ caller, live, liveNames: [] }));
      const resumed = plan({ name: "n1", resume: true }, ctx({ caller, live, liveNames: [], records: { n1: started.record } }));
      for (const r of [started.record, resumed.record]) {
        expect(r.sid).toBeTruthy();
        expect(r.cwd).toBe("/w");
        expect(r.space).toBeTruthy();
        expect(r.tab).toBeTruthy();
      }
      expect(resumed.record.sid).toBe(started.record.sid);
    }
  });

  test("the record file adds when it started", () => {
    const r = { name: "n", role: "root" as const, project: "main", cwd: "/w", sid: "s", space: "sp", tab: "tb" };
    expect(JSON.parse(recordFile(r, new Date("2026-12-05T00:00:00Z")))).toEqual({ ...r, started: "2026-12-05T00:00:00.000Z" });
  });
});
