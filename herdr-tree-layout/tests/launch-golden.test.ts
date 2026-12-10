// The generated launch (hc argv, files, record, notes) for a spread of starts, held byte for byte in
// fixtures/launch-golden.json. Regenerate with UPDATE_GOLDEN=1 only for a deliberate launch change.

import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { plan, type StartContext, type StartRequest } from "../lib/start";
import type { Session } from "../lib/tree";

const models = {
  root: { model: "claude-opus-5-5", effort: "medium", permissionMode: "bypassPermissions" },
  project: { model: "claude-opus-5-5", effort: "medium", permissionMode: "bypassPermissions" },
  worker: { model: "claude-sonnet-5-5", effort: "low", permissionMode: "auto" },
};
const prompts = { root: "root {{name}}", project: "coordinator {{name}} of {{project}} under {{parent}}", worker: "worker {{name}} in {{project}} under {{parent}} via {{cli}}" };
const s = (o: Partial<Session>): Session => ({ address: "t1", name: "x", role: "worker", project: "p", parent: "", space: "sp1", tab: "tb1", status: "idle", created: 0, ...o });
const main = s({ name: "main", role: "root", project: "main", space: "spmain" });
const rokid = s({ address: "t2", name: "rokid", role: "project", project: "rokid", parent: "main", space: "sprokid" });
const record = { name: "w1", role: "worker" as const, project: "rokid", cwd: "/old", sid: "old-sid", space: "spold", tab: "tbold" };

const base = (o: Partial<StartContext> = {}): StartContext => ({
  caller: null, live: [main, rokid], liveNames: ["main", "rokid"], models, prompts, records: {},
  cli: "/bin/herdr-tree", home: "/h", stateHome: "/state", newId: (kind, key) => `${kind}-${key}-new`, uuid: () => "uuid-1", ...o,
});
const events = { delivery: "mcp-events", stateDir: "/st", pluginDirs: ["/plug"] };
const fromMain = { name: "main", role: "root" as const, project: "main" };
const fromRokid = { name: "rokid", role: "project" as const, project: "rokid" };

const cases: { [name: string]: [StartRequest, StartContext] } = {
  root: [{ role: "root", name: "main", cwd: "/w" }, base({ live: [], liveNames: [] })],
  "root with brief": [{ role: "root", name: "main", cwd: "/w", brief: "it's a brief" }, base({ live: [], liveNames: [] })],
  coordinator: [{ role: "project", name: "rokid2", project: "rk2" }, base({ caller: fromMain })],
  worker: [{ role: "worker", name: "w1", brief: "do it" }, base({ caller: fromRokid })],
  "worker no advisor": [{ role: "worker", name: "w1" }, base({ caller: fromRokid, workerAdvisor: "off" })],
  "worker weak advisor": [{ role: "worker", name: "w1" }, base({ caller: fromRokid, workerAdvisor: "haiku" })],
  "worker fable advisor": [{ role: "worker", name: "w1" }, base({ caller: fromRokid, workerAdvisor: "fable" })],
  "resumed worker": [{ name: "w1", resume: true }, base({ caller: fromRokid, records: { w1: record }, liveSpaces: ["spold"], liveTabs: ["tbold"] })],
  "root, events": [{ role: "root", name: "main", cwd: "/w" }, base({ live: [], liveNames: [], ...events, isWatching: () => false })],
  "root, events, watching": [{ role: "root", name: "main", cwd: "/w" }, base({ live: [], liveNames: [], ...events, isWatching: () => true })],
  "coordinator, events, brief": [{ role: "project", name: "rokid2", project: "rk2", brief: "b" }, base({ caller: fromMain, ...events })],
  "worker, events": [{ role: "worker", name: "w1" }, base({ caller: fromRokid, ...events })],
};

test("the launch of every case is as it was", () => {
  const got = Object.fromEntries(Object.entries(cases).map(([name, [req, ctx]]) => [name, plan(req, ctx)]));
  const path = join(import.meta.dir, "fixtures", "launch-golden.json");
  if (process.env.UPDATE_GOLDEN) writeFileSync(path, `${JSON.stringify(got, null, 2)}\n`);
  expect(JSON.parse(JSON.stringify(got))).toEqual(JSON.parse(readFileSync(path, "utf8")));
});
