// Answered asks as events (SEP-3415 `ask.answered`), read straight from the asks folder: the folder is
// the event log, so a server needs no state of its own and replay comes free. The cursor is the
// position of the last answer a reader has been given: its answer time and id.

import type { Ask } from "./asks";
import type { Role } from "./tree";

export const ANSWERED = "ask.answered";

export interface Viewer {
  name: string;
  role: Role;
}

export interface Occurrence {
  eventId: string;
  name: string;
  timestamp: string;
  data: { id: string; asker: string; project: string; title: string; answer: string };
  cursor: string;
}

// Main sees every answer the person gives; a coordinator sees answers to its own asks
export function sees(ask: Ask, me: Viewer | null): boolean {
  return false;
}

// The answers a viewer has not yet been given after `cursor`; a null cursor starts from now
export function feed(asks: Ask[], me: Viewer | null, cursor: string | null): { events: Occurrence[]; cursor: string } {
  return { events: [], cursor: "" };
}
