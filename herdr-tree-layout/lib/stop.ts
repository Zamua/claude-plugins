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

// The current turn from the transcript entries: back to the last message a person or agent sent
export function turnOf(_entries: any[]): Turn {
  return { text: "", tools: [], reminded: false };
}

// Does this text ask the person to do or decide something?
export function asksPerson(_text: string): boolean {
  return false;
}

export function raisedAsk(_tools: Turn["tools"]): boolean {
  return false;
}

export function decideStop(_input: any, _entries: any[], _me: { role?: Role; parent?: string }): StopDecision {
  return { block: false };
}

export function stopOutput(d: StopDecision): string {
  return "";
}
