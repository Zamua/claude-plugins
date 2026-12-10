// The per-session herdr-tree MCP server, the tree's one bus: asks for the person as tools, messages
// between tree sessions as tools (send_message, list_tree), and what reaches a session as events
// (SEP-3415, io.modelcontextprotocol/events, protocol 2026-07-28), push and poll: the person's answers
// (ask.answered) and messages from other sessions (message.received). It holds no state: the asks and
// inbox folders are the log. A change in them wakes the push loop at once (a file watch), with a timer
// as the safety net.
//
// Serve it with serveStdio from @modelcontextprotocol/server/stdio, which negotiates the 2026-07-28 era
// the extension needs; a plain connect() stays on 2025-11-25, where Events is not defined.

import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import { mkdirSync, watch, type FSWatcher } from "fs";
import { dirname, join } from "path";
import * as z from "zod";
import { closeAsk, createAsk, listAsks, type From } from "./asks";
import { ANSWERED, feed } from "./events";
import { route } from "./guard";
import { inboxOf, listMessages, received, RECEIVED, sendMessage } from "./messages";
import { treeText, type Session } from "./tree";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
const SUBSCRIPTION = "io.modelcontextprotocol/subscriptionId";
const NOT_FOUND = -32023;
const INVALID_PARAMS = -32602;

export interface ServerDeps {
  // The asks folder
  dir: string;
  // The inbox folders, one per session; beside the asks folder unless given
  inbox?: string;
  me: From | null;
  // The session's parent, for the tree rule
  parent?: string;
  // The live tree, for send_message and list_tree
  live?: () => Promise<Session[]>;
  checkMs?: number;
  heartbeatMs?: number;
}

// A subscription may name its reader. A session that subscribes by its own automation (OpenCode's) has no
// other way to say whom it is for, and the server's env carries no identity, so the reader is checked
// against the session the server was started for.
const READER_SCHEMA = {
  type: "object",
  properties: { reader: { type: "string", description: "The session the events are for: its own name. Optional; any other is refused." } },
};

const ANSWERED_TYPE = {
  name: ANSWERED,
  description: "The person answered an ask in their inbox. Main receives every answer; a coordinator, answers to its own asks.",
  delivery: ["push", "poll"],
  inputSchema: READER_SCHEMA,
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

const RECEIVED_TYPE = {
  name: RECEIVED,
  description: "Another tree session sent you a message (its parent or one of its children).",
  delivery: ["push", "poll"],
  inputSchema: READER_SCHEMA,
  payloadSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "The message's id in your inbox, M<n>" },
      from: { type: "string", description: "The session that sent it" },
      text: { type: "string" },
    },
    required: ["id", "from", "text"],
  },
};

const subscription = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional(), cursor: z.string().nullable().optional() }).passthrough();

// Watches folders for a change: wait() ends at the first one after the last wait, at the timer, or at
// the abort, whichever comes first. A change between two waits is not lost.
function watchFolders(folders: string[]) {
  let changed = false;
  let wake: (() => void) | null = null;
  const watchers: FSWatcher[] = [];
  for (const folder of folders) {
    try {
      mkdirSync(folder, { recursive: true });
      watchers.push(watch(folder, () => {
        changed = true;
        wake?.();
      }));
    } catch {
      // Without a watch the timer still checks
    }
  }
  return {
    wait(ms: number, signal: AbortSignal): Promise<void> {
      if (changed || signal.aborted) {
        changed = false;
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = null;
          changed = false;
          resolve();
        };
        const timer = setTimeout(done, ms);
        wake = done;
        signal.addEventListener("abort", done, { once: true });
      });
    },
    close: () => watchers.forEach((w) => w.close()),
  };
}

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
  const inbox = deps.inbox ?? join(dirname(dir), "inbox");
  const live = deps.live ?? (async () => { throw new Error("The live tree is not available to this server."); });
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

  mcp.registerTool("send_message", {
    description: "Message another tree session: your parent or one of your own children. It arrives as a message.received event, and nothing comes back unless it replies.",
    inputSchema: z.object({ to: z.string().describe("The session's name, as list_tree shows it"), text: z.string() }),
  }, ({ to, text }) => tool(async () => {
    if (!me) throw new Error("send_message runs inside a tree session (TREE_NAME and TREE_ROLE are not set).");
    const target = to.trim();
    const ruled = route(target, { name: me.name, parent: deps.parent }, await live());
    if (!ruled.allow) throw new Error(ruled.reason);
    const sent = await sendMessage(inbox, me.name, target, text);
    return `${sent.id} sent to ${target}.`;
  }));

  mcp.registerTool("list_tree", {
    description: "The live tree of sessions with each one's name, role and status.",
    inputSchema: z.object({}),
  }, () => tool(async () => treeText(await live())));

  // Each events/* request names one event type: the answers a coordinator or Main may see, and the
  // messages sent to this session
  const kinds: { [name: string]: { type: object; read: (cursor: string | null) => Promise<{ events: any[]; cursor: string }> } } = {
    ...(me?.role === "worker" ? {} : { [ANSWERED]: { type: ANSWERED_TYPE, read: async (c) => feed(await listAsks(dir, { all: true }), me, c) } }),
    ...(me ? { [RECEIVED]: { type: RECEIVED_TYPE, read: async (c) => received(await listMessages(inbox, me.name), c) } } : {}),
  };
  const known = (name: string) => {
    if (!kinds[name]) throw new ProtocolError(NOT_FOUND, `No event type ${name}.`, { kind: "event" });
    return kinds[name];
  };
  const forMe = (params: any) => {
    const reader = params?.arguments?.reader;
    if (reader !== undefined && reader !== me?.name) throw new ProtocolError(INVALID_PARAMS, `This server is for ${me?.name ?? "no session"}, not ${reader}.`);
  };
  const read = async (name: string, cursor: string | null) => {
    try {
      return await known(name).read(cursor);
    } catch (e: any) {
      if (e instanceof ProtocolError) throw e;
      throw new ProtocolError(INVALID_PARAMS, String(e?.message ?? e));
    }
  };

  mcp.server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().optional() }).passthrough().optional() }, async () =>
    ({ resultType: "complete", events: Object.values(kinds).map((k) => k.type) }) as any);

  mcp.server.setRequestHandler("events/poll", { params: subscription }, async (params: any) => {
    forMe(params);
    const got = await read(params.name, params.cursor ?? null);
    return { resultType: "complete", events: got.events, cursor: got.cursor, truncated: false, hasMore: false, nextPollMs: checkMs } as any;
  });

  // Push: confirm, then read again whenever the asks or inbox folder changes (or every checkMs) until
  // the client cancels, with a heartbeat whenever heartbeatMs passes quietly
  mcp.server.setRequestHandler("events/stream", { params: subscription }, async (params: any, ctx: any) => {
    const name: string = params.name;
    forMe(params);
    known(name);
    const meta = { [SUBSCRIPTION]: ctx.mcpReq.id };
    const signal: AbortSignal = ctx.mcpReq.signal;
    const folders = [dir, ...(me ? [inboxOf(inbox, me.name)] : [])];
    const changes = watchFolders(folders);
    try {
      // A cursor resumes: what came after it is replayed by the first check. null starts from now.
      let cursor: string = params.cursor ? (await read(name, params.cursor), params.cursor) : (await read(name, null)).cursor;
      const notify = (method: string, p: object) => ctx.mcpReq.notify({ method, params: { ...p, _meta: meta } });
      await notify("notifications/events/active", { cursor, truncated: false, heartbeatMs });
      let quiet = Date.now();
      while (!signal.aborted) {
        const got = await read(name, cursor).catch(() => ({ events: [] as any[], cursor }));
        for (const e of got.events) await notify("notifications/events/event", e);
        cursor = got.cursor;
        if (got.events.length) quiet = Date.now();
        else if (Date.now() - quiet >= heartbeatMs) {
          await notify("notifications/events/heartbeat", { cursor });
          quiet = Date.now();
        }
        await changes.wait(checkMs, signal);
      }
    } finally {
      changes.close();
    }
    return { resultType: "complete", _meta: meta } as any;
  });

  mcp.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} } } as any);
  return mcp;
}
