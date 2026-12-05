// The Stop hook: a coordinator's turn that ends by asking the person something lands in the inbox.
// It never blocks the stop: when the final paragraph puts a question to the person and the turn raised
// no ask, the hook raises it itself, as `herdr-tree ask` would. Main is exempt (the person reads its
// chat); workers are not guarded (their questions go to their coordinator by SendMessage).

import { createAsk, listAsks, type Ask, type From, type NewAsk } from "./asks";

export interface Turn {
  text: string;
  tools: { name: string; input: any }[];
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

const ASK_COMMAND = /herdr-tree['"]?\s+ask(\s|$)/;

export function raisedAsk(tools: Turn["tools"]): boolean {
  return tools.some((t) => t.name === "ask" || /^mcp__.+__ask$/.test(t.name) ||
    (t.name === "Bash" && ASK_COMMAND.test(String(t.input?.command ?? ""))));
}

// The question the final paragraph puts to the person, or null. Code, quotes, relayed questions
// and rhetorical ones don't count: missing a real ask is better than raising a junk one.
export function questionFor(_text: string): string | null {
  return null;
}

// The ask to raise for this stop, or null
export function decideStop(_input: any, _entries: any[], _me: { role?: string }): NewAsk | null {
  return null;
}

// Decide, skip a question this session already raised, and raise it: the ask, or null
export async function stopGuard(_dir: string, _input: any, _entries: any[], _me: From): Promise<Ask | null> {
  return null;
}
