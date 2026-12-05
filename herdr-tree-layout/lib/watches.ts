// Whether a session's mcp-events polyfill already watches herdr-tree's ask.answered, read-only from
// its state. AgentPolyfill c7c888b keeps watches per project folder, not per Claude session:
// <MCP_EVENTS_STATE>/projects/<sha256(folder) first 16 hex>/watches.json (core/src/store.ts:3-4,
// 22-24, 106-126), and resumes them when an interactive session starts (mod/hooks/register.ts:398-407,
// src/helper.ts:87, 367). Native Events support in Claude Code makes this unnecessary.

import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join, resolve } from "path";

export function isWatching(state: string, cwd: string): boolean {
  const key = createHash("sha256").update(resolve(cwd)).digest("hex").slice(0, 16);
  try {
    const saved = JSON.parse(readFileSync(join(state, "projects", key, "watches.json"), "utf8"));
    return (saved?.watches ?? []).some((w: any) => w?.server === "herdr-tree" && w?.event === "ask.answered" && w?.status !== "ended");
  } catch {
    return false;
  }
}
