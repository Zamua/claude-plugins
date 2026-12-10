// The Claude Code adapter: today's launch, resume prep and transcript reading, behind the Harness port.

import { homedir } from "os";
import { join } from "path";
import { findTranscripts, placeTranscript } from "../transcripts";
import { ANSWERED } from "../events";
import type { Advice, Harness, Launch, LaunchSpec, Turn } from "./port";

export const DEFAULT_WORKER_ADVISOR = "opus";

// Claude Code's advisor tool (what `/advisor opus` turns on) as the advisorModel setting, which
// Claude Code reads at launch from the merged settings, --settings included (2.1.337: `Vn=s??yes()`,
// where yes() reads `advisorModel` from vt()). `/advisor` itself would write it to the user's own
// settings, for every session. The advisor must be at least as capable as the main model, or Claude
// Code leaves it off; the families it ranks are checked here too, so the launch can say so.
const FAMILIES = ["haiku", "sonnet", "opus", "fable"];
const rank = (model: string) => FAMILIES.findIndex((f) => model.toLowerCase().includes(f));

function advisor(configured: string | null | false | undefined, model: string): Advice {
  const advisor = configured === undefined ? DEFAULT_WORKER_ADVISOR : configured;
  if (!advisor || advisor === "off") return { notes: [] };
  const [a, m] = [rank(advisor), rank(model)];
  if (a >= 0 && m >= 0 && a < m) {
    return { notes: [`Advisor ${advisor} is less capable than the worker's model ${model}, so it is off: set workerAdvisor to one at least as capable.`] };
  }
  return { advisor, notes: [] };
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// What reaches a session arrives as MCP events, read by the AgentPolyfill mcp-events plugin, from
// `pluginDirs` or installed. The plugin reads servers from MCP_EVENTS_CONFIG, not --mcp-config, so one
// file serves both.
//
// The polyfill subscribes only when Claude calls its watch_event tool, hence the line in the prompt.
// Once Claude Code supports Events natively it subscribes by itself: drop the prompt line, the
// MCP_EVENTS_* variables and the plugin, and keep the server.
// What a session needs to keep receiving them: a stopped watch is not re-made blindly. herdr-tree
// itself changes the server's command now and then, which the polyfill reports as the server pointing
// somewhere else; the session re-watches only once its own config still runs the local herdr-tree as itself.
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

function launch(spec: LaunchSpec): Launch {
  const { name, role, model, sid, resume, cli, events, stateDir } = spec;
  const config = `${stateDir}/mcp/${name}.json`;
  const state = `${stateDir}/mcp-events/${name}`;
  const keep = KEEP(config, cli, name, events);
  const prompt = spec.prompt + WATCH(events, keep);
  const watching = spec.isWatching?.(state, spec.cwd, events) ?? false;
  const settings = {
    ...(spec.advisor ? { advisorModel: spec.advisor } : {}),
    hooks: {
      PreToolUse: [{ matcher: "SendMessage", hooks: [{ type: "command", command: `${quote(cli)} guard` }] }],
      // Coordinators only: Main's chat is read directly, and workers ask their coordinator
      ...(role === "project" ? { Stop: [{ hooks: [{ type: "command", command: `${quote(cli)} stop-guard` }] }] } : {}),
    },
  };
  const first = spec.brief || (watching ? undefined : WATCH_NOW(events, keep));
  return {
    argv: [
      "claude", "--name", name, "--model", model.model, "--effort", model.effort, "--permission-mode", model.permissionMode,
      ...(resume ? ["--resume", sid] : ["--session-id", sid]),
      "--append-system-prompt", prompt,
      "--settings", JSON.stringify(settings),
      "--mcp-config", config, ...spec.pluginDirs.flatMap((d) => ["--plugin-dir", d]),
      ...(first ? [first] : []),
    ],
    env: {
      MCP_EVENTS_CONFIG: config, MCP_EVENTS_SERVERS: "herdr-tree",
      MCP_EVENTS_STATE: state,
      // Events wake the session at once and are never throttled. In AgentPolyfill c7c888b, 0 turns
      // off the per-watch gap and the hourly cap (core/src/wake.ts:14-15, 39-44, 169), and the batch
      // wait is a plain timeout of BATCH_MS (claude-code/src/helper.ts:101, 139-146)
      MCP_EVENTS_WAKE_GAP_S: "0", MCP_EVENTS_WAKES_PER_HOUR: "0", MCP_EVENTS_BATCH_MS: "0",
    },
    files: [{ path: config, content: `${JSON.stringify({ mcpServers: { "herdr-tree": spec.server } }, null, 2)}\n` }],
  };
}

const content = (e: any) => e?.message?.content;
const blocks = (e: any): any[] => (Array.isArray(content(e)) ? content(e) : []);

// A message someone sent: typed by the person, delivered by an agent or by `hc send`. Tool results,
// meta entries (a Stop hook's feedback, say) are not.
function isReal(e: any): boolean {
  if (e?.type !== "user" || e.isMeta) return false;
  const c = content(e);
  if (typeof c === "string") return true;
  return Array.isArray(c) && c.some((b) => b?.type === "text") && !c.some((b) => b?.type === "tool_result");
}

// The current turn from the transcript entries: back to the last message a person or agent sent
export function turnOf(entries: any[]): Turn {
  let from = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (isReal(entries[i])) {
      from = i + 1;
      break;
    }
  }
  const turn = entries.slice(from);
  const tools: Turn["tools"] = [];
  let texts: string[] = [];
  for (const e of turn) {
    // The final text is the last reply: a tool call or anything the session was sent starts a new one
    if (e?.type === "user") texts = [];
    if (e?.type !== "assistant") continue;
    for (const b of blocks(e)) {
      if (b?.type === "tool_use") {
        tools.push({ name: String(b.name ?? ""), input: b.input ?? {} });
        texts = [];
      } else if (b?.type === "text" && typeof b.text === "string") texts.push(b.text);
    }
  }
  return { text: texts.join("\n\n"), tools };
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

// Claude Code's transcripts, one folder per working folder
export const claudeHarness = (transcripts: string): Harness => ({
  id: "claude",
  newSessionId: (uuid) => uuid(),
  launch,
  advisor,
  transcripts,
  findTranscripts: (sid) => findTranscripts(transcripts, sid),
  placeTranscript: (sid, cwd, stamp) => placeTranscript(transcripts, sid, cwd, stamp),
  endOfTurn: async (input) => turnOf(await transcriptTail(input?.transcript_path)),
});

export const claude = claudeHarness(join(process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? homedir(), ".claude"), "projects"));
