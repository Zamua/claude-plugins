// Whether a session's mcp-events polyfill already watches all of herdr-tree's given events, read-only from
// its state. AgentPolyfill c7c888b keeps watches per project folder, not per Claude session:
// <MCP_EVENTS_STATE>/projects/<sha256(folder) first 16 hex>/watches.json (core/src/store.ts:3-4,
// 22-24, 106-126), and resumes them when an interactive session starts (mod/hooks/register.ts:398-407,
// src/helper.ts:87, 367). Native Events support in Claude Code makes this unnecessary.

import { createHash } from "crypto";
import { readFileSync, realpathSync } from "fs";
import { join, resolve } from "path";

// Watch statuses (core/src/store.ts:70): starting, active, retrying, error, ended, elsewhere. A
// changed server stops a watch with "error" (core/src/watcher.ts:373, 429-431); the rest still run.
const STOPPED = ["error", "ended"];

export function isWatching(state: string, cwd: string, events: string[]): boolean {
  // Claude Code gives the helper CLAUDE_PROJECT_DIR with symlinks resolved, and the key is its hash
  let dir = resolve(cwd);
  try {
    dir = realpathSync(dir);
  } catch {
    // A folder that is gone keys as written
  }
  const key = createHash("sha256").update(dir).digest("hex").slice(0, 16);
  try {
    const saved = JSON.parse(readFileSync(join(state, "projects", key, "watches.json"), "utf8"));
    const running = (saved?.watches ?? []).filter((w: any) => w?.server === "herdr-tree" && !STOPPED.includes(w?.status)).map((w: any) => w?.event);
    return events.every((e) => running.includes(e));
  } catch {
    return false;
  }
}
