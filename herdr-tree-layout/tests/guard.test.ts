import { describe, expect, test } from "bun:test";
import { cleanName, decide, hookOutput } from "../lib/guard";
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
  test("a worker messages its coordinator", () => {
    expect(decide(send("rokid"), { name: "rokid-sdk", parent: "rokid" }, live)).toEqual({ allow: true });
  });

  test("a coordinator messages its workers and main", () => {
    expect(decide(send("rokid-sdk"), { name: "rokid", parent: "main" }, live)).toEqual({ allow: true });
    expect(decide(send("main"), { name: "rokid", parent: "main" }, live)).toEqual({ allow: true });
  });

  test("main messages its coordinators", () => {
    expect(decide(send("inkframe"), { name: "main", parent: "" }, live)).toEqual({ allow: true });
  });

  test("main cannot skip a coordinator to reach a worker", () => {
    const d = decide(send("rokid-sdk"), { name: "main", parent: "" }, live);
    expect(d.allow).toBe(false);
    expect(!d.allow && d.reason).toMatch(/rokid-sdk reports to rokid/);
  });

  test("a worker cannot skip its coordinator to reach main", () => {
    const d = decide(send("main"), { name: "rokid-sdk", parent: "rokid" }, live);
    expect(d.allow).toBe(false);
    expect(!d.allow && d.reason).toMatch(/send it to rokid/);
  });

  test("siblings and other branches go through the parent", () => {
    expect(decide(send("rokid-ui"), { name: "rokid-sdk", parent: "rokid" }, live).allow).toBe(false);
    expect(decide(send("inkframe"), { name: "rokid", parent: "main" }, live).allow).toBe(false);
  });

  test("names outside the tree pass: subagents and hand-started sessions", () => {
    expect(decide(send("a1b2c3"), { name: "rokid-sdk", parent: "rokid" }, live)).toEqual({ allow: true });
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
