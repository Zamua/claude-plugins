// The harnesses a tree can run, by the id a record and the config's `harness` setting name.

import { claude } from "./claude";
import { opencode } from "./opencode";
import type { Harness } from "./port";

export const HARNESSES: { [id: string]: Harness } = { claude, opencode };
export const DEFAULT_HARNESS = "claude";

export function harnessById(id: string | undefined): Harness {
  const h = HARNESSES[id ?? DEFAULT_HARNESS];
  if (!h) throw new Error(`Unknown harness ${id}: use ${Object.keys(HARNESSES).join(" or ")}.`);
  return h;
}
