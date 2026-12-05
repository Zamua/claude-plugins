import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { mkdtemp } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import * as z from "zod";
import { answerAsk, createAsk, listAsks, type From } from "../lib/asks";
import { createServer, EVENTS_EXTENSION } from "../lib/mcp";

const main: From = { name: "main", role: "root", project: "main" };
const rokid: From = { name: "rokid", role: "project", project: "rokid" };
const other: From = { name: "other", role: "project", project: "other" };
let dir = "";
let clients: Client[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "mcp-"));
});
afterEach(async () => {
  await Promise.all(clients.map((c) => c.close().catch(() => {})));
  clients = [];
});

// The official client, as the events polyfill (and later Claude Code itself) connects: era negotiation
// in auto mode, declaring the Events extension
async function connect(me: From | null) {
  const [server, client] = InMemoryTransport.createLinkedPair();
  serveStdio(() => createServer({ dir, me, checkMs: 10, heartbeatMs: 1000 }), { transport: server as any });
  const notes: any[] = [];
  const c = new Client({ name: "test", version: "1" }, { capabilities: { extensions: { [EVENTS_EXTENSION]: {} } }, versionNegotiation: { mode: "auto" } } as any);
  c.fallbackNotificationHandler = async (n: any) => void notes.push(n);
  await c.connect(client);
  clients.push(c);
  const request = (method: string, params: object, signal?: AbortSignal) => (c as any).request({ method, params }, z.any(), { signal, timeout: 60000 });
  return { c, notes, request };
}

const until = async (check: () => boolean, ms = 2000) => {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(10)) if (Date.now() > end) throw new Error("timed out");
};

describe("the server", () => {
  test("speaks 2026-07-28 and advertises the Events extension", async () => {
    const { c } = await connect(rokid);
    expect(c.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(c.getServerCapabilities()?.extensions?.[EVENTS_EXTENSION]).toEqual({});
  });

  test("lists ask.answered for push and poll", async () => {
    const { request } = await connect(rokid);
    const list = await request("events/list", {});
    expect(list.resultType).toBe("complete");
    expect(list.events.map((e: any) => [e.name, e.delivery])).toEqual([["ask.answered", ["push", "poll"]]]);
    expect(list.events[0].payloadSchema.properties).toHaveProperty("answer");
  });
});

describe("asks as tools", () => {
  test("ask raises one from this session, close_ask withdraws it", async () => {
    const { c } = await connect(rokid);
    const raised = await c.callTool({ name: "ask", arguments: { title: "Ship?", options: ["yes", "no"], recommend: 1 } });
    expect(raised.isError).toBeFalsy();
    expect(await listAsks(dir)).toMatchObject([{ id: "A1", from: "rokid", title: "Ship?", options: ["yes", "no"], recommend: 1 }]);
    expect((await c.callTool({ name: "close_ask", arguments: { id: "A1" } })).isError).toBeFalsy();
    expect(await listAsks(dir)).toEqual([]);
  });

  test("the domain's refusals come back as tool errors", async () => {
    const { c } = await connect({ name: "w", role: "worker", project: "rokid" });
    const r: any = await c.callTool({ name: "ask", arguments: { title: "x" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/workers ask their coordinator/i);
  });
});

describe("answers as events", () => {
  test("poll: from now, then each answer this session may see", async () => {
    const { request } = await connect(rokid);
    const first = await request("events/poll", { name: "ask.answered", arguments: {}, cursor: null });
    expect(first).toMatchObject({ resultType: "complete", events: [], truncated: false, hasMore: false });
    const mine = await createAsk(dir, { title: "Mine?" }, rokid);
    const theirs = await createAsk(dir, { title: "Theirs?" }, other);
    await answerAsk(dir, theirs.id, "no");
    await answerAsk(dir, mine.id, "yes");
    const next = await request("events/poll", { name: "ask.answered", arguments: {}, cursor: first.cursor });
    expect(next.events.map((e: any) => [e.eventId, e.data.answer])).toEqual([[mine.id, "yes"]]);
    expect(next.nextPollMs).toBeGreaterThan(0);
  });

  test("Main's server yields every answer", async () => {
    const { request } = await connect(main);
    const { cursor } = await request("events/poll", { name: "ask.answered", arguments: {}, cursor: null });
    const a = await createAsk(dir, { title: "Theirs?" }, other);
    await answerAsk(dir, a.id, "no");
    expect((await request("events/poll", { name: "ask.answered", arguments: {}, cursor })).events.map((e: any) => e.data.asker)).toEqual(["other"]);
  });

  test("push: active, then each answer as it is given, tagged with the stream's id", async () => {
    const { notes, request } = await connect(rokid);
    const stop = new AbortController();
    const stream = request("events/stream", { name: "ask.answered", arguments: {}, cursor: null }, stop.signal).catch(() => "ended");
    await until(() => notes.some((n) => n.method === "notifications/events/active"));
    const a = await createAsk(dir, { title: "Ship?" }, rokid);
    await answerAsk(dir, a.id, "yes");
    await until(() => notes.some((n) => n.method === "notifications/events/event"));
    const active = notes.find((n) => n.method === "notifications/events/active");
    const event = notes.find((n) => n.method === "notifications/events/event");
    expect(active.params).toMatchObject({ truncated: false, heartbeatMs: 1000 });
    expect(event.params).toMatchObject({ eventId: a.id, name: "ask.answered", data: { id: a.id, asker: "rokid", title: "Ship?", answer: "yes" } });
    const sub = active.params._meta["io.modelcontextprotocol/subscriptionId"];
    expect(sub).toBeDefined();
    expect(event.params._meta["io.modelcontextprotocol/subscriptionId"]).toBe(sub);
    stop.abort();
    expect(await stream).toBe("ended");
  });

  test("an unknown event type is NotFound", async () => {
    const { request } = await connect(rokid);
    await expect(request("events/poll", { name: "nope", arguments: {}, cursor: null })).rejects.toMatchObject({ code: -32023 });
  });
});
