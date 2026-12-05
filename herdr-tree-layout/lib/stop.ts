// The Stop hook: a turn that ends by asking the person for something should leave it in the inbox.
// Main and coordinators raise it with `herdr-tree ask` (or the `ask` MCP tool); workers send it to
// their parent. A cheap text heuristic, no model call; it reminds at most once per turn.

import type { Role } from "./tree";

export const MARKER = "HERDR-TREE-ASKS-GUARD";

export type StopDecision = { block: false } | { block: true; reason: string };

export interface Turn {
  text: string;
  tools: { name: string; input: any }[];
  reminded: boolean;
}

const content = (e: any) => e?.message?.content;
const blocks = (e: any): any[] => (Array.isArray(content(e)) ? content(e) : []);

// A message someone sent: typed by the person, delivered by an agent or by `hc send`. Tool results,
// meta entries and the guard's own reminder are not.
function isReal(e: any): boolean {
  if (e?.type !== "user" || e.isMeta) return false;
  const c = content(e);
  if (JSON.stringify(c ?? "").includes(MARKER)) return false;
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
  // Only what the session was shown counts: api-request-* entries are copies of request content
  const reminded = turn.some((e) => !String(e?.type ?? "").startsWith("api-request") && JSON.stringify(e).includes(MARKER));
  return { text: texts.join("\n\n"), tools, reminded };
}

// A question put to the reader, or a request phrased as one
const ADDRESS = /\b(you|your|should I|shall I|should we|shall we|can I|may I|want me|ok to|okay to)\b/i;
const REQUEST = new RegExp([
  String.raw`\blet me know\b`,
  String.raw`\byour (call|decision|approval|input|go-ahead|answer|ok|okay|sign-off)\b`,
  String.raw`\bneeds? your\b`,
  String.raw`\b(waiting|wait) (on|for) you\b`,
  String.raw`\bawaiting your\b`,
  String.raw`\bplease (confirm|approve|decide|choose|pick|review|run|answer|reply|check|sign|install|restart)\b`,
  String.raw`\bup to you\b`,
].join("|"), "i");

// Does this text ask the person to do or decide something? Code, inline code and quotes don't count.
export function asksPerson(text: string): boolean {
  const prose = String(text ?? "")
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
  if (REQUEST.test(prose)) return true;
  return prose.split(/(?<=[.?!])\s+|\n+/).some((s) => /\?\s*$/.test(s) && ADDRESS.test(s));
}

const ASK_COMMAND = /herdr-tree['"]?\s+ask(\s|$)/;

export function raisedAsk(tools: Turn["tools"]): boolean {
  return tools.some((t) => t.name === "ask" || /^mcp__.+__ask$/.test(t.name) ||
    (t.name === "Bash" && ASK_COMMAND.test(String(t.input?.command ?? ""))));
}

export function decideStop(input: any, entries: any[], me: { role?: Role; parent?: string }): StopDecision {
  if (!me.role || input?.stop_hook_active) return { block: false };
  const turn = turnOf(entries);
  if (turn.reminded) return { block: false };
  const text = typeof input?.last_assistant_message === "string" ? input.last_assistant_message : turn.text;
  if (!asksPerson(text)) return { block: false };
  if (me.role === "worker") {
    if (turn.tools.some((t) => t.name === "SendMessage")) return { block: false };
    const parent = me.parent || "your coordinator";
    return {
      block: true,
      reason: `[${MARKER}] Your turn ended with a question for the person, but the person rarely reads a worker's chat. ` +
        `Send it to ${parent}, your parent, with SendMessage, and stop there. If it was not a question for the person, ` +
        `reply "No question for the person." and stop.`,
    };
  }
  if (raisedAsk(turn.tools)) return { block: false };
  return {
    block: true,
    reason: `[${MARKER}] Your turn ended by asking the person something, but it is not in their inbox, so they may never see it. ` +
      `Raise it now with \`herdr-tree ask "<the question>" --detail ... --option ... --recommend <n>\` and stop. ` +
      `If none is needed (the person is answering in this chat, or nothing needs them), reply "No ask needed." and stop.`,
  };
}

// What the hook prints: nothing to let the turn stop, a block decision with its reason otherwise
export function stopOutput(d: StopDecision): string {
  return d.block ? JSON.stringify({ decision: "block", reason: d.reason }) : "";
}
