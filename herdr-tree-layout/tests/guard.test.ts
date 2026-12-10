import { describe, expect, test } from "bun:test";
import { cleanName, decide, hookOutput, route } from "../lib/guard";
import type { Session } from "../lib/tree";

const s = (name: string, role: Session["role"], project: string, parent: string): Session => ({
  address: `t-${name}`, name, role, project, parent, space: "sp", tab: "tb", status: "idle", created: 0,
});
const live = [
  s("main", "root", "main", ""),
  s("rokid", "project", "rokid", "main"),
  s("inkframe", "project", "inkframe", "main"),
  s("rokid-sdk", "worker", "rokid", "rokid"),
  s("rokid-ui", "worker", "rokid", "rokid"),
];
const send = (to: string) => ({ tool_name: "SendMessage", tool_input: { to, message: "hi" } });

describe("messages follow the tree", () => {
  const ok = { allow: true };
  test("a worker messages its coordinator", () => {
    expect(route("rokid", { name: "rokid-sdk", parent: "rokid" }, live)).toEqual(ok);
  });

  test("a coordinator messages its workers and main", () => {
    expect(route("rokid-sdk", { name: "rokid", parent: "main" }, live)).toEqual(ok);
    expect(route("main", { name: "rokid", parent: "main" }, live)).toEqual(ok);
  });

  test("main messages its coordinators", () => {
    expect(route("inkframe", { name: "main", parent: "" }, live)).toEqual(ok);
  });

  test("main cannot skip a coordinator to reach a worker", () => {
    const d = route("rokid-sdk", { name: "main", parent: "" }, live);
    expect(d.allow).toBe(false);
    expect(!d.allow && d.reason).toMatch(/Messages follow the tree: main talks only to its parent and its own children. rokid-sdk reports to rokid/);
  });

  test("a worker cannot skip its coordinator to reach main", () => {
    const d = route("main", { name: "rokid-sdk", parent: "rokid" }, live);
    expect(d.allow).toBe(false);
    expect(!d.allow && d.reason).toMatch(/main is the root; send it to rokid, your parent/);
  });

  test("siblings and other branches go through the parent", () => {
    expect(route("rokid-ui", { name: "rokid-sdk", parent: "rokid" }, live).allow).toBe(false);
    expect(route("inkframe", { name: "rokid", parent: "main" }, live).allow).toBe(false);
  });

  test("a name that is not a running session, or the sender itself, is refused", () => {
    expect(route("a1b2c3", { name: "rokid-sdk", parent: "rokid" }, live).allow).toBe(false);
    expect(route("rokid-sdk", { name: "rokid-sdk", parent: "rokid" }, live).allow).toBe(false);
  });
});

describe("the SendMessage hook points tree sessions at send_message", () => {
  const me = { name: "rokid-sdk", parent: "rokid" };

  test("a send to a tree session is denied, whether the tree rule would allow it or not", () => {
    for (const to of ["rokid", "rokid-ui", "main"]) {
      const d = decide(send(to), me, live);
      expect(d.allow).toBe(false);
      expect(!d.allow && d.reason).toContain("mcp__herdr-tree__send_message");
    }
  });

  test("a send the tree rule would refuse also says why", () => {
    const d = decide(send("main"), me, live);
    expect(!d.allow && d.reason).toMatch(/send it to rokid, your parent/);
    const fine = decide(send("rokid"), me, live);
    expect(!fine.allow && fine.reason).not.toMatch(/Messages follow the tree/);
  });

  test("names outside the tree pass: subagents and hand-started sessions", () => {
    expect(decide(send("a1b2c3"), me, live)).toEqual({ allow: true });
  });

  test("a session outside the tree is not guarded", () => {
    expect(decide(send("rokid-sdk"), {}, live)).toEqual({ allow: true });
  });

  test("other tools pass", () => {
    expect(decide({ tool_name: "Bash", tool_input: {} }, { name: "main", parent: "" }, live)).toEqual({ allow: true });
  });

  test("a ListAgents ref after the name is ignored", () => {
    expect(cleanName("rokid-sdk [44b4da]")).toBe("rokid-sdk");
    expect(decide(send("rokid-sdk [44b4da]"), { name: "main", parent: "" }, live).allow).toBe(false);
  });

  test("the recipient field counts when to is missing", () => {
    const input = { tool_name: "SendMessage", tool_input: { recipient: "rokid-sdk", message: "hi" } };
    expect(decide(input, { name: "main", parent: "" }, live).allow).toBe(false);
  });
});

describe("hook output", () => {
  test("an allowed send prints nothing", () => {
    expect(hookOutput({ allow: true })).toBe("");
  });

  test("a blocked send denies with its reason", () => {
    expect(JSON.parse(hookOutput({ allow: false, reason: "no" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "no" },
    });
  });
});
