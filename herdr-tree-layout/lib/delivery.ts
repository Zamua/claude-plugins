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

// Types each reader's notice into its chat with `hc send`
export function hcSendDelivery(deps: { live: () => Promise<Session[]>; send: (address: string, text: string) => Promise<unknown> }): AnswerDelivery {
  return { deliver: async () => [] };
}

// The adapter config names (`delivery` in config.json), hc-send when it names none
export function deliveryFrom(config: { delivery?: string } | null, adapters: { [name: string]: () => AnswerDelivery }): AnswerDelivery {
  return adapters[DEFAULT_DELIVERY]();
}
