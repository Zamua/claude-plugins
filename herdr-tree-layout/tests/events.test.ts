import { describe, expect, test } from "bun:test";
import type { Ask } from "../lib/asks";
import { feed, sees } from "../lib/events";

const ask = (id: string, from: string, min: number | null, status: Ask["status"] = "answered"): Ask => ({
  id, from, role: from === "main" ? "root" : "project", project: from, title: `t${id}`, options: [], created: "",
  status, ...(min === null ? {} : { answer: `a${id}`, resolved: new Date(Date.UTC(2026, 11, 5, 12, min)).toISOString() }),
});
const main = { name: "main", role: "root" as const };
const rokid = { name: "rokid", role: "project" as const };
const worker = { name: "w", role: "worker" as const };

describe("who sees an answer", () => {
  test("Main sees every answer, a coordinator its own, a worker none", () => {
    const a = ask("A1", "rokid", 1);
    expect([sees(a, main), sees(a, rokid), sees(a, { name: "other", role: "project" }), sees(a, worker), sees(a, null)]).toEqual([true, true, false, false, false]);
  });
});

describe("the answer feed", () => {
  const asks = [ask("A1", "rokid", 1), ask("A2", "other", 2), ask("A3", "rokid", null, "open"), ask("A4", "rokid", 4), ask("A5", "rokid", 5, "closed")];

  test("a null cursor starts from now: nothing, and a cursor past the latest answer", () => {
    const now = feed(asks, rokid, null);
    expect(now.events).toEqual([]);
    expect(feed(asks, rokid, now.cursor).events).toEqual([]);
  });

  test("answers after the cursor, oldest first, with the payload the asker needs", () => {
    const start = feed([], rokid, null).cursor;
    const got = feed(asks, rokid, start);
    expect(got.events.map((e) => e.eventId)).toEqual(["A1", "A4"]);
    expect(got.events[0]).toMatchObject({
      name: "ask.answered", timestamp: asks[0].resolved,
      data: { id: "A1", asker: "rokid", project: "rokid", title: "tA1", answer: "aA1" },
    });
    expect(got.cursor).toBe(got.events[1].cursor);
    expect(feed(asks, rokid, got.events[0].cursor).events.map((e) => e.eventId)).toEqual(["A4"]);
  });

  test("Main's feed carries every answer", () => {
    expect(feed(asks, main, feed([], main, null).cursor).events.map((e) => e.eventId)).toEqual(["A1", "A2", "A4"]);
  });

  test("answers in the same minute keep id order", () => {
    const same = [ask("A10", "rokid", 3), ask("A9", "rokid", 3)];
    expect(feed(same, rokid, feed([], rokid, null).cursor).events.map((e) => e.eventId)).toEqual(["A9", "A10"]);
  });
});
