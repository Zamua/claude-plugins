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
  if (!me || me.role === "worker") return false;
  return me.role === "root" || ask.from === me.name;
}

// A position in the log: answer time, then the ask's number. "0" is before every answer.
type Position = [string, number];
const START = "0";
const positionOf = (ask: Ask): Position => [ask.resolved ?? "", Number(ask.id.slice(1))];
const encode = ([at, n]: Position) => `${at}~${n}`;
function decode(cursor: string): Position {
  if (cursor === START) return ["", 0];
  const [at, n] = cursor.split("~");
  if (!at || !(Number(n) >= 0)) throw new Error(`Not a cursor this server gave: ${cursor}`);
  return [at, Number(n)];
}
const after = (a: Position, b: Position) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

// The answers a viewer has not yet been given after `cursor`; a null cursor starts from now
export function feed(asks: Ask[], me: Viewer | null, cursor: string | null): { events: Occurrence[]; cursor: string } {
  const seen = asks
    .filter((a) => a.status === "answered" && a.resolved && sees(a, me))
    .sort((a, b) => (after(positionOf(a), positionOf(b)) ? 1 : -1));
  if (cursor === null) return { events: [], cursor: seen.length ? encode(positionOf(seen[seen.length - 1])) : START };
  const from = decode(cursor);
  const events = seen.filter((a) => after(positionOf(a), from)).map((a) => ({
    eventId: a.id, name: ANSWERED, timestamp: a.resolved!,
    data: { id: a.id, asker: a.from, project: a.project, title: a.title, answer: a.answer ?? "" },
    cursor: encode(positionOf(a)),
  }));
  return { events, cursor: events.length ? events[events.length - 1].cursor : cursor };
}
