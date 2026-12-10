import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { listMessages, received, sendMessage } from "../lib/messages";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inbox-"));
});

describe("the message inbox", () => {
  test("a message lands in the recipient's folder with the next number", async () => {
    await sendMessage(dir, "w1", "rokid", "one");
    await sendMessage(dir, "w1", "rokid", "two");
    await sendMessage(dir, "w1", "main", "elsewhere");
    expect((await listMessages(dir, "rokid")).map((m) => [m.id, m.from, m.text])).toEqual([["M1", "w1", "one"], ["M2", "w1", "two"]]);
    expect((await listMessages(dir, "main")).map((m) => m.id)).toEqual(["M1"]);
  });

  test("messages sent at once never share an id", async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => sendMessage(dir, "w1", "rokid", `m${i}`)));
    expect((await listMessages(dir, "rokid")).map((m) => m.id).sort()).toEqual(Array.from({ length: 8 }, (_, i) => `M${i + 1}`).sort());
  });

  test("an empty message is refused", async () => {
    await expect(sendMessage(dir, "w1", "rokid", "  ")).rejects.toThrow(/needs text/);
  });

  test("a file caught mid-write is skipped, not fatal", async () => {
    await sendMessage(dir, "w1", "rokid", "one");
    await writeFile(join(dir, "rokid", "M2.json"), "{half");
    expect((await listMessages(dir, "rokid")).map((m) => m.id)).toEqual(["M1"]);
  });
});

describe("messages as events", () => {
  const all = async () => {
    await sendMessage(dir, "w1", "rokid", "one");
    await sendMessage(dir, "w2", "rokid", "two");
    return listMessages(dir, "rokid");
  };

  test("a null cursor starts from now; 0 replays everything", async () => {
    const messages = await all();
    expect(received(messages, null)).toEqual({ events: [], cursor: "2" });
    expect(received(messages, "0").events.map((e) => e.eventId)).toEqual(["M1", "M2"]);
  });

  test("each message once: events after the cursor, which advances", async () => {
    const messages = await all();
    const next = received(messages, "1");
    expect(next.events.map((e) => [e.eventId, e.data])).toEqual([["M2", { id: "M2", from: "w2", text: "two" }]]);
    expect(next.cursor).toBe("2");
    expect(received(messages, next.cursor)).toEqual({ events: [], cursor: "2" });
  });

  test("a cursor this server did not give is refused", async () => {
    expect(() => received([], "x~1")).toThrow(/Not a cursor/);
  });
});
