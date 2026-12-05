// The live tree as herdr-core sees it: every live terminal labelled tree.role, read from `hc get`.

export type Role = "root" | "project" | "worker";

export interface Session {
  address: string;
  name: string;
  role: Role;
  project: string;
  parent: string;
  space: string;
  tab: string;
  status: string;
  created: number;
}

export const ROLES: Role[] = ["root", "project", "worker"];

// A herdr-core terminal (`hc get --json`) as a tree session, or null when it is not one
export function sessionOf(t: any): Session | null {
  const l = t?.labels ?? {};
  if (t?.state !== "live" || !ROLES.includes(l["tree.role"])) return null;
  return {
    address: t.address,
    name: l["tree.name"] ?? t.name ?? t.address,
    role: l["tree.role"],
    project: l["tree.project"] ?? "",
    parent: l["tree.parent"] ?? "",
    space: l["herdr.space"] ?? "",
    tab: l["herdr.tab"] ?? "",
    status: (typeof t.status === "object" ? t.status?.state : t.status) ?? "idle",
    created: t.created_ms ?? 0,
  };
}

export const sessionsOf = (terminals: any[]): Session[] => terminals.map(sessionOf).filter((s): s is Session => s !== null);

// The newest live session of a role in a project: a restart leaves the old one briefly alive
export function newest(live: Session[], role: Role, project?: string): Session | null {
  return live
    .filter((s) => s.role === role && (project === undefined || s.project === project))
    .sort((a, b) => b.created - a.created)[0] ?? null;
}
