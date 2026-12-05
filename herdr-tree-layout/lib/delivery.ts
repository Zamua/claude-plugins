// The port an answer leaves the inbox through, and its adapters. The ask domain (lib/asks.ts) knows
// nothing of transport; config picks the adapter, and hc-send, typing into the reader's chat, is the default.

import { audience, deliveryText, type Ask } from "./asks";
import type { Session } from "./tree";

export interface Delivered {
  name: string;
  address: string | null;
  asker: boolean;
  delivered: boolean;
}

export interface AnswerDelivery {
  deliver(ask: Ask): Promise<Delivered[]>;
}

export const DEFAULT_DELIVERY = "hc-send";
export const DELIVERIES = ["hc-send", "mcp-events"];

// Types each reader's notice into its chat with `hc send`
export function hcSendDelivery(deps: { live: () => Promise<Session[]>; send: (address: string, text: string) => Promise<unknown> }): AnswerDelivery {
  return {
    async deliver(ask) {
      const readers = audience(ask, await deps.live());
      const out: Delivered[] = await Promise.all(readers.map(async ({ session, asker }) => ({
        name: session.name, address: session.address, asker,
        delivered: await deps.send(session.address, deliveryText(ask, asker)).then(() => true, () => false),
      })));
      return readers.some((r) => r.asker) ? out : [{ name: ask.from, address: null, asker: true, delivered: false }, ...out];
    },
  };
}

// The answer is already in the asks folder, which each reader's herdr-tree MCP server (lib/mcp.ts)
// reads and pushes as an ask.answered event: delivery only reports who will get it
export function mcpEventsDelivery(deps: { live: () => Promise<Session[]> }): AnswerDelivery {
  return {
    async deliver(ask) {
      const readers = audience(ask, await deps.live());
      const out: Delivered[] = readers.map(({ session, asker }) => ({ name: session.name, address: session.address, asker, delivered: true }));
      return readers.some((r) => r.asker) ? out : [{ name: ask.from, address: null, asker: true, delivered: false }, ...out];
    },
  };
}

// The adapter config names (`delivery` in config.json), hc-send when it names none
export function deliveryFrom(config: { delivery?: string } | null, adapters: { [name: string]: () => AnswerDelivery }): AnswerDelivery {
  const name = config?.delivery ?? DEFAULT_DELIVERY;
  const make = adapters[name];
  if (!make) throw new Error(`Unknown delivery "${name}" in config: one of ${Object.keys(adapters).join(", ")}.`);
  return make();
}
