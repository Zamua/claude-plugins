import { expect, test, describe } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { modelOf, opencode, turnOf } from "../lib/harness/opencode";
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

test("a resume looks for the session, and a missing database gives no answer", async () => {
  const keep = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = "/nonexistent-xdg";
  try {
    // no database: taken to exist, since --session would create it
    expect((await harnessById("opencode").findTranscripts("ses_x")).length).toBe(1);
  } finally {
    if (keep === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = keep;
  }
});

test("the plugin splits provider/model", () => {
  expect(modelOf("anthropic/claude-x/y")).toEqual({ providerID: "anthropic", id: "claude-x/y" });
  expect(modelOf("")).toBeNull();
});
