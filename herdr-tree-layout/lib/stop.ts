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

// Who a question is put to: the reader ("you"), or the writer asking leave ("should I", "want me to")
const ADDRESSED = /\b(you|your|should I|shall I|should we|shall we|can I|may I|want me to|ok to|okay to)\b|^which\b/i;
// A question passed on from someone else
const RELAYED = /\b(asks|asked|asking|wants to know|wanted to know|wonders|wondered|says|said|writes|wrote)\b/i;
// A question the writer answers itself
const RHETORICAL = /^(why\b|how come\b|so what\b|guess what\b|what (does|did) (this|that|it) mean\b)/i;
const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

// The final paragraph, or the one before it when the last is only a list (the options of a question)
function finalParagraph(prose: string): string {
  const paras = prose.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const last = paras[paras.length - 1] ?? "";
  const onlyList = last && last.split("\n").every((l) => LIST_ITEM.test(l));
  return onlyList ? `${paras[paras.length - 2] ?? ""}` : last;
}

// The question the final paragraph puts to the person, or null. Code, quotes, relayed questions
// and rhetorical ones don't count: missing a real ask is better than raising a junk one.
export function questionFor(text: string): string | null {
  const prose = String(text ?? "")
    .replace(/```[\s\S]*?(```|$)/g, "\n\n")
    .replace(/`([^`\n]*)`/g, (_m, code) => code.replace(/\?/g, ""))
    .replace(/"[^"\n]*"|“[^”\n]*”/g, "a quote")
    .split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");
  const sentences = finalParagraph(prose).split(/(?<=[.?!])\s+|\n+/)
    .map((s) => s.replace(/\*\*|__/g, "").replace(LIST_ITEM, "").trim());
  const questions = sentences.filter((s) => /\?$/.test(s) && ADDRESSED.test(s) && !RELAYED.test(s) && !RHETORICAL.test(s));
  const q = questions[questions.length - 1];
  return q ? q.slice(0, 200) : null;
}

const EXCERPT = 600;

// The end of the reply, cut at a paragraph or sentence so it reads cleanly
function excerpt(text: string): string {
  const t = text.trim();
  if (t.length <= EXCERPT) return t;
  const tail = t.slice(-EXCERPT);
  const cut = tail.search(/\n\s*\n|(?<=[.?!])\s/);
  return `…${cut >= 0 ? tail.slice(cut).trimStart() : tail}`;
}

// The ask to raise for this stop, or null: only a coordinator's, only when the turn raised none
export function decideStop(input: any, entries: any[], me: { role?: string }): NewAsk | null {
  if (me.role !== "project") return null;
  const turn = turnOf(entries);
  const text = typeof input?.last_assistant_message === "string" ? input.last_assistant_message : turn.text;
  const title = questionFor(text);
  if (!title || raisedAsk(turn.tools)) return null;
  return { title, detail: `Raised from the end of the session's reply:\n\n${excerpt(text)}` };
}

const same = (a: string) => a.toLowerCase().replace(/[^a-z0-9]+/g, "");

// Decide, skip a question this session already raised, and raise it: the ask, or null
export async function stopGuard(dir: string, input: any, entries: any[], me: From): Promise<Ask | null> {
  const ask = decideStop(input, entries, me);
  if (!ask) return null;
  const raised = await listAsks(dir, { all: true });
  if (raised.some((a) => a.from === me.name && same(a.title) === same(ask.title))) return null;
  return createAsk(dir, ask, me);
}
