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
  return to;
}

export function decide(input: any, me: Me, live: Session[]): Decision {
  return { allow: true };
}

// What the hook prints: nothing to allow, a deny decision with its reason otherwise
export function hookOutput(d: Decision): string {
  return "";
}
