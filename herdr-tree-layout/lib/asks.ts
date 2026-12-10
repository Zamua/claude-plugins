// The person's inbox: one JSON file per ask, <dir>/A<n>.json. Main and project coordinators raise
// them; the inbox answers them, and each answer reaches the asker and Main as an ask.answered event (lib/mcp.ts).

import { mkdir, readdir, readFile, rename, writeFile } from "fs/promises";
import { join } from "path";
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

const ID = /^A(\d+)\.json$/;

async function ids(dir: string): Promise<number[]> {
  try {
    return (await readdir(dir)).map((f) => Number(ID.exec(f)?.[1])).filter((n) => n > 0);
  } catch {
    return [];
  }
}

export async function createAsk(dir: string, input: NewAsk, from: From, now = new Date()): Promise<Ask> {
  if (from.role === "worker") throw new Error("Workers ask their coordinator, not the person: message your parent.");
  const title = input.title?.trim();
  if (!title) throw new Error("An ask needs a title: the question in one line.");
  const options = (input.options ?? []).map((o) => o.trim()).filter(Boolean);
  if (input.recommend !== undefined && !(input.recommend >= 1 && input.recommend <= options.length)) {
    throw new Error(`--recommend names an option by number, 1 to ${options.length}.`);
  }
  await mkdir(dir, { recursive: true });
  // The file is created exclusively, so two asks raised at once never share an id
  for (let next = Math.max(0, ...(await ids(dir))) + 1; ; next++) {
    const ask: Ask = {
      id: `A${next}`, from: from.name, role: from.role, project: from.project, title,
      ...(input.detail?.trim() ? { detail: input.detail.trim() } : {}),
      options, ...(input.recommend !== undefined ? { recommend: input.recommend } : {}),
      links: input.links ?? [], created: now.toISOString(), status: "open",
    };
    try {
      await writeFile(join(dir, `${ask.id}.json`), `${JSON.stringify(ask, null, 2)}\n`, { flag: "wx" });
      return ask;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
}

export async function listAsks(dir: string, opts: { all?: boolean } = {}): Promise<Ask[]> {
  const asks: Ask[] = [];
  for (const n of await ids(dir)) {
    try {
      const a = JSON.parse(await readFile(join(dir, `A${n}.json`), "utf8"));
      if (a?.id && (opts.all || a.status === "open")) asks.push(a);
    } catch {
      // A file caught mid-write is read again next time
    }
  }
  return asks.sort((a, b) => Date.parse(a.created) - Date.parse(b.created) || Number(a.id.slice(1)) - Number(b.id.slice(1)));
}

async function resolve(dir: string, id: string, change: Partial<Ask>): Promise<Ask> {
  const path = join(dir, `${id}.json`);
  let ask: Ask;
  try {
    ask = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error(`No ask ${id}.`);
  }
  if (ask.status !== "open") throw new Error(`${id} is already ${ask.status}.`);
  const done = { ...ask, ...change };
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(done, null, 2)}\n`);
  await rename(tmp, path);
  return done;
}

export function answerAsk(dir: string, id: string, answer: string, now = new Date()): Promise<Ask> {
  return resolve(dir, id, { status: "answered", answer, resolved: now.toISOString() });
}

export function closeAsk(dir: string, id: string, now = new Date()): Promise<Ask> {
  return resolve(dir, id, { status: "closed", resolved: now.toISOString() });
}

// Who learns of an answer: the session that asked, and Main, which hears of every answer the person
// gives. One reader per session, so Main asking reads its answer once.
export interface Reader {
  session: Session;
  asker: boolean;
}

export function audience(ask: Ask, live: Session[]): Reader[] {
  const newest = (match: (s: Session) => boolean) => live.filter(match).sort((a, b) => b.created - a.created)[0];
  const asker = newest((s) => s.name === ask.from);
  const root = newest((s) => s.role === "root");
  return [
    ...(asker ? [{ session: asker, asker: true }] : []),
    ...(root && root.address !== asker?.address ? [{ session: root, asker: false }] : []),
  ];
}

export interface Delivered {
  name: string;
  address: string | null;
  asker: boolean;
  delivered: boolean;
}

// Who will receive an answer: the answer is already in the asks folder, which each reader's herdr-tree
// MCP server (lib/mcp.ts) reads and pushes as an ask.answered event, so a running reader gets it. The
// asker not running is reported first.
export function deliveries(ask: Ask, live: Session[]): Delivered[] {
  const readers = audience(ask, live);
  const out: Delivered[] = readers.map(({ session, asker }) => ({ name: session.name, address: session.address, asker, delivered: true }));
  return readers.some((r) => r.asker) ? out : [{ name: ask.from, address: null, asker: true, delivered: false }, ...out];
}
