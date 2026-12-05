// Claude Code keeps a session's transcript at <projects>/<key of its cwd>/<sid>.jsonl, with a
// <sid>/ folder beside it for some sessions. A session resumed from another folder than the one it
// last ran in (after a move, say) is looked up under the wrong key, so before resuming, the newest
// copy is put under the record's cwd. Planning is pure; the fs layer below runs it.

import { cp, readdir, stat } from "fs/promises";
import { join } from "path";

export interface Found {
  key: string; // the project folder's name under <projects>
  mtime: number;
  folder: boolean; // a <sid>/ folder sits beside the transcript
}

export interface Copy {
  from: string;
  to: string;
}

// As Claude Code names the folder: every character but a letter or digit becomes a dash
export const projectKey = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, "-");

// The copies that put the newest transcript (and its folder) under cwd's key, backing up what they
// replace as <name>.<stamp>.bak first. A tie keeps the one already in place. Nothing is deleted.
export function transcriptCopies(projects: string, sid: string, cwd: string, found: Found[], stamp: string): Copy[] {
  const key = projectKey(cwd);
  const here = found.find((f) => f.key === key);
  const newest = found.reduce<Found | null>((best, f) => (!best || f.mtime > best.mtime ? f : best), here ?? null);
  if (!newest || newest.key === key) return [];
  const at = (k: string, name: string) => join(projects, k, name);
  return [
    ...(here ? [{ from: at(key, `${sid}.jsonl`), to: at(key, `${sid}.jsonl.${stamp}.bak`) }] : []),
    ...(here?.folder ? [{ from: at(key, sid), to: at(key, `${sid}.${stamp}.bak`) }] : []),
    { from: at(newest.key, `${sid}.jsonl`), to: at(key, `${sid}.jsonl`) },
    ...(newest.folder ? [{ from: at(newest.key, sid), to: at(key, sid) }] : []),
  ];
}

const statOf = (path: string) => stat(path).catch(() => null);

// Every <projects>/*/<sid>.jsonl, with its modified time and whether a <sid>/ folder is beside it
export async function findTranscripts(projects: string, sid: string): Promise<Found[]> {
  const keys = await readdir(projects).catch(() => [] as string[]);
  const found = await Promise.all(keys.map(async (key) => {
    const file = await statOf(join(projects, key, `${sid}.jsonl`));
    if (!file?.isFile()) return null;
    const folder = await statOf(join(projects, key, sid));
    return { key, mtime: file.mtimeMs, folder: Boolean(folder?.isDirectory()) };
  }));
  return found.filter((f): f is Found => f !== null);
}

export async function placeTranscript(projects: string, sid: string, cwd: string, stamp: string): Promise<{ found: Found[]; copies: Copy[] }> {
  const found = await findTranscripts(projects, sid);
  const copies = transcriptCopies(projects, sid, cwd, found, stamp);
  for (const c of copies) await cp(c.from, c.to, { recursive: true, force: true, preserveTimestamps: true });
  return { found, copies };
}
