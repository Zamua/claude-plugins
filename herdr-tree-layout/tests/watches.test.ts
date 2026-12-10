import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "crypto";
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { isWatching } from "../lib/watches";

let state = "";
beforeEach(async () => {
  state = await mkdtemp(join(tmpdir(), "watches-"));
});

// As the polyfill keys a project: sha256 of the resolved folder, first 16 hex
const save = async (cwd: string, watches: object[]) => {
  const dir = join(state, "projects", createHash("sha256").update(cwd).digest("hex").slice(0, 16));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "watches.json"), JSON.stringify({ version: 1, watches }));
};
const watch = (o: object = {}) => ({ id: "w-1", server: "herdr-tree", event: "ask.answered", arguments: {}, status: "active", ...o });

describe("an existing ask.answered watch", () => {
  test("an active herdr-tree ask.answered watch for the folder counts", async () => {
    await save("/w/rokid", [watch()]);
    expect(isWatching(state, "/w/rokid", ["ask.answered"])).toBe(true);
  });

  test("another folder, server, event or an ended watch does not", async () => {
    await save("/w/rokid", [watch({ server: "other" }), watch({ event: "x" }), watch({ status: "ended" })]);
    await save("/w/other", [watch()]);
    expect(isWatching(state, "/w/rokid", ["ask.answered"])).toBe(false);
  });

  test("a folder reached through a symlink is keyed by its real path, as Claude Code's CLAUDE_PROJECT_DIR is", async () => {
    const real = await realpath(await mkdtemp(join(tmpdir(), "real-")));
    const link = join(await mkdtemp(join(tmpdir(), "link-")), "w");
    await symlink(real, link);
    await save(real, [watch()]);
    expect(isWatching(state, link, ["ask.answered"])).toBe(true);
  });

  test("a watch stopped with an error, as when the server's command changed, does not count; a retrying one does", async () => {
    await save("/w/err", [watch({ status: "error" })]);
    await save("/w/retry", [watch({ status: "retrying" })]);
    expect([isWatching(state, "/w/err", ["ask.answered"]), isWatching(state, "/w/retry", ["ask.answered"])]).toEqual([false, true]);
  });

  test("no state yet, or unreadable state, is not watching", async () => {
    expect(isWatching(state, "/w/none", ["ask.answered"])).toBe(false);
    const dir = join(state, "projects", createHash("sha256").update("/w/bad").digest("hex").slice(0, 16));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "watches.json"), "{not json");
    expect(isWatching(state, "/w/bad", ["ask.answered"])).toBe(false);
  });
});

describe("several events", () => {
  test("every event asked for must be watched and running", async () => {
    await save("/w/a", [watch(), watch({ id: "w-2", event: "message.received" })]);
    await save("/w/b", [watch()]);
    await save("/w/c", [watch(), watch({ id: "w-2", event: "message.received", status: "error" })]);
    const both = ["ask.answered", "message.received"];
    expect(isWatching(state, "/w/a", both)).toBe(true);
    expect(isWatching(state, "/w/b", both)).toBe(false);
    expect(isWatching(state, "/w/c", both)).toBe(false);
    expect(isWatching(state, "/w/b", ["ask.answered"])).toBe(true);
  });
});
