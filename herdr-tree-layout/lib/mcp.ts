// The per-session herdr-tree MCP server: raising and closing asks as tools, and the person's answers
// as events (SEP-3415, io.modelcontextprotocol/events, protocol 2026-07-28), push and poll.
// Another adapter over the ask domain, beside the CLI. It holds no state: the asks folder is the log.
//
// Serve it with serveStdio from @modelcontextprotocol/server/stdio, which negotiates the 2026-07-28 era
// the extension needs; a plain connect() stays on 2025-11-25, where Events is not defined.

import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import * as z from "zod";
import { closeAsk, createAsk, listAsks, type From } from "./asks";
import { ANSWERED, feed } from "./events";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const SUBSCRIPTION = "io.modelcontextprotocol/subscriptionId";
const NOT_FOUND = -32023;
const INVALID_PARAMS = -32602;

export interface ServerDeps {
  dir: string;
  me: From | null;
  checkMs?: number;
  heartbeatMs?: number;
}

const ANSWERED_TYPE = {
  name: ANSWERED,
  description: "The person answered an ask in their inbox. Main receives every answer; a coordinator, answers to its own asks.",
  delivery: ["push", "poll"],
  inputSchema: { type: "object", properties: {} },
  payloadSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "The ask's id, A<n>" },
      asker: { type: "string", description: "The session that raised the ask" },
      project: { type: "string" },
      title: { type: "string", description: "The question" },
      answer: { type: "string", description: "What the person answered" },
    },
    required: ["id", "asker", "project", "title", "answer"],
  },
};

const subscription = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional(), cursor: z.string().nullable().optional() }).passthrough();

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError } : {}) });
const tool = async (f: () => Promise<string>) => {
  try {
    return text(await f());
  } catch (e: any) {
    return text(String(e?.message ?? e), true);
  }
};

export function createServer(deps: ServerDeps): McpServer {
  const { dir, me } = deps;
  const checkMs = deps.checkMs ?? 1000;
  const heartbeatMs = deps.heartbeatMs ?? 30000;
  const mcp = new McpServer({ name: "herdr-tree", version: "0.1.0" });

  mcp.registerTool("ask", {
    description: "Raise an ask in the person's inbox: a question only they can decide. Their answer arrives as an ask.answered event.",
    inputSchema: z.object({
      title: z.string().describe("The question, in one line"),
      detail: z.string().optional(),
      options: z.array(z.string()).optional(),
      recommend: z.number().int().optional().describe("Which option you recommend, by number from 1"),
      links: z.array(z.string()).optional(),
    }),
  }, (input) => tool(async () => {
    if (!me) throw new Error("ask runs inside a tree session (TREE_NAME and TREE_ROLE are not set).");
    const ask = await createAsk(dir, input, me);
    return `${ask.id} is in the person's inbox. Their answer arrives as an ask.answered event. If they answer in chat instead, close it with close_ask.`;
  }));

  mcp.registerTool("close_ask", {
    description: "Withdraw an ask the person answered some other way, such as in chat.",
    inputSchema: z.object({ id: z.string().describe("The ask's id, A<n>") }),
  }, ({ id }) => tool(async () => `${(await closeAsk(dir, id)).id} closed.`));

  // Each events/* request names one event type; this server has one
  const known = (name: string) => {
    if (name !== ANSWERED) throw new ProtocolError(NOT_FOUND, `No event type ${name}.`, { kind: "event" });
  };
  const read = async (cursor: string | null) => {
    try {
      return feed(await listAsks(dir, { all: true }), me, cursor);
    } catch (e: any) {
      throw new ProtocolError(INVALID_PARAMS, String(e?.message ?? e));
    }
  };

  mcp.server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().optional() }).passthrough().optional() }, async () =>
    ({ resultType: "complete", events: [ANSWERED_TYPE] }) as any);

  mcp.server.setRequestHandler("events/poll", { params: subscription }, async (params: any) => {
    known(params.name);
    const got = await read(params.cursor ?? null);
    return { resultType: "complete", events: got.events, cursor: got.cursor, truncated: false, hasMore: false, nextPollMs: checkMs } as any;
  });

  // Push: confirm, then check the folder every checkMs until the client cancels, with a heartbeat
  // whenever heartbeatMs passes quietly
  mcp.server.setRequestHandler("events/stream", { params: subscription }, async (params: any, ctx: any) => {
    known(params.name);
    const meta = { [SUBSCRIPTION]: ctx.mcpReq.id };
    const signal: AbortSignal = ctx.mcpReq.signal;
    // A cursor resumes: what came after it is replayed by the first check. null starts from now.
    let cursor: string = params.cursor ? (await read(params.cursor), params.cursor) : (await read(null)).cursor;
    const notify = (method: string, p: object) => ctx.mcpReq.notify({ method, params: { ...p, _meta: meta } });
    await notify("notifications/events/active", { cursor, truncated: false, heartbeatMs });
    let quiet = Date.now();
    while (!signal.aborted) {
      const got = await read(cursor).catch(() => ({ events: [], cursor }));
      for (const e of got.events) await notify("notifications/events/event", e);
      cursor = got.cursor;
      if (got.events.length) quiet = Date.now();
      else if (Date.now() - quiet >= heartbeatMs) {
        await notify("notifications/events/heartbeat", { cursor });
        quiet = Date.now();
      }
      await new Promise<void>((r) => {
        const t = setTimeout(r, checkMs);
        signal.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
      });
    }
    return { resultType: "complete", _meta: meta } as any;
  });

  mcp.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} } } as any);
  return mcp;
}
