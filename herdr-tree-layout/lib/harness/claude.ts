// The Claude Code adapter: today's launch, resume prep and transcript reading, behind the Harness port.

import { homedir } from "os";
import { join } from "path";
import { findTranscripts, placeTranscript } from "../transcripts";
import type { Advice, Harness, LaunchSpec, Turn } from "./port";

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

function launch(spec: LaunchSpec): string[] {
  const { name, role, model, sid, resume, prompt, cli, extraArgs, firstPrompt } = spec;
  const settings = {
    ...(spec.advisor ? { advisorModel: spec.advisor } : {}),
    hooks: {
      PreToolUse: [{ matcher: "SendMessage", hooks: [{ type: "command", command: `${quote(cli)} guard` }] }],
      // Coordinators only: Main's chat is read directly, and workers ask their coordinator
      ...(role === "project" ? { Stop: [{ hooks: [{ type: "command", command: `${quote(cli)} stop-guard` }] }] } : {}),
    },
  };
  return [
    "claude", "--name", name, "--model", model.model, "--effort", model.effort, "--permission-mode", model.permissionMode,
    ...(resume ? ["--resume", sid] : ["--session-id", sid]),
    "--append-system-prompt", prompt,
    "--settings", JSON.stringify(settings),
    ...extraArgs,
    ...(firstPrompt ? [firstPrompt] : []),
  ];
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
  sidLabel: "claude.sid",
  launch,
  advisor,
  transcripts,
  findTranscripts: (sid) => findTranscripts(transcripts, sid),
  placeTranscript: (sid, cwd, stamp) => placeTranscript(transcripts, sid, cwd, stamp),
  endOfTurn: async (input) => turnOf(await transcriptTail(input?.transcript_path)),
});

export const claude = claudeHarness(join(process.env.CLAUDE_CONFIG_DIR ?? join(process.env.HOME ?? homedir(), ".claude"), "projects"));
