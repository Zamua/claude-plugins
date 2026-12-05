// The person's inbox: one JSON file per ask, <dir>/A<n>.json. Main and project coordinators raise
// them; the inbox answers them and the answer is typed into the asking session's chat.

import type { Role, Session } from "./tree";

export interface Ask {
  id: string;
  from: string;
  role: Role;
  project: string;
  title: string;
  detail?: string;
  options: string[];
  recommend?: number;
  links?: string[];
  created: string;
  status: "open" | "answered" | "closed";
  answer?: string;
  resolved?: string;
}

export interface NewAsk {
  title: string;
  detail?: string;
  options?: string[];
  recommend?: number;
  links?: string[];
}

export interface From {
  name: string;
  role: Role;
  project: string;
}

export async function createAsk(dir: string, input: NewAsk, from: From, now = new Date()): Promise<Ask> {
  throw new Error("not implemented");
}

export async function listAsks(dir: string, opts: { all?: boolean } = {}): Promise<Ask[]> {
  return [];
}

export async function answerAsk(dir: string, id: string, answer: string, now = new Date()): Promise<Ask> {
  throw new Error("not implemented");
}

export async function closeAsk(dir: string, id: string, now = new Date()): Promise<Ask> {
  throw new Error("not implemented");
}

// What lands in the asking session's chat once the person answers
export function deliveryText(ask: Ask): string {
  return "";
}

export function targetOf(ask: Ask, live: Session[]): string | null {
  return null;
}
