import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { answerAsk, createAsk, listAsks } from "../lib/asks";
import { feed } from "../lib/events";
import { turnOf } from "../lib/harness/claude";
import * as stopLib from "../lib/stop";
import { questionFor, raisedAsk } from "../lib/stop";

// The guards take a Turn; these tests write transcript entries
const decideStop = (input: any, entries: any[], me: any) => stopLib.decideStop(input, turnOf(entries), me);
const stopGuard = (dir: string, input: any, entries: any[], me: any) => stopLib.stopGuard(dir, input, turnOf(entries), me);
import { FALSE_POSITIVES } from "./fixtures/stop-replies";

const user = (content: any, o: any = {}) => ({ type: "user", message: { role: "user", content }, ...o });
const said = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const used = (name: string, input: any = {}) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "tu", name, input }] } });
const result = () => user([{ type: "tool_result", tool_use_id: "tu", content: "ok" }]);
const bash = (command: string) => used("Bash", { command });

const root = { role: "root" };
const lead = { role: "project" };
const worker = { role: "worker" };
const stop = (o: any = {}) => ({ hook_event_name: "Stop", stop_hook_active: false, ...o });
const rokid = { name: "rokid", role: "project" as const, project: "rokid" };

describe("the question for the person", () => {
  test.each([
    ["Tests pass on the branch.\n\nShould I merge it into main now?", "Should I merge it into main now?"],
    ["Two ways to fix it.\n\nWhich do you want: the heuristic or the model call?", "Which do you want: the heuristic or the model call?"],
    ["Done with the parser.\n\nWant me to start a coordinator for it?", "Want me to start a coordinator for it?"],
    ["The build is green. Do you want me to restart rokid now? It takes a minute.", "Do you want me to restart rokid now?"],
    ["Two options.\n\nWhich should I take?\n\n1. The heuristic\n2. The model call", "Which should I take?"],
    ["Can you run `./install.sh` so I can check the mod?", "Can you run ./install.sh so I can check the mod?"],
  ])("%s", (text, question) => {
    expect(questionFor(text)).toBe(question);
  });

  test.each(Object.entries(FALSE_POSITIVES))("not the replies the first guard flagged: %s", (_name, text) => {
    expect(questionFor(text)).toBeNull();
  });

  test.each([
    ["only the final paragraph counts", "Should I merge it?\n\nNever mind: the tests passed, so I merged it."],
    ["a statement about the person's answer", "Your answer reached me in 245 ms. Let me know if the next one is slower."],
    ["a blockquote", "rokid passed this on:\n\n> Should I merge it?"],
    ["a quoted string", "The dialog says \"Do you trust this folder?\" and herdr marks the session blocked."],
    ["a relayed question", "macbook-d5 asks: should I restart main now?"],
    ["a relayed question, reported", "rokid wants to know whether you want the old layout?"],
    ["a rhetorical question answered in place", "Why did it fail? The path had a space in it, so I quoted it."],
    ["a rhetorical question for the reader", "What does that mean for you? Nothing changes until the restart."],
    ["a question with no one addressed", "Is the cache stale? It is not: the hashes match."],
    ["a question in code", "```\nShould I merge? (y/n)\n```"],
    ["no text", ""],
  ])("not %s", (_name, text) => {
    expect(questionFor(text)).toBeNull();
  });
});

describe("raising an ask", () => {
  test("the herdr-tree ask command, by name or path, quoted or not", () => {
    expect(raisedAsk([{ name: "Bash", input: { command: 'herdr-tree ask "Merge?" --option yes' } }])).toBe(true);
    expect(raisedAsk([{ name: "Bash", input: { command: "'/Users/z/bin/herdr-tree' ask 'Merge?'" } }])).toBe(true);
    expect(raisedAsk([{ name: "Bash", input: { command: "/opt/herdr-tree/bin/herdr-tree ask Merge" } }])).toBe(true);
  });

  test("the ask MCP tool", () => {
    expect(raisedAsk([{ name: "mcp__herdr-tree__ask", input: { title: "Merge?" } }])).toBe(true);
    expect(raisedAsk([{ name: "ask", input: {} }])).toBe(true);
  });

  test("other herdr-tree commands and tools are not asks", () => {
    expect(raisedAsk([{ name: "Bash", input: { command: "herdr-tree asks --json" } }])).toBe(false);
    expect(raisedAsk([{ name: "Bash", input: { command: "herdr-tree close A3" } }])).toBe(false);
    expect(raisedAsk([{ name: "mcp__herdr-tree__close_ask", input: {} }])).toBe(false);
    expect(raisedAsk([{ name: "Bash", input: { command: "echo ask" } }])).toBe(false);
  });
});

describe("the turn", () => {
  test("runs back to the last real message, skipping tool results", () => {
    const t = turnOf([
      user("old question"), bash("herdr-tree ask Old"), result(), said("Raised it."),
      user("new work"), bash("ls"), result(), said("First part."), used("Read", { file_path: "/x" }), result(), said("Should I go on?"),
    ]);
    expect(t.tools.map((x) => x.name)).toEqual(["Bash", "Read"]);
    expect(t.text).toBe("Should I go on?");
  });

  test("the final text is what follows the last tool call", () => {
    const t = turnOf([user("go"), said("Should I read it?"), used("Read"), result(), said("Read it. "), said("All done.")]);
    expect(t.text).toBe("Read it. \n\nAll done.");
  });

  test("a typed message with text blocks counts as real; meta entries do not", () => {
    const t = turnOf([user("first"), said("a"), user([{ type: "text", text: "second" }]), user("<command>", { isMeta: true }), said("b")]);
    expect(t.text).toBe("b");
  });
});

describe("the transcript as Claude Code writes it", () => {
  test("the final reply restarts after anything the session was sent", () => {
    const t = turnOf([user("go"), said("Should I merge?"), user("Stop hook feedback:\nanother hook", { isMeta: true }), said("No ask needed.")]);
    expect(t.text).toBe("No ask needed.");
  });
});

describe("the stop decision", () => {
  const asking = [user("look into it"), bash("ls"), result(), said("Found two fixes.\n\nWhich do you want, the quick one or the full one?")];

  test("a coordinator's question becomes an ask: the question as title, the reply as detail", () => {
    const ask = decideStop(stop(), asking, lead);
    expect(ask?.title).toBe("Which do you want, the quick one or the full one?");
    expect(ask?.detail).toContain("Found two fixes.");
  });

  test("a long reply is cut to a short excerpt that keeps its end", () => {
    const long = `${"Background sentence. ".repeat(80)}\n\nShould I merge it?`;
    const ask = decideStop(stop({ last_assistant_message: long }), [], lead);
    expect(ask).not.toBeNull();
    expect(ask?.detail?.length).toBeLessThanOrEqual(700);
    expect(ask?.detail).toContain("Should I merge it?");
  });

  test("main is exempt: the person reads its chat", () => {
    expect(decideStop(stop(), asking, root)).toBeNull();
  });

  test("workers are not guarded: their questions go to their coordinator", () => {
    expect(decideStop(stop(), asking, worker)).toBeNull();
  });

  test("a turn that raised its own ask raises nothing more", () => {
    expect(decideStop(stop(), [...asking.slice(0, 3), bash("herdr-tree ask 'Which fix?'"), result(), asking[3]], lead)).toBeNull();
    expect(decideStop(stop(), [...asking.slice(0, 3), used("mcp__herdr-tree__ask"), result(), asking[3]], lead)).toBeNull();
  });

  test("a turn that asks nothing raises nothing", () => {
    expect(decideStop(stop(), [user("go"), said(FALSE_POSITIVES.coordinatorReport)], lead)).toBeNull();
  });

  test("the hook's last_assistant_message wins over a transcript that lags", () => {
    expect(decideStop(stop({ last_assistant_message: "Should I push it?" }), [user("go"), said("Working on it.")], lead)?.title).toBe("Should I push it?");
  });

  test("outside the tree nothing is raised", () => {
    expect(decideStop(stop(), asking, {})).toBeNull();
  });
});

describe("raising it", () => {
  const tmp = () => mkdtemp(join(tmpdir(), "stop-guard-"));
  const reply = (text: string) => [user("go"), said(text)];

  test("the hook raises the ask as the coordinator, with its role and project", async () => {
    const dir = await tmp();
    const ask = await stopGuard(dir, stop(), reply("Should I merge it?"), rokid);
    expect(ask).toMatchObject({ from: "rokid", role: "project", project: "rokid", title: "Should I merge it?", status: "open" });
    expect((await listAsks(dir)).map((a) => a.id)).toEqual([ask!.id]);
  });

  test("the same question is never raised twice by the same session", async () => {
    const dir = await tmp();
    await stopGuard(dir, stop(), reply("Should I merge it?"), rokid);
    expect(await stopGuard(dir, stop({ stop_hook_active: true }), reply("Should I merge it?"), rokid)).toBeNull();
    expect(await stopGuard(dir, stop(), reply("Done.\n\nshould I merge it ?"), rokid)).toBeNull();
    expect(await readdir(dir)).toHaveLength(1);
  });

  test("nor one the session already raised itself, even once answered", async () => {
    const dir = await tmp();
    const own = await createAsk(dir, { title: "Should I merge it?" }, rokid);
    await answerAsk(dir, own.id, "yes");
    expect(await stopGuard(dir, stop(), reply("Should I merge it?"), rokid)).toBeNull();
  });

  test("another session's identical question is its own ask", async () => {
    const dir = await tmp();
    await createAsk(dir, { title: "Should I merge it?" }, { name: "inkframe", role: "project", project: "inkframe" });
    expect(await stopGuard(dir, stop(), reply("Should I merge it?"), rokid)).not.toBeNull();
  });

  test("the answer reaches the coordinator as an ask.answered event", async () => {
    const dir = await tmp();
    const ask = await stopGuard(dir, stop(), reply("Should I merge it?"), rokid);
    expect(ask).not.toBeNull();
    const { cursor } = feed(await listAsks(dir, { all: true }), { name: "rokid", role: "project" }, null);
    await answerAsk(dir, ask!.id, "yes, merge");
    const { events } = feed(await listAsks(dir, { all: true }), { name: "rokid", role: "project" }, cursor);
    expect(events.map((e) => e.data)).toEqual([{ id: ask!.id, asker: "rokid", project: "rokid", title: "Should I merge it?", answer: "yes, merge" }]);
  });

  test("nothing to raise is nothing written", async () => {
    const dir = await tmp();
    expect(await stopGuard(dir, stop(), reply("Done. Tests pass."), rokid)).toBeNull();
    expect(await stopGuard(dir, stop(), reply("Should I merge it?"), { ...rokid, role: "root" })).toBeNull();
    expect(await readdir(dir).catch(() => [])).toEqual([]);
  });
});
