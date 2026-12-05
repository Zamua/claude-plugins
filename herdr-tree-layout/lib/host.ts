// Everything outside this process: herdr-core (`hc`), the Herdr app, and where the tree keeps its files.

import { existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { sessionsOf, type Session } from "./tree";

const HOME = process.env.HOME ?? homedir();
const local = (name: string) => (existsSync(join(HOME, ".local/bin", name)) ? join(HOME, ".local/bin", name) : name);

export const paths = {
  home: HOME,
  state: process.env.HERDR_TREE_HOME ?? join(HOME, ".local/state/herdr-tree"),
  config: process.env.HERDR_TREE_CONFIG ?? join(HOME, ".config/herdr-tree/config.json"),
  roles: join(import.meta.dir, "..", "roles"),
  cli: process.env.HERDR_TREE_CLI ?? join(import.meta.dir, "..", "bin", "herdr-tree"),
  hc: process.env.HC_BIN ?? local("hc"),
  app: process.env.HERDR_APP_BIN ?? local("herdr-app"),
  // Claude Code's transcripts, one folder per working folder
  transcripts: join(process.env.CLAUDE_CONFIG_DIR ?? join(HOME, ".claude"), "projects"),
};
export const asksDir = () => join(paths.state, "asks");
export const recordsDir = () => join(paths.state, "sessions");

export async function run(cmd: string, args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const p = Bun.spawn([cmd, ...args], { stdin: input === undefined ? "ignore" : new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr };
}

export async function hc(args: string[]): Promise<any> {
  const r = await run(paths.hc, args);
  if (r.code !== 0) throw new Error(`hc ${args[0]}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

// Every live terminal, and the tree sessions among them. `hc ls` leaves labels out, so each is read whole.
export async function live(): Promise<{ names: string[]; sessions: Session[]; spaces: string[]; tabs: string[] }> {
  const ls = (await hc(["ls", "--json"]))?.terminals ?? [];
  const full = await Promise.all(ls.filter((t: any) => t.state === "live").map((t: any) => hc(["get", t.address, "--json"]).catch(() => null)));
  const terms = full.filter(Boolean);
  const label = (k: string) => [...new Set(terms.map((t: any) => t.labels?.[k]).filter(Boolean))] as string[];
  return { names: terms.map((t: any) => t.name).filter(Boolean), sessions: sessionsOf(terms), spaces: label("herdr.space"), tabs: label("herdr.tab") };
}

// A Herdr app command; the app may be closed, so a failure is only reported back
export async function app(command: string, args: object): Promise<boolean> {
  try {
    return (await run(paths.app, ["do", command, JSON.stringify(args)])).code === 0;
  } catch {
    return false;
  }
}
