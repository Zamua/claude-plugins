import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { answerAsk, closeAsk, createAsk, deliveryText, listAsks, targetOf } from "../lib/asks";
import type { Session } from "../lib/tree";

const rokid = { name: "rokid", role: "project" as const, project: "rokid" };
const main = { name: "main", role: "root" as const, project: "main" };
const at = (min: number) => new Date(Date.UTC(2026, 11, 5, 12, min));
let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "asks-"));
});

describe("raising an ask", () => {
  test("a coordinator's ask gets the next short id and opens", async () => {
    const a = await createAsk(dir, { title: "Which SDK?", detail: "Two options", options: ["AIUI", "Glasses SDK"], recommend: 2 }, rokid, at(0));
    expect(a).toEqual({
      id: "A1", from: "rokid", role: "project", project: "rokid", title: "Which SDK?", detail: "Two options",
      options: ["AIUI", "Glasses SDK"], recommend: 2, links: [], created: at(0).toISOString(), status: "open",
    });
    expect((await createAsk(dir, { title: "Second" }, main, at(1))).id).toBe("A2");
  });

  test("ids stay distinct when asks are raised at once", async () => {
    const all = await Promise.all([1, 2, 3, 4, 5].map((n) => createAsk(dir, { title: `ask ${n}` }, rokid, at(n))));
    expect(new Set(all.map((a) => a.id)).size).toBe(5);
    expect((await readdir(dir)).filter((f) => f.endsWith(".json")).length).toBe(5);
  });

  test("workers ask their coordinator, not the person", async () => {
    await expect(createAsk(dir, { title: "x" }, { name: "w", role: "worker", project: "rokid" })).rejects.toThrow(/workers ask their coordinator/i);
  });

  test("an ask needs a title", async () => {
    await expect(createAsk(dir, { title: "  " }, rokid)).rejects.toThrow(/title/);
  });

  test("a recommendation names one of the options", async () => {
    await expect(createAsk(dir, { title: "x", options: ["a"], recommend: 2 }, rokid)).rejects.toThrow(/recommend/);
  });
});

describe("the inbox", () => {
  test("lists open asks, oldest first", async () => {
    await createAsk(dir, { title: "first" }, rokid, at(0));
    await createAsk(dir, { title: "second" }, main, at(5));
    const third = await createAsk(dir, { title: "third" }, main, at(9));
    await answerAsk(dir, third.id, "yes", at(10));
    expect((await listAsks(dir)).map((a) => a.title)).toEqual(["first", "second"]);
    expect((await listAsks(dir, { all: true })).map((a) => a.title)).toEqual(["first", "second", "third"]);
  });

  test("an empty or missing folder is an empty inbox", async () => {
    expect(await listAsks(join(dir, "nope"))).toEqual([]);
  });

  test("answering records the answer once", async () => {
    const a = await createAsk(dir, { title: "Ship?" }, rokid, at(0));
    const done = await answerAsk(dir, a.id, "Yes, ship it", at(3));
    expect(done).toMatchObject({ status: "answered", answer: "Yes, ship it", resolved: at(3).toISOString() });
    expect((await listAsks(dir, { all: true }))[0].status).toBe("answered");
    await expect(answerAsk(dir, a.id, "again")).rejects.toThrow(/A1 is already answered/);
  });

  test("the asker closes an ask the person answered in chat", async () => {
    const a = await createAsk(dir, { title: "Ship?" }, rokid, at(0));
    expect((await closeAsk(dir, a.id, at(2))).status).toBe("closed");
    expect(await listAsks(dir)).toEqual([]);
  });

  test("an unknown id is an error", async () => {
    await expect(answerAsk(dir, "A99", "x")).rejects.toThrow(/no ask A99/i);
  });
});

describe("delivering an answer", () => {
  test("the asking session reads which ask it was and what the person chose", async () => {
    const a = await createAsk(dir, { title: "Which SDK?", options: ["AIUI", "Glasses SDK"] }, rokid, at(0));
    const done = await answerAsk(dir, a.id, "Glasses SDK", at(1));
    expect(deliveryText(done)).toBe('[inbox A1] You asked: "Which SDK?" The person answered: Glasses SDK');
  });

  test("it goes to the live session that asked", () => {
    const live: Session[] = [{ address: "t5", name: "rokid", role: "project", project: "rokid", parent: "main", space: "", tab: "", status: "idle", created: 0 }];
    const ask = { id: "A1", from: "rokid", role: "project" as const, project: "rokid", title: "x", options: [], created: "", status: "answered" as const };
    expect(targetOf(ask, live)).toBe("t5");
    expect(targetOf({ ...ask, from: "gone" }, live)).toBeNull();
  });
});
