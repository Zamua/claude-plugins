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
import { listMessages, sendMessage } from "../lib/messages";
import type { Session } from "../lib/tree";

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
async function connect(me: From | null, extra: Partial<Parameters<typeof createServer>[0]> = {}) {
  const [server, client] = InMemoryTransport.createLinkedPair();
  serveStdio(() => createServer({ dir, me, checkMs: 10, heartbeatMs: 1000, inbox: join(dir, "inbox"), ...extra }), { transport: server as any });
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

  test("lists ask.answered and message.received for push and poll", async () => {
    const { request } = await connect(rokid);
    const list = await request("events/list", {});
    expect(list.events.map((e: any) => [e.name, e.delivery])).toEqual([["ask.answered", ["push", "poll"]], ["message.received", ["push", "poll"]]]);
    expect(list.events[0].payloadSchema.properties).toHaveProperty("answer");
    expect(list.events[1].payloadSchema.properties).toHaveProperty("from");
  });

  test("a worker's server offers messages only: it hears no answers", async () => {
    const { request } = await connect({ name: "w", role: "worker", project: "rokid" });
    expect((await request("events/list", {})).events.map((e: any) => e.name)).toEqual(["message.received"]);
    await expect(request("events/poll", { name: "ask.answered", arguments: {}, cursor: null })).rejects.toMatchObject({ code: -32023 });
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
    // The client SDK consumes the wire's resultType: "complete"
    expect(first).toMatchObject({ events: [], truncated: false, hasMore: false });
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

  test("a subscription may name its reader, and only the session's own name is accepted", async () => {
    const { request } = await connect(rokid);
    const mine = await request("events/poll", { name: "message.received", arguments: { reader: rokid.name }, cursor: null });
    expect(mine.events).toEqual([]);
    await expect(request("events/poll", { name: "message.received", arguments: { reader: "someone-else" }, cursor: null })).rejects.toMatchObject({ code: -32602 });
  });

  test("an unknown event type is NotFound", async () => {
    const { request } = await connect(rokid);
    await expect(request("events/poll", { name: "nope", arguments: {}, cursor: null })).rejects.toMatchObject({ code: -32023 });
  });
});

const sess = (name: string, role: Session["role"], project: string, parent: string): Session =>
  ({ address: `t-${name}`, name, role, project, parent, space: "sp", tab: "tb", status: "idle", created: 0 });
const tree = [sess("main", "root", "main", ""), sess("rokid", "project", "rokid", "main"), sess("other", "project", "other", "main"), sess("w1", "worker", "rokid", "rokid")];
const w1: From = { name: "w1", role: "worker", project: "rokid" };
const inbox = () => join(dir, "inbox");
const bus = (parent: string) => ({ inbox: inbox(), parent, live: async () => tree });

describe("the message bus", () => {
  test("send_message puts the message in the recipient's inbox, along the tree", async () => {
    const { c } = await connect(w1, bus("rokid"));
    const r: any = await c.callTool({ name: "send_message", arguments: { to: "rokid", text: "done: PR 4" } });
    expect(r.isError).toBeFalsy();
    expect(r.content[0].text).toBe("M1 sent to rokid.");
    expect(await listMessages(inbox(), "rokid")).toMatchObject([{ id: "M1", from: "w1", to: "rokid", text: "done: PR 4" }]);
  });

  test("the tree rule refuses with the same wording the hook used", async () => {
    const { c } = await connect(w1, bus("rokid"));
    const r: any = await c.callTool({ name: "send_message", arguments: { to: "main", text: "hi" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe("Messages follow the tree: w1 talks only to its parent and its own children. main is the root; send it to rokid, your parent.");
    expect(await listMessages(inbox(), "main")).toEqual([]);
  });

  test("a coordinator reaches its workers and Main but not another coordinator", async () => {
    const { c } = await connect(rokid, bus("main"));
    for (const to of ["w1", "main"]) expect(((await c.callTool({ name: "send_message", arguments: { to, text: "x" } })) as any).isError).toBeFalsy();
    const r: any = await c.callTool({ name: "send_message", arguments: { to: "other", text: "x" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/other reports to main; send it to main, your parent/);
  });

  test("a session that is not running cannot be messaged", async () => {
    const { c } = await connect(rokid, bus("main"));
    const r: any = await c.callTool({ name: "send_message", arguments: { to: "ghost", text: "x" } });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/No session named ghost is running/);
  });

  test("list_tree shows the live tree", async () => {
    const { c } = await connect(rokid, bus("main"));
    const r: any = await c.callTool({ name: "list_tree", arguments: {} });
    expect(r.content[0].text).toContain("main (main, idle)");
    expect(r.content[0].text).toContain("w1 (worker, idle)");
  });

  test("poll: a message arrives as message.received, once, after the cursor", async () => {
    const { request } = await connect(rokid, bus("main"));
    const first = await request("events/poll", { name: "message.received", arguments: {}, cursor: null });
    expect(first.events).toEqual([]);
    await sendMessage(inbox(), "w1", "rokid", "finished");
    await sendMessage(inbox(), "w1", "other", "not for rokid");
    const next = await request("events/poll", { name: "message.received", arguments: {}, cursor: first.cursor });
    expect(next.events.map((e: any) => [e.eventId, e.data])).toEqual([["M1", { id: "M1", from: "w1", text: "finished" }]]);
    expect((await request("events/poll", { name: "message.received", arguments: {}, cursor: next.cursor })).events).toEqual([]);
  });

  test("push wakes at the change, not at the timer", async () => {
    const { notes, request } = await connect(rokid, { ...bus("main"), checkMs: 60000 });
    const stop = new AbortController();
    const stream = request("events/stream", { name: "message.received", arguments: {}, cursor: null }, stop.signal).catch(() => "ended");
    await until(() => notes.some((n) => n.method === "notifications/events/active"));
    const at = Date.now();
    await sendMessage(inbox(), "w1", "rokid", "ping");
    await until(() => notes.some((n) => n.method === "notifications/events/event"), 1500);
    expect(Date.now() - at).toBeLessThan(500);
    expect(notes.find((n) => n.method === "notifications/events/event").params).toMatchObject({ name: "message.received", data: { from: "w1", text: "ping" } });
    stop.abort();
    expect(await stream).toBe("ended");
  });

  test("push wakes at an answer too", async () => {
    const { notes, request } = await connect(rokid, { ...bus("main"), checkMs: 60000 });
    const stop = new AbortController();
    const stream = request("events/stream", { name: "ask.answered", arguments: {}, cursor: null }, stop.signal).catch(() => "ended");
    await until(() => notes.some((n) => n.method === "notifications/events/active"));
    const a = await createAsk(dir, { title: "Ship?" }, rokid);
    const at = Date.now();
    await answerAsk(dir, a.id, "yes");
    await until(() => notes.some((n) => n.method === "notifications/events/event"), 1500);
    expect(Date.now() - at).toBeLessThan(500);
    stop.abort();
    await stream;
  });
});

describe("an answer reaches the asker and Main, and no one else", () => {
  test("each session's own server yields it once; a worker and another coordinator hear nothing", async () => {
    const readers = { asker: await connect(rokid), main: await connect(main), other: await connect(other), worker: await connect(w1) };
    const poll = (c: { request: Function }, cursor: string | null, name = "ask.answered") => c.request("events/poll", { name, arguments: {}, cursor });
    const from = { asker: await poll(readers.asker, null), main: await poll(readers.main, null), other: await poll(readers.other, null) };
    const a = await createAsk(dir, { title: "Ship?" }, rokid);
    await answerAsk(dir, a.id, "yes");
    const heard = async (k: "asker" | "main" | "other") => (await poll(readers[k], from[k].cursor)).events.map((e: any) => e.data.answer);
    expect(await heard("asker")).toEqual(["yes"]);
    expect(await heard("main")).toEqual(["yes"]);
    expect(await heard("other")).toEqual([]);
    await expect(poll(readers.worker, null)).rejects.toMatchObject({ code: -32023 });
  });
});
