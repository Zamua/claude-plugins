// The tree rule for messages: a session messages only its parent and its own children. The server's
// send_message enforces it (route); the PreToolUse hook on SendMessage points tree sessions there.

import type { Session } from "./tree";

export type Decision = { allow: true } | { allow: false; reason: string };

export interface Me {
  name?: string;
  parent?: string;
}

// ListAgents prints a name as `name [ref]`; the ref is not part of the name
export function cleanName(to: string): string {
  return String(to ?? "").replace(/\s*\[[^\]]*\]\s*$/, "").trim();
}

// The tree rule, enforced where messages are sent (the server's send_message): a session messages
// only its parent and its own children, and only a session that is running.
export function route(to: string, me: Me, live: Session[]): Decision {
  const target = live.find((s) => s.name === to);
  if (!target) return { allow: false, reason: `No session named ${to || "(none)"} is running in the tree: list_tree shows who is.` };
  if (to === me.name) return { allow: false, reason: "That is you: send_message reaches other sessions." };
  if (to === me.parent || target.parent === me.name) return { allow: true };
  const via = me.parent ? `send it to ${me.parent}, your parent` : "send it to the coordinator it reports to";
  return {
    allow: false,
    reason: `Messages follow the tree: ${me.name} talks only to its parent and its own children. ` +
      `${target.parent ? `${to} reports to ${target.parent}` : `${to} is the root`}; ${via}.`,
  };
}

export const SEND_TOOL = "mcp__herdr-tree__send_message";

// The hook on Claude Code's SendMessage: a tree session reaches other tree sessions through the
// server's send_message, so a send to one is denied, pointing there. Names outside the tree
// (in-process subagents, sessions the person started by hand) pass.
export function decide(input: any, me: Me, live: Session[]): Decision {
  if (input?.tool_name !== "SendMessage" || !me.name) return { allow: true };
  const to = cleanName(input.tool_input?.to ?? input.tool_input?.recipient ?? "");
  if (!live.some((s) => s.name === to) || to === me.name) return { allow: true };
  const ruled = route(to, me, live);
  return {
    allow: false,
    reason: `Tree sessions message each other with the ${SEND_TOOL} tool (to, text), not SendMessage.` +
      `${ruled.allow ? "" : ` ${ruled.reason}`}`,
  };
}

// What the hook prints: nothing to allow, a deny decision with its reason otherwise
export function hookOutput(d: Decision): string {
  if (d.allow) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: d.reason } });
}
