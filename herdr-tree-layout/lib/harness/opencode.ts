// The OpenCode adapter: `opencode --standalone` with a per-session config file, behind the Harness port.
//
// A private server (--standalone) is the only way a per-launch OPENCODE_CONFIG reaches the server; the
// shared background service ignores it. The config carries the session's role prompt as an agent, its
// herdr-tree MCP server (codemode off, so its tools are native tool calls) and a server plugin
// (opencode-plugin/herdr-tree) that switches the session to that agent and model, submits its first
// prompt and reports the end of each turn to the stop guard. The 2.5.1 TUI takes neither --agent nor
// --model, and ignores `model` and `default_agent` in config, hence the plugin.
//
// Instruction sources are left as OpenCode finds them: it reads ~/.claude/CLAUDE.md, CLAUDE.md up the
// tree and AGENTS.md as it does for the person's own use. Tests and spikes isolate it with a scratch
// HOME and XDG_*, never by changing the launch.

import { Database } from "bun:sqlite";
import { existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { ANSWERED } from "../events";
import type { Advice, Harness, Launch, LaunchSpec, Turn } from "./port";

export const PLUGIN_DIR = join(import.meta.dir, "..", "..", "opencode-plugin", "herdr-tree");
export const AGENT = "tree";

// OpenCode session ids start with "ses" and take no dashes (a UUID is refused)
const newSessionId = (uuid: () => string) => `ses_${uuid().replace(/-/g, "")}`;

function advisor(configured: string | null | false | undefined): Advice {
  if (configured === null || configured === false || configured === "off") return { notes: [] };
  return { notes: ["OpenCode has no advisor, so the worker starts without one."] };
}

// "provider/model" (a model id may hold slashes) as OpenCode's {providerID, id}; the plugin switches to it
export const modelOf = (s: string | undefined) => {
  const i = (s ?? "").indexOf("/");
  return i > 0 ? { providerID: s!.slice(0, i), id: s!.slice(i + 1) } : null;
};

const names = (events: string[]) => events.map((e) => `herdr-tree's ${e} event`).join(" and ");

// Native MCP Events: a session subscribes by creating an automation that steers each event into it.
// The automation tools are Code Mode tools, so a session calls them inside `execute`:
// tools.automation.list() and tools.automation.create({name, trigger, action}). Automations persist in
// OpenCode's database, so a resumed session lists them first and creates only what is missing. The
// reader is named in the trigger's arguments: the server's env never carries it.
const HINT = (spec: LaunchSpec) =>
  `\n\nWhat reaches you arrives as MCP events from the herdr-tree server: ${spec.events.includes(ANSWERED) ? "the person's answers to your inbox asks (ask.answered), and " : ""}messages from your parent and children (message.received). ` +
  `To receive them you need one automation per event. At the start of the session, before anything else, run this in \`execute\`: call tools.automation.list(), then for each of ${names(spec.events)} that has no automation, ` +
  `tools.automation.create({name: "herdr-tree <event>", trigger: {type: "event", server: "herdr-tree", event: "<event>", args: {reader: "${spec.name}"}}, ` +
  `action: {type: "prompt", prompt: "A herdr-tree event arrived: read it and act on it.", to: {session: "${spec.sid}"}}}). ` +
  `Create only the missing ones, once. If you hold no such automation you do NOT receive ${spec.events.includes(ANSWERED) ? "answers or messages" : "messages"}.`;

const WATCH_NOW = (spec: LaunchSpec) =>
  `List your automations. For each of ${names(spec.events)} without one, create it as your instructions say, in \`execute\`. Then wait: do nothing more until an event arrives.`;

function launch(spec: LaunchSpec): Launch {
  const { name, model, sid, stateDir } = spec;
  const dir = join(stateDir, "opencode", name);
  const config = join(dir, "opencode.jsonc");
  const first = join(dir, "first.txt");
  const settings = {
    ...(model.model ? { model: model.model } : {}),
    default_agent: AGENT,
    agents: { [AGENT]: { mode: "primary", system: spec.prompt + HINT(spec) } },
    mcp: { servers: { "herdr-tree": { type: "local", command: [spec.server.command, ...spec.server.args], codemode: false } } },
    plugin: [PLUGIN_DIR],
  };
  return {
    argv: ["opencode", "--standalone", ...(model.permissionMode === "bypassPermissions" ? ["--auto"] : []), "--session", sid],
    env: {
      OPENCODE_CONFIG: config,
      TREE_HARNESS: "opencode",
      TREE_CLI: spec.cli,
      TREE_SESSION_ID: sid,
      TREE_AGENT: AGENT,
      TREE_MODEL: model.model,
      TREE_FIRST_PROMPT_FILE: first,
    },
    files: [
      { path: config, content: `${JSON.stringify(settings, null, 2)}\n` },
      { path: first, content: `${spec.brief || WATCH_NOW(spec)}\n` },
    ],
  };
}

// OpenCode's database, where sessions live: one place for every session, whatever its folder
const database = () => join(process.env.XDG_DATA_HOME ?? join(process.env.HOME ?? homedir(), ".local/share"), "opencode", "opencode.db");

// `--session <id>` creates a session that does not exist, so resume must ask first. A database that
// cannot be read gives no answer: the session is taken to exist rather than refused.
async function findSession(sid: string) {
  const path = database();
  if (!existsSync(path)) return [{ key: path, mtime: 0, folder: false }];
  try {
    const db = new Database(path, { readonly: true });
    try {
      const row = db.query("select time_updated as t from session_v2 where id = ?").get(sid) as { t?: number } | null;
      return row ? [{ key: path, mtime: Number(row.t ?? 0), folder: false }] : [];
    } finally {
      db.close();
    }
  } catch {
    return [{ key: path, mtime: 0, folder: false }];
  }
}

// The turn that just ended, from the messages `ctx.session.context` returns: back to the last message
// someone sent (a person, an agent, or an event steered into the session), then the tool calls, and the
// text after the last of them. Messages: {type:"user", text} and {type:"assistant", content:[{type:"text",
// text} | {type:"tool", name, state:{input}}]}.
export function turnOf(messages: any[]): Turn {
  const list = Array.isArray(messages) ? messages : [];
  let from = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.type === "user") {
      from = i + 1;
      break;
    }
  }
  const tools: Turn["tools"] = [];
  let texts: string[] = [];
  for (const m of list.slice(from)) {
    if (m?.type !== "assistant") continue;
    for (const part of Array.isArray(m.content) ? m.content : []) {
      if (part?.type === "tool") {
        tools.push({ name: String(part.name ?? ""), input: part.state?.input ?? {} });
        texts = [];
      } else if (part?.type === "text" && typeof part.text === "string") texts.push(part.text);
    }
  }
  return { text: texts.join("\n\n"), tools };
}

export const opencodeHarness = (): Harness => ({
  id: "opencode",
  newSessionId,
  launch,
  advisor,
  transcripts: database(),
  findTranscripts: findSession,
  placeTranscript: async (sid) => ({ found: await findSession(sid), copies: [] }),
  // The plugin hands the stop guard the context's messages
  endOfTurn: async (input) => turnOf(input?.messages ?? []),
});

export const opencode = opencodeHarness();
