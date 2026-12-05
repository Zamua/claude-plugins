import { describe, expect, test } from "bun:test";
import { asksPerson, decideStop, MARKER, raisedAsk, stopOutput, turnOf } from "../lib/stop";

const user = (content: any, o: any = {}) => ({ type: "user", message: { role: "user", content }, ...o });
const said = (text: string) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const used = (name: string, input: any = {}) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "tu", name, input }] } });
const result = () => user([{ type: "tool_result", tool_use_id: "tu", content: "ok" }]);
const bash = (command: string) => used("Bash", { command });

const root = { role: "root" as const, parent: "" };
const lead = { role: "project" as const, parent: "main" };
const worker = { role: "worker" as const, parent: "rokid" };
const stop = (o: any = {}) => ({ hook_event_name: "Stop", stop_hook_active: false, ...o });

describe("what asks the person", () => {
  test.each([
    "Should I merge it into main now?",
    "Want me to start a coordinator for it?",
    "Which do you prefer: the heuristic or the model call?",
    "Done with the parser.\n\nLet me know if the tests should cover Windows paths too.",
    "Needs your approval before I push the branch.",
    "Your call: keep the old layout or switch.",
    "Waiting on you to sign in to the Rokid app.",
    "Please confirm the bucket name before I deploy.",
    "Can you run `./install.sh` so I can check the mod?",
  ])("%s", (text) => {
    expect(asksPerson(text)).toBe(true);
  });

  test.each([
    "Done: the guard blocks skipped levels. Tests pass.",
    "Why did it fail? The path had a space in it. Fixed and committed.",
    "In flight: rokid-sdk. Next: the inbox. Nothing needs you.",
    "The prompt asks `Do you trust this folder?` and herdr shows it as blocked.",
    "```\nShould I merge? (y/n)\n```\nThe script now asks that itself.",
    "> Should I merge it?\n\nThe person answered yes, so it's merged.",
    "",
  ])("not: %s", (text) => {
    expect(asksPerson(text)).toBe(false);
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
    expect(t.reminded).toBe(false);
  });

  test("the final text is what follows the last tool call", () => {
    const t = turnOf([user("go"), said("Should I read it?"), used("Read"), result(), said("Read it. "), said("All done.")]);
    expect(t.text).toBe("Read it. \n\nAll done.");
  });

  test("a typed message with text blocks counts as real; meta entries do not", () => {
    const t = turnOf([user("first"), said("a"), user([{ type: "text", text: "second" }]), user("<command>", { isMeta: true }), said("b")]);
    expect(t.text).toBe("b");
  });

  test("the guard's own reminder is part of the turn, not the start of a new one", () => {
    const t = turnOf([user("go"), bash("ls"), result(), said("Should I merge?"), user(`Stop hook feedback:\n[${MARKER}] ...`), said("No ask needed.")]);
    expect(t.reminded).toBe(true);
    expect(t.tools.map((x) => x.name)).toEqual(["Bash"]);
  });
});

describe("the transcript as Claude Code writes it", () => {
  test("the reminder arrives as a meta user entry and counts as this turn's reminder", () => {
    const t = turnOf([user("go"), said("Should I merge?"), user(`Stop hook feedback:\n[${MARKER}] raise it`, { isMeta: true }), said("No ask needed.")]);
    expect(t.reminded).toBe(true);
    expect(t.text).toBe("No ask needed.");
  });

  test("request copies (api-request-blob) are not a reminder", () => {
    const blob = { type: "api-request-blob", message: { role: "user", content: [{ type: "text", text: `Stop hook feedback: [${MARKER}]` }] } };
    expect(turnOf([user("next"), blob, said("Should I merge?")]).reminded).toBe(false);
  });
});

describe("the stop decision", () => {
  const asking = [user("look into it"), bash("ls"), result(), said("Found two fixes. Which do you want?")];

  test("main and coordinators are reminded to raise an ask", () => {
    for (const me of [root, lead]) {
      const d = decideStop(stop(), asking, me);
      expect(d.block).toBe(true);
      expect(d.block && d.reason).toContain(MARKER);
      expect(d.block && d.reason).toContain("herdr-tree ask");
    }
  });

  test("a turn that raised the ask stops", () => {
    expect(decideStop(stop(), [...asking.slice(0, 3), bash("herdr-tree ask 'Which fix?'"), result(), said("Which do you want?")], root)).toEqual({ block: false });
    expect(decideStop(stop(), [...asking.slice(0, 3), used("mcp__herdr-tree__ask"), result(), said("Which do you want?")], lead)).toEqual({ block: false });
  });

  test("a turn that asks nothing stops", () => {
    expect(decideStop(stop(), [user("go"), said("Done. Tests pass.")], root)).toEqual({ block: false });
  });

  test("workers are reminded to message their parent instead", () => {
    const d = decideStop(stop(), asking, worker);
    expect(d.block).toBe(true);
    expect(d.block && d.reason).toContain("rokid");
    expect(d.block && d.reason).toContain("SendMessage");
    expect(d.block && d.reason).not.toContain("herdr-tree ask");
  });

  test("a worker that messaged its parent stops", () => {
    expect(decideStop(stop(), [...asking.slice(0, 3), used("SendMessage", { to: "rokid", message: "?" }), result(), said("Which do you want?")], worker)).toEqual({ block: false });
  });

  test("never twice: not while a stop hook is active, nor after a reminder in this turn", () => {
    expect(decideStop(stop({ stop_hook_active: true }), asking, root)).toEqual({ block: false });
    expect(decideStop(stop(), [...asking, user(`[${MARKER}] raise it`), said("Should I? Which do you want?")], root)).toEqual({ block: false });
  });

  test("the hook's last_assistant_message wins over a transcript that lags", () => {
    const d = decideStop(stop({ last_assistant_message: "Should I push it?" }), [user("go"), said("Working on it.")], root);
    expect(d.block).toBe(true);
  });

  test("outside the tree nothing is guarded", () => {
    expect(decideStop(stop(), asking, {})).toEqual({ block: false });
  });
});

describe("hook output", () => {
  test("a stop prints nothing; a block prints the decision and reason", () => {
    expect(stopOutput({ block: false })).toBe("");
    expect(JSON.parse(stopOutput({ block: true, reason: "r" }))).toEqual({ decision: "block", reason: "r" });
  });
});
