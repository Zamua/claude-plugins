#!/usr/bin/env bun
// herdr-tree: start sessions in the agent tree, raise and answer the person's asks, guard messages.
// Run `herdr-tree help` for usage.

import { mkdir, readdir, readFile, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { parseArgs } from "util";
import { answerAsk, closeAsk, createAsk, listAsks } from "../lib/asks";
import { DEFAULT_DELIVERY, DELIVERIES, deliveryFrom, hcSendDelivery, mcpEventsDelivery } from "../lib/delivery";
import { decide, hookOutput } from "../lib/guard";
import { stopGuard } from "../lib/stop";
import { app, asksDir, hc, live, paths, recordsDir, run } from "../lib/host";
import { isWatching } from "../lib/watches";
import { plan, recordFile, resolveStart, type Caller, type Model, type Record } from "../lib/start";
import { findTranscripts, placeTranscript } from "../lib/transcripts";
import { ROLES, type Role, type Session } from "../lib/tree";

const USAGE = `herdr-tree: the agent tree in Herdr

  start root [name] [--new]               the person starts the root: resumes the newest root on record
                                          (whatever its name), else starts main
  start project <name> [--cwd <dir>] [--brief <text>] [--new]
                                          Main starts a project coordinator
  start worker <name> --cwd <dir> [--project <p>] [--brief <text>] [--new]
                                          a coordinator starts a worker in its project
                                          start resumes a name on record with a transcript; --new starts afresh
  resume <name>                           start a closed session again with its conversation
  ls [--json]                             the live tree
  records [--json]                        every session on record, live or not
  ask <title> [--detail <text>] [--option <text>]... [--recommend <n>] [--link <url>]...
                                          raise an ask in the person's inbox (Main and coordinators)
  asks [--all] [--json]                   the inbox
  answer <id> <answer>                    record the person's answer and send it to the asker and Main
  close <id>                              withdraw an ask the person answered some other way
  guard                                   the SendMessage hook: messages follow the tree
  stop-guard                              the Stop hook: a coordinator's question for the person becomes an ask
  mcp [--name <n> --role <r> --project <p> --parent <p> --home <dir>]
                                          this session's MCP server: ask tools and answer events (stdio)`;

const DEFAULT_MODELS: { [r in Role]: Model } = {
  root: { model: "claude-opus-5-5", effort: "medium", permissionMode: "bypassPermissions" },
  project: { model: "claude-opus-5-5", effort: "medium", permissionMode: "bypassPermissions" },
  worker: { model: "claude-sonnet-5-5", effort: "medium", permissionMode: "bypassPermissions" },
};

const caller = (): Caller | null => {
  const role = process.env.TREE_ROLE as Role;
  return ROLES.includes(role) && process.env.TREE_NAME ? { name: process.env.TREE_NAME, role, project: process.env.TREE_PROJECT ?? "" } : null;
};

async function readJson(path: string): Promise<any> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function models() {
  const config = (await readJson(paths.config))?.models ?? {};
  return Object.fromEntries(ROLES.map((r) => [r, { ...DEFAULT_MODELS[r], ...config[r] }])) as { [r in Role]: Model };
}

// How answers travel (config `delivery`) and plugin folders sessions load (`pluginDirs`)
async function deliveryConfig(): Promise<{ delivery: string; pluginDirs: string[] }> {
  const config = await readJson(paths.config);
  const delivery = config?.delivery ?? DEFAULT_DELIVERY;
  if (!DELIVERIES.includes(delivery)) throw new Error(`Unknown delivery "${delivery}" in config: one of ${DELIVERIES.join(", ")}.`);
  return { delivery, pluginDirs: Array.isArray(config?.pluginDirs) ? config.pluginDirs : [] };
}

// Where new projects go (config `projectsRoot`) and the advisor workers get (`workerAdvisor`)
async function startConfig(): Promise<{ projectsRoot?: string; workerAdvisor?: string | null | false }> {
  const config = await readJson(paths.config);
  return { projectsRoot: config?.projectsRoot, ...(config && "workerAdvisor" in config ? { workerAdvisor: config.workerAdvisor } : {}) };
}

async function records(): Promise<{ [name: string]: Record }> {
  const out: { [name: string]: Record } = {};
  const files = await readdir(recordsDir()).catch(() => [] as string[]);
  for (const f of files.filter((f) => f.endsWith(".json"))) {
    const r = await readJson(join(recordsDir(), f));
    if (r?.name) out[r.name] = r;
  }
  return out;
}

const hex = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

async function adopted(ids: string[], ms = 8000) {
  for (const until = Date.now() + ms; Date.now() < until; await Bun.sleep(250)) {
    const r = await run(paths.app, ["ls"]).catch(() => null);
    if (!r || r.code !== 0) return;
    if (ids.every((id) => r.stdout.includes(`"${id}"`))) return;
  }
}

async function start(positionals: string[], values: any, resumeCmd: boolean) {
  const [role, nameArg] = resumeCmd ? [undefined, positionals[0]] : positionals;
  if (!resumeCmd && !ROLES.includes(role as Role)) throw new Error("start takes a role: root, project or worker.");
  const known = await records();
  const has = new Set<string>();
  // Only the records start could resume: the one named, and the roots for a root
  const candidates = Object.values(known).filter((r) => r?.sid && (r.name === nameArg || (role === "root" && r.role === "root")));
  for (const r of candidates) if ((await findTranscripts(paths.transcripts, r.sid)).length) has.add(r.sid);
  const { name, resume } = resumeCmd ? { name: nameArg ?? "", resume: true }
    : resolveStart({ role: role as Role, name: nameArg, fresh: values.new }, known, (sid) => has.has(sid));
  if (!name) throw new Error(resumeCmd ? "Give the session's name." : `Give the ${role}'s name.`);
  // Put the newest transcript where Claude Code looks for it: under the recorded cwd's folder
  const record = resume ? known[name] : undefined;
  if (record) {
    const { found, copies } = await placeTranscript(paths.transcripts, record.sid, record.cwd, new Date().toISOString().replace(/[:.]/g, "-"));
    if (!found.length) throw new Error(`No transcript of ${name} (${record.sid}) in ${paths.transcripts}: start it afresh with --new.`);
    const kept = copies.filter((c) => c.to.endsWith(".bak")).length;
    if (copies.length) console.error(`Copied ${name}'s newest transcript under ${record.cwd}${kept ? ", keeping a .bak of what it replaced" : ""}.`);
  }
  const tree = await live();
  const prompts = Object.fromEntries(await Promise.all(ROLES.map(async (r) => [r, await readFile(join(paths.roles, `${r}.md`), "utf8")]))) as { [r in Role]: string };
  const p = plan(
    { role: role as Role, name, project: values.project, cwd: values.cwd ?? (role === "root" ? paths.home : role === "project" ? undefined : process.cwd()), brief: values.brief, resume },
    {
      caller: caller(), live: tree.sessions, liveNames: tree.names, liveSpaces: tree.spaces, liveTabs: tree.tabs, models: await models(), prompts, records: known,
      cli: paths.cli, home: paths.home, stateHome: process.env.HERDR_TREE_HOME, stateDir: paths.state, isWatching, ...(await startConfig()), ...(await deliveryConfig()),
      newId: (kind) => `${kind}${hex()}`, uuid: () => crypto.randomUUID(),
    },
  );
  for (const d of p.dirs) await mkdir(d, { recursive: true });
  for (const f of p.files) {
    await mkdir(dirname(f.path), { recursive: true });
    await writeFile(f.path, f.content);
  }
  const started = await hc(p.hc);
  await mkdir(recordsDir(), { recursive: true });
  await writeFile(join(recordsDir(), `${p.record.name}.json`), recordFile(p.record, new Date()));
  // Herdr adopts the new terminal's space and tab a moment after it starts; a rename before then is lost
  await adopted(p.renames.map((r) => r.args.id));
  for (const r of p.renames) await app(r.command, r.args);
  // The person started main: show it. Sessions started by agents open quietly.
  if (p.record.role === "root") await app("pane.focus", { terminal: started.address });
  for (const n of p.notes) console.error(n);
  const m = (await models())[p.record.role];
  const parent = p.hc.find((a) => a.startsWith("tree.parent="))?.slice(12);
  console.log(`Started ${p.record.name} (${started.address}) as ${p.record.role === "project" ? "coordinator" : p.record.role} of ${p.record.project}` +
    `${parent ? ` under ${parent}` : ""}, on ${m.model} ${m.effort}${p.advisor ? ` with the ${p.advisor} advisor` : ""}.${resume ? " Resumed its conversation." : ""}`);
}

// The transcript's last 2MB as entries: enough for the current turn
async function transcriptTail(path: string | undefined, bytes = 2_000_000): Promise<any[]> {
  if (!path) return [];
  const file = Bun.file(path);
  const size = file.size;
  let text = await file.slice(Math.max(0, size - bytes), size).text();
  if (size > bytes) text = text.slice(text.indexOf("\n") + 1);
  return text.split("\n").flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

function lsText(sessions: Session[]): string {
  const root = sessions.filter((s) => s.role === "root").sort((a, b) => b.created - a.created)[0];
  const lines = [root ? `${root.name} (main, ${root.status})` : "(no root running: herdr-tree start root)"];
  const projects = [...new Set(sessions.filter((s) => s.role !== "root").map((s) => s.project))].sort();
  projects.forEach((p, i) => {
    const last = i === projects.length - 1;
    const lead = sessions.find((s) => s.role === "project" && s.project === p);
    lines.push(`${last ? "└─" : "├─"} ${lead ? `${lead.name} (coordinator, ${lead.status})` : `${p} (no coordinator running)`}`);
    const workers = sessions.filter((s) => s.role === "worker" && s.project === p).sort((a, b) => a.name.localeCompare(b.name));
    workers.forEach((w, j) => lines.push(`${last ? "   " : "│  "}${j === workers.length - 1 ? "└─" : "├─"} ${w.name} (worker, ${w.status})`));
  });
  return lines.join("\n");
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      project: { type: "string" }, cwd: { type: "string" }, brief: { type: "string" },
      detail: { type: "string" }, option: { type: "string", multiple: true }, recommend: { type: "string" },
      link: { type: "string", multiple: true }, all: { type: "boolean" }, json: { type: "boolean" },
      name: { type: "string" }, role: { type: "string" }, parent: { type: "string" }, home: { type: "string" },
      new: { type: "boolean" },
    },
  });

  switch (cmd) {
    case "start":
      return start(positionals, values, false);
    case "resume":
      return start(positionals, values, true);
    case "records": {
      const list = Object.values(await records());
      if (values.json) return console.log(JSON.stringify(list, null, 2));
      return console.log(list.map((r) => `${r.name.padEnd(20)}  ${r.role.padEnd(8)}  ${r.started ?? ""}  ${r.cwd}`).join("\n") || "No sessions on record.");
    }
    case "ls": {
      const { sessions } = await live();
      return console.log(values.json ? JSON.stringify(sessions, null, 2) : lsText(sessions));
    }
    case "ask": {
      const me = caller();
      if (!me) throw new Error("ask runs inside a tree session (TREE_NAME and TREE_ROLE are not set).");
      const ask = await createAsk(asksDir(), {
        title: positionals.join(" "), detail: values.detail, options: values.option,
        recommend: values.recommend === undefined ? undefined : Number(values.recommend), links: values.link,
      }, me);
      return console.log(`${ask.id} is in the person's inbox. Their answer arrives in this chat as "[inbox ${ask.id}] ...". ` +
        `If they answer in chat instead, run: herdr-tree close ${ask.id}`);
    }
    case "asks": {
      const asks = await listAsks(asksDir(), { all: values.all });
      if (values.json) return console.log(JSON.stringify(asks, null, 2));
      return console.log(asks.map((a) => `${a.id}  ${a.status.padEnd(8)}  ${a.from.padEnd(16)}  ${a.title}`).join("\n") || "The inbox is empty.");
    }
    case "answer": {
      const [id, ...words] = positionals;
      const answer = words.join(" ").trim();
      if (!id || !answer) throw new Error("answer takes an ask id and the answer.");
      const delivery = deliveryFrom(await readJson(paths.config), {
        "hc-send": () => hcSendDelivery({ live: async () => (await live()).sessions, send: (to, text) => hc(["send", to, text]) }),
        "mcp-events": () => mcpEventsDelivery({ live: async () => (await live()).sessions }),
      });
      const ask = await answerAsk(asksDir(), id, answer);
      const deliveries = await delivery.deliver(ask);
      const asker = deliveries.find((d) => d.asker);
      return console.log(JSON.stringify({ ok: true, id, from: ask.from, delivered: asker?.delivered ?? false, to: asker?.address ?? null, deliveries }));
    }
    case "close": {
      const ask = await closeAsk(asksDir(), positionals[0] ?? "");
      return console.log(`${ask.id} closed.`);
    }
    case "guard": {
      const input = JSON.parse((await new Response(Bun.stdin.stream()).text()) || "{}");
      const me = { name: process.env.TREE_NAME, parent: process.env.TREE_PARENT };
      if (!me.name || input?.tool_name !== "SendMessage") return;
      const out = hookOutput(decide(input, me, (await live()).sessions));
      if (out) console.log(out);
      return;
    }
    case "stop-guard": {
      // Never blocks the stop and prints nothing: a coordinator's question for the person becomes an ask
      const input = JSON.parse((await new Response(Bun.stdin.stream()).text()) || "{}");
      const role = process.env.TREE_ROLE as Role;
      const name = process.env.TREE_NAME;
      if (role !== "project" || !name) return;
      await stopGuard(asksDir(), input, await transcriptTail(input?.transcript_path), { name, role, project: process.env.TREE_PROJECT ?? "" });
      return;
    }
    case "mcp": {
      // Loaded here only: the MCP SDK stays out of the guard hook and the other commands
      const [{ serveStdio }, { createServer }] = await Promise.all([import("@modelcontextprotocol/server/stdio"), import("../lib/mcp")]);
      // Who it serves comes as args (start.ts says why); TREE_* is the fallback for a hand-run server
      const role = values.role as Role;
      const me = values.name && ROLES.includes(role) ? { name: values.name, role, project: values.project ?? "" } : caller();
      const dir = values.home ? join(values.home, "asks") : asksDir();
      serveStdio(() => createServer({ dir, me }));
      return;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return console.log(USAGE);
    default:
      throw new Error(`Unknown command ${cmd}.\n\n${USAGE}`);
  }
}

main().catch((e) => {
  // The guards never block a send or a stop because the guard itself failed
  if (process.argv[2] === "guard" || process.argv[2] === "stop-guard") process.exit(0);
  console.error(`herdr-tree: ${e?.message ?? e}`);
  process.exit(1);
});
