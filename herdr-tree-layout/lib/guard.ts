// The PreToolUse hook on SendMessage: a tree session messages only its parent and its own children.
// Names outside the tree (in-process subagents, sessions the person started by hand) pass.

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

export function decide(input: any, me: Me, live: Session[]): Decision {
  if (input?.tool_name !== "SendMessage" || !me.name) return { allow: true };
  const to = cleanName(input.tool_input?.to ?? input.tool_input?.recipient ?? "");
  const target = live.find((s) => s.name === to);
  if (!target || to === me.name) return { allow: true };
  if (to === me.parent || target.parent === me.name) return { allow: true };
  const via = me.parent ? `send it to ${me.parent}, your parent` : "send it to the coordinator it reports to";
  return {
    allow: false,
    reason: `Messages follow the tree: ${me.name} talks only to its parent and its own children. ` +
      `${target.parent ? `${to} reports to ${target.parent}` : `${to} is the root`}; ${via}.`,
  };
}

// What the hook prints: nothing to allow, a deny decision with its reason otherwise
export function hookOutput(d: Decision): string {
  if (d.allow) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: d.reason } });
}
