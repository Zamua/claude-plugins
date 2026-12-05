import { describe, expect, test } from "bun:test";
import type { Ask } from "../lib/asks";
import { deliveryFrom, hcSendDelivery, mcpEventsDelivery, type AnswerDelivery } from "../lib/delivery";
import type { Session } from "../lib/tree";

const s = (address: string, name: string, role: Session["role"]): Session =>
  ({ address, name, role, project: role === "root" ? "main" : name, parent: "", space: "", tab: "", status: "idle", created: 0 });
const ask: Ask = {
  id: "A3", from: "rokid", role: "project", project: "rokid", title: "Ship?", options: [], created: "", status: "answered", answer: "Yes",
};

function fake(live: Session[], failing: string[] = []) {
  const sent: [string, string][] = [];
  const delivery = hcSendDelivery({
    live: async () => live,
    send: async (address, text) => {
      if (failing.includes(address)) throw new Error("hc send failed");
      sent.push([address, text]);
    },
  });
  return { sent, delivery };
}

describe("hc-send delivery", () => {
  test("types the answer into the asker's chat and tells Main", async () => {
    const { sent, delivery } = fake([s("t1", "main", "root"), s("t5", "rokid", "project")]);
    expect(await delivery.deliver(ask)).toEqual([
      { name: "rokid", address: "t5", asker: true, delivered: true },
      { name: "main", address: "t1", asker: false, delivered: true },
    ]);
    expect(sent).toEqual([
      ["t5", '[inbox A3] You asked: "Ship?" The person answered: Yes'],
      ["t1", '[inbox A3] rokid asked: "Ship?" The person answered: Yes'],
    ]);
  });

  test("Main asking gets one message", async () => {
    const { sent, delivery } = fake([s("t1", "main", "root")]);
    expect(await delivery.deliver({ ...ask, from: "main", role: "root", project: "main" })).toEqual([{ name: "main", address: "t1", asker: true, delivered: true }]);
    expect(sent.length).toBe(1);
  });

  test("an asker that is gone is reported undelivered, and Main still hears", async () => {
    const { sent, delivery } = fake([s("t1", "main", "root")]);
    expect(await delivery.deliver(ask)).toEqual([
      { name: "rokid", address: null, asker: true, delivered: false },
      { name: "main", address: "t1", asker: false, delivered: true },
    ]);
    expect(sent.map(([a]) => a)).toEqual(["t1"]);
  });

  test("a failed send is reported, and the others still go", async () => {
    const { delivery } = fake([s("t1", "main", "root"), s("t5", "rokid", "project")], ["t5"]);
    expect((await delivery.deliver(ask)).map((d) => d.delivered)).toEqual([false, true]);
  });
});

describe("mcp-events delivery", () => {
  test("sends nothing: each reader's server pushes the recorded answer; it reports who will get it", async () => {
    const delivery = mcpEventsDelivery({ live: async () => [s("t1", "main", "root"), s("t5", "rokid", "project")] });
    expect(await delivery.deliver(ask)).toEqual([
      { name: "rokid", address: "t5", asker: true, delivered: true },
      { name: "main", address: "t1", asker: false, delivered: true },
    ]);
  });

  test("an asker that is gone is reported undelivered", async () => {
    const delivery = mcpEventsDelivery({ live: async () => [s("t1", "main", "root")] });
    expect((await delivery.deliver(ask)).map((d) => [d.name, d.delivered])).toEqual([["rokid", false], ["main", true]]);
  });
});

describe("choosing the adapter", () => {
  const named = (name: string): AnswerDelivery => ({ deliver: async () => [{ name, address: null, asker: true, delivered: false }] });
  const adapters = { "hc-send": () => named("hc-send"), "mcp-events": () => named("mcp-events") };
  const pick = async (config: any) => (await deliveryFrom(config, adapters).deliver(ask))[0].name;

  test("hc-send unless config names another", async () => {
    expect(await pick(null)).toBe("hc-send");
    expect(await pick({})).toBe("hc-send");
    expect(await pick({ delivery: "mcp-events" })).toBe("mcp-events");
  });

  test("an unknown adapter is an error", () => {
    expect(() => deliveryFrom({ delivery: "pigeon" }, adapters)).toThrow(/pigeon/);
  });
});
