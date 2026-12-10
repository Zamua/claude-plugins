import { expect, test, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { legacySession, modelOf, opencode, turnOf } from "../lib/harness/opencode";
import { harnessById } from "../lib/harness/registry";
import { raisedAsk } from "../lib/stop";
import { plan, type StartContext } from "../lib/start";
import type { Session } from "../lib/tree";

const fixture = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "opencode-context.json"), "utf8"));
const s = (o: Partial<Session>): Session => ({ address: "t1", name: "x", role: "worker", project: "p", parent: "", space: "sp1", tab: "tb1", status: "idle", created: 0, ...o });
const main = s({ name: "main", role: "root", project: "main", space: "spmain" });
const rokid = s({ address: "t2", name: "rokid", role: "project", project: "rokid", parent: "main", space: "sprokid" });
const claudeModel = { model: "claude-sonnet-5-5", effort: "low", permissionMode: "auto" };
const models = { root: claudeModel, project: claudeModel, worker: { model: "mock/mock-1", effort: "", permissionMode: "bypassPermissions" } };
const prompts = { root: "root", project: "coordinator", worker: "worker {{name}} via {{cli}}" };
const base = (o: Partial<StartContext> = {}): StartContext => ({
  caller: { name: "rokid", role: "project", project: "rokid" }, live: [main, rokid], liveNames: ["main", "rokid"], models, prompts, records: {},
  cli: "/bin/herdr-tree", home: "/h", stateHome: "/state", stateDir: "/st", pluginDirs: [], isWatching: () => false,
  newId: (k, key) => `${k}-${key}-new`, uuid: () => "aaaa-bbbb", ...o,
});

describe("OpenCode launch", () => {
  const p = plan({ role: "worker", name: "w1", brief: "do it" }, base({ roleHarness: { worker: "opencode" } }));
  const env = (k: string) => p.hc.find((a) => a.startsWith(`${k}=`));
  const file = (end: string) => JSON.parse(p.files.find((f) => f.path.endsWith(end))!.content);

  test("a standalone TUI on a session id of its own, auto-approving for bypassPermissions", () => {
    expect(p.hc.slice(p.hc.indexOf("opencode"))).toEqual(["opencode", "--standalone", "--auto", "--session", "ses_aaaabbbb"]);
    expect(p.hc).toContain("agent.harness=opencode");
    expect(p.record.harness).toBe("opencode");
    expect(p.record.sid).toBe("ses_aaaabbbb");
  });

  test("leaves OpenCode's instruction sources alone", () => {
    expect(p.hc.join(" ")).not.toContain("OPENCODE_DISABLE");
    expect(JSON.stringify(file("opencode.jsonc"))).not.toContain("instructions");
  });

  test("the config: the role as an agent, the tree's server with codemode off, the plugin", () => {
    const c = file("opencode.jsonc");
    expect(c.default_agent).toBe("tree");
    expect(c.model).toBe("mock/mock-1");
    expect(c.agents.tree.system).toContain("worker w1 via /bin/herdr-tree");
    expect(c.agents.tree.system).toContain('args: {reader: "w1"}');
    expect(c.agents.tree.system).toContain('to: {session: "ses_aaaabbbb"}');
    expect(c.agents.tree.system).toContain("tools.automation.list()");
    expect(c.agents.tree.system).not.toContain("ask.answered");
    const server = c.mcp.servers["herdr-tree"];
    expect(server).toMatchObject({ type: "local", codemode: false });
    expect(server.command.slice(0, 4)).toEqual(["/bin/herdr-tree", "mcp", "--name", "w1"]);
    expect(c.plugin[0]).toEndWith("opencode-plugin/herdr-tree");
  });

  test("the first prompt is the brief, or the instruction to subscribe", () => {
    expect(p.files.find((f) => f.path.endsWith("first.txt"))!.content).toBe("do it\n");
    const bare = plan({ role: "worker", name: "w2" }, base({ roleHarness: { worker: "opencode" } }));
    expect(bare.files.find((f) => f.path.endsWith("first.txt"))!.content).toContain("List your automations");
  });

  test("a coordinator's hint names both events", () => {
    const c = plan({ role: "project", name: "rk2", project: "rk2" }, base({ caller: { name: "main", role: "root", project: "main" }, roleHarness: { project: "opencode" }, models: { ...models, project: { model: "", effort: "", permissionMode: "auto" } } }));
    const cfg = JSON.parse(c.files.find((f) => f.path.endsWith("opencode.jsonc"))!.content);
    expect(cfg.agents.tree.system).toContain("ask.answered");
    expect(cfg.model).toBeUndefined();
    expect(c.hc).not.toContain("--auto");
  });

  test("a worker's advisor is noted as unavailable", () => {
    expect(p.notes[0]).toContain("no advisor");
    expect(plan({ role: "worker", name: "w3" }, base({ roleHarness: { worker: "opencode" }, workerAdvisor: "off" })).notes).toEqual([]);
  });
});

test("a tree mixes harnesses: a Claude Code worker beside an OpenCode one", () => {
  const claudeModels = { ...models, worker: claudeModel };
  const a = plan({ role: "worker", name: "wa" }, base({ models: claudeModels }));
  const b = plan({ role: "worker", name: "wb" }, base({ roleHarness: { worker: "opencode" } }));
  expect(a.hc).toContain("agent.harness=claude");
  expect(a.hc).toContain("claude");
  expect(b.hc).toContain("agent.harness=opencode");
  expect(b.hc).toContain("opencode");
});

test("a resume keeps the record's harness whatever the config says now", () => {
  const record = { name: "w1", role: "worker" as const, project: "rokid", cwd: "/old", sid: "ses_old", harness: "opencode" };
  const p = plan({ name: "w1", resume: true }, base({ records: { w1: record }, roleHarness: { worker: "claude" } }));
  expect(p.hc.slice(-2)).toEqual(["--session", "ses_old"]);
  expect(p.record.harness).toBe("opencode");
});

test("a record from before harnesses is a Claude Code session", () => {
  const record = { name: "w1", role: "worker" as const, project: "rokid", cwd: "/old", sid: "old", space: "x", tab: "y" };
  const p = plan({ name: "w1", resume: true }, base({ records: { w1: record }, roleHarness: { worker: "opencode" }, models: { ...models, worker: claudeModel } }));
  expect(p.record.harness).toBe("claude");
  expect(p.hc).toContain("agent.harness=claude");
});

test("an unknown harness is refused by name", () => {
  expect(() => harnessById("nope")).toThrow("Unknown harness nope");
});

describe("the end of a turn", () => {
  test("the last assistant text after the last tool call, and the tool calls since the last message in", () => {
    const t = turnOf(fixture);
    expect(t.text).toBe("Which database should I target first?");
    expect(t.tools.map((x) => x.name)).toEqual(["read", "herdr-tree_send_message"]);
    expect(t.tools[1].input.to).toBe("lead");
  });
  test("the adapter reads the messages the plugin hands over", async () => {
    expect((await opencode.endOfTurn({ harness: "opencode", messages: fixture })).text).toContain("Which database");
    expect(await opencode.endOfTurn({})).toEqual({ text: "", tools: [] });
  });
  test("an ask counts under OpenCode's tool names", () => {
    expect(raisedAsk([{ name: "herdr-tree_ask", input: {} }])).toBe(true);
    expect(raisedAsk([{ name: "shell", input: { command: "herdr-tree ask 'x'" } }])).toBe(true);
    expect(raisedAsk([{ name: "shell", input: { command: "ls" } }])).toBe(false);
  });
});

describe("a data dir of its own per agent", () => {
  const two = (ctx: Partial<StartContext> = {}) => {
    const w = (name: string) => plan({ role: "worker", name }, base({ roleHarness: { worker: "opencode" }, ...ctx }));
    return [w("w1"), w("w2")];
  };
  const env = (p: ReturnType<typeof plan>, k: string) => p.hc.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1);

  test("two workers in one tree get distinct data and state dirs under their session dirs", () => {
    const [a, b] = two();
    expect(env(a, "XDG_DATA_HOME")).toBe("/st/opencode/w1/data");
    expect(env(a, "XDG_STATE_HOME")).toBe("/st/opencode/w1/state");
    expect(env(b, "XDG_DATA_HOME")).toBe("/st/opencode/w2/data");
    expect(env(b, "XDG_STATE_HOME")).not.toBe(env(a, "XDG_STATE_HOME"));
  });

  test("HOME and the config dir stay the person's", () => {
    const [a] = two();
    expect(a.hc.some((x) => x.startsWith("HOME=") || x.startsWith("XDG_CONFIG_HOME=") || x.startsWith("XDG_CACHE_HOME="))).toBe(false);
  });

  test("credentials come through a link to the person's auth.json, never a copy", () => {
    const home = mkdtempSync(join(tmpdir(), "oc-home-"));
    mkdirSync(join(home, "opencode"), { recursive: true });
    Bun.write(join(home, "opencode", "auth.json"), "{}");
    const keep = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = home;
    try {
      const [a] = two();
      expect(a.links).toEqual([{ path: "/st/opencode/w1/data/opencode/auth.json", target: join(home, "opencode", "auth.json") }]);
      expect(a.files.some((f) => f.path.endsWith("auth.json"))).toBe(false);
    } finally {
      if (keep === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = keep;
    }
  });

  test("no auth.json, no link", () => {
    const keep = process.env.XDG_DATA_HOME;
    process.env.XDG_DATA_HOME = "/nonexistent-xdg";
    try {
      expect(two()[0].links).toBeUndefined();
    } finally {
      if (keep === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = keep;
    }
  });

  test("a session held only by the shared store resumes in it: no dirs of its own, no link", () => {
    const record = { name: "w1", role: "worker" as const, project: "rokid", cwd: "/old", sid: "ses_old", harness: "opencode" };
    const p = plan({ name: "w1", resume: true }, base({ records: { w1: record }, isShared: (sid) => sid === "ses_old" }));
    expect(p.hc.some((x) => x.startsWith("XDG_DATA_HOME=") || x.startsWith("XDG_STATE_HOME="))).toBe(false);
    expect(p.links).toBeUndefined();
    const q = plan({ name: "w1", resume: true }, base({ records: { w1: record }, isShared: () => false }));
    expect(env(q, "XDG_DATA_HOME")).toBe("/st/opencode/w1/data");
  });
});

describe("a resume looks for the session", () => {
  const sessionDb = (path: string, sid?: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    const db = new Database(path, { create: true });
    db.run("create table session_v2 (id text primary key, time_updated integer)");
    if (sid) db.run("insert into session_v2 values (?, 7)", [sid]);
    db.close();
  };
  const withEnv = async (vars: { [k: string]: string }, f: () => Promise<void>) => {
    const keep = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.assign(process.env, vars);
    try {
      await f();
    } finally {
      for (const [k, v] of Object.entries(keep)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  };
  const dirs = () => {
    const root = mkdtempSync(join(tmpdir(), "oc-find-"));
    return { shared: join(root, "shared"), state: join(root, "state"), sharedDb: join(root, "shared", "opencode", "opencode.db"), ownDb: (n: string) => join(root, "state", "opencode", n, "data", "opencode", "opencode.db") };
  };

  test("a missing shared database gives no answer: the session is taken to exist", async () => {
    await withEnv({ XDG_DATA_HOME: "/nonexistent-xdg" }, async () => {
      expect((await harnessById("opencode").findTranscripts("ses_x")).length).toBe(1);
    });
  });

  test("a new session is found in its agent's own database, and is not legacy", async () => {
    const d = dirs();
    sessionDb(d.sharedDb);
    sessionDb(d.ownDb("w1"), "ses_new");
    await withEnv({ XDG_DATA_HOME: d.shared, HERDR_TREE_HOME: d.state }, async () => {
      const { paths } = await import("../lib/host");
      const keep = paths.state;
      paths.state = d.state;
      try {
        const found = await harnessById("opencode").findTranscripts("ses_new");
        expect(found.map((f) => f.key)).toEqual([d.ownDb("w1")]);
        expect(await legacySession("ses_new")).toBe(false);
        expect(await harnessById("opencode").findTranscripts("ses_none")).toEqual([]);
      } finally {
        paths.state = keep;
      }
    });
  });

  test("an old session is found in the shared database only, and is legacy", async () => {
    const d = dirs();
    sessionDb(d.sharedDb, "ses_old");
    sessionDb(d.ownDb("w2"));
    await withEnv({ XDG_DATA_HOME: d.shared }, async () => {
      const { paths } = await import("../lib/host");
      const keep = paths.state;
      paths.state = d.state;
      try {
        expect((await harnessById("opencode").findTranscripts("ses_old")).map((f) => f.key)).toEqual([d.sharedDb]);
        expect(await legacySession("ses_old")).toBe(true);
      } finally {
        paths.state = keep;
      }
    });
  });
});

test("the plugin splits provider/model", () => {
  expect(modelOf("anthropic/claude-x/y")).toEqual({ providerID: "anthropic", id: "claude-x/y" });
  expect(modelOf("")).toBeNull();
});
