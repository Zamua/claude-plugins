// Messages between tree sessions: one JSON file per message in the recipient's inbox folder,
// <dir>/<recipient>/M<n>.json, and the `message.received` events (SEP-3415) read from it. Like asks,
// the folder is the log: a server needs no state of its own and replay comes free. The cursor is the
// number of the last message a reader has been given.

import { mkdir, readdir, readFile, writeFile } from "fs/promises";
import { join } from "path";

export const RECEIVED = "message.received";

export interface Message {
  id: string;
  from: string;
  to: string;
  text: string;
  created: string;
}

export interface Received {
  eventId: string;
  name: string;
  timestamp: string;
  data: { id: string; from: string; text: string };
  cursor: string;
}

const ID = /^M(\d+)\.json$/;

async function numbers(dir: string): Promise<number[]> {
  try {
    return (await readdir(dir)).map((f) => Number(ID.exec(f)?.[1])).filter((n) => n > 0);
  } catch {
    return [];
  }
}

export const inboxOf = (dir: string, name: string) => join(dir, name);

export async function sendMessage(dir: string, from: string, to: string, text: string, now = new Date()): Promise<Message> {
  const body = text?.trim();
  if (!body) throw new Error("A message needs text.");
  const inbox = inboxOf(dir, to);
  await mkdir(inbox, { recursive: true });
  // The file is created exclusively, so two messages sent at once never share an id
  for (let next = Math.max(0, ...(await numbers(inbox))) + 1; ; next++) {
    const message: Message = { id: `M${next}`, from, to, text: body, created: now.toISOString() };
    try {
      await writeFile(join(inbox, `${message.id}.json`), `${JSON.stringify(message, null, 2)}\n`, { flag: "wx" });
      return message;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
}

export async function listMessages(dir: string, name: string): Promise<Message[]> {
  const inbox = inboxOf(dir, name);
  const out: Message[] = [];
  for (const n of (await numbers(inbox)).sort((a, b) => a - b)) {
    try {
      const m = JSON.parse(await readFile(join(inbox, `M${n}.json`), "utf8"));
      if (m?.id && typeof m.text === "string") out.push(m);
    } catch {
      // A file caught mid-write is read again on the next change
    }
  }
  return out;
}

const START = "0";
const number = (m: Message) => Number(m.id.slice(1));

// The messages after `cursor` that a reader has not been given; a null cursor starts from now
export function received(messages: Message[], cursor: string | null): { events: Received[]; cursor: string } {
  const last = messages.length ? String(number(messages[messages.length - 1])) : START;
  if (cursor === null) return { events: [], cursor: last };
  if (!/^\d+$/.test(cursor)) throw new Error(`Not a cursor this server gave: ${cursor}`);
  const events = messages.filter((m) => number(m) > Number(cursor)).map((m) => ({
    eventId: m.id, name: RECEIVED, timestamp: m.created, data: { id: m.id, from: m.from, text: m.text }, cursor: String(number(m)),
  }));
  return { events, cursor: events.length ? events[events.length - 1].cursor : cursor };
}
