// Plans one `hc run` that starts a Claude session in the tree: its role, parent, model, space and tab.
// Pure: the CLI gathers the live tree, config and records, then runs what this returns.

import type { Role, Session } from "./tree";

export interface Model {
  model: string;
  effort: string;
}

export interface Caller {
  name: string;
  role: Role;
  project: string;
}

export interface Record {
  name: string;
  role: Role;
  project: string;
  cwd: string;
  sid: string;
}

export interface StartRequest {
  role?: Role;
  name: string;
  project?: string;
  cwd?: string;
  brief?: string;
  resume?: boolean;
}

export interface StartContext {
  caller: Caller | null;
  live: Session[];
  liveNames: string[];
  models: { [role in Role]: Model };
  prompts: { [role in Role]: string };
  records: { [name: string]: Record };
  cli: string;
  home: string;
  stateHome?: string;
  newId: (kind: "sp" | "tb", key: string) => string;
  uuid: () => string;
}

export interface Plan {
  hc: string[];
  record: Record;
  renames: { command: string; args: { id: string; name: string } }[];
}

export const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function renderRole(template: string, vars: { [key: string]: string }): string {
  return "";
}

export function plan(req: StartRequest, ctx: StartContext): Plan {
  return { hc: [], record: { name: req.name, role: "worker", project: "", cwd: "", sid: "" }, renames: [] };
}
