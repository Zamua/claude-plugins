// The per-session herdr-tree MCP server: raising and closing asks as tools, and the person's answers
// as events (SEP-3415, io.modelcontextprotocol/events, protocol 2026-07-28), push and poll.
// Another adapter over the ask domain, beside the CLI.

import { McpServer } from "@modelcontextprotocol/server";
import type { From } from "./asks";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

export interface ServerDeps {
  dir: string;
  me: From | null;
  checkMs?: number;
  heartbeatMs?: number;
}

export function createServer(deps: ServerDeps): McpServer {
  return new McpServer({ name: "herdr-tree", version: "0.1.0" });
}
