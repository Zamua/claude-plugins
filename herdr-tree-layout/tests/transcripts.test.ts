import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, readdir, rm, utimes, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { findTranscripts, placeTranscript, projectKey, transcriptCopies } from "../lib/transcripts";

describe("where Claude Code keeps a transcript", () => {
  test("the folder key is the cwd with every / and . as a dash", () => {
    expect(projectKey("/Users/zamua/projects")).toBe("-Users-zamua-projects");
    expect(projectKey("/Users/zamua/Dropbox/workspace/claude-plugins")).toBe("-Users-zamua-Dropbox-workspace-claude-plugins");
    expect(projectKey("/Users/zamua/.config/x_y")).toBe("-Users-zamua--config-x-y");
  });
});

describe("planning the copy", () => {
  const P = "/h/.claude/projects";
  const cwd = "/Users/z/projects";
  const here = "-Users-z-projects";

  test("nothing to do when the newest transcript is already under the cwd's key, or there is none", () => {
    expect(transcriptCopies(P, "s1", cwd, [], "T")).toEqual([]);
    expect(transcriptCopies(P, "s1", cwd, [{ key: here, mtime: 5, folder: false }, { key: "-old", mtime: 3, folder: true }], "T")).toEqual([]);
  });

  test("a tie keeps the copy already in place", () => {
    expect(transcriptCopies(P, "s1", cwd, [{ key: "-old", mtime: 5, folder: false }, { key: here, mtime: 5, folder: false }], "T")).toEqual([]);
  });

  test("a newer transcript elsewhere is copied in, with its folder", () => {
    expect(transcriptCopies(P, "s1", cwd, [{ key: "-old", mtime: 9, folder: true }], "T")).toEqual([
      { from: `${P}/-old/s1.jsonl`, to: `${P}/${here}/s1.jsonl` },
      { from: `${P}/-old/s1`, to: `${P}/${here}/s1` },
    ]);
  });

  test("what it replaces is kept as a .bak first", () => {
    expect(transcriptCopies(P, "s1", cwd, [{ key: here, mtime: 2, folder: true }, { key: "-old", mtime: 9, folder: true }], "T")).toEqual([
      { from: `${P}/${here}/s1.jsonl`, to: `${P}/${here}/s1.jsonl.T.bak` },
      { from: `${P}/${here}/s1`, to: `${P}/${here}/s1.T.bak` },
      { from: `${P}/-old/s1.jsonl`, to: `${P}/${here}/s1.jsonl` },
      { from: `${P}/-old/s1`, to: `${P}/${here}/s1` },
    ]);
  });
});

describe("on disk, under a fake HOME", () => {
  let home: string;
  let projects: string;
  const put = async (key: string, sid: string, text: string, mtime: number, folder = false) => {
    await mkdir(join(projects, key), { recursive: true });
    const f = join(projects, key, `${sid}.jsonl`);
    await writeFile(f, text);
    await utimes(f, mtime, mtime);
    if (folder) {
      await mkdir(join(projects, key, sid, "subagents"), { recursive: true });
      await writeFile(join(projects, key, sid, "subagents", "a.jsonl"), `${text}-sub`);
    }
  };
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "herdr-tree-transcripts-"));
    projects = join(home, ".claude", "projects");
    await mkdir(projects, { recursive: true });
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  test("finds every copy of a session's transcript", async () => {
    await put("-a", "s1", "x", 100);
    await put("-b", "s1", "y", 200, true);
    await put("-b", "s2", "z", 300);
    const found = (await findTranscripts(projects, "s1")).sort((x, y) => x.key.localeCompare(y.key));
    expect(found).toEqual([{ key: "-a", mtime: 100_000, folder: false }, { key: "-b", mtime: 200_000, folder: true }]);
    expect(await findTranscripts(join(home, "missing"), "s1")).toEqual([]);
  });

  test("moves the newest under the record's cwd, keeping what it replaced", async () => {
    await put("-w-new", "s1", "stale", 100);
    await put("-w-old", "s1", "fresh", 200, true);
    const r = await placeTranscript(projects, "s1", "/w/new", "T");
    expect(r.copies.length).toBe(3);
    expect(await readFile(join(projects, "-w-new", "s1.jsonl"), "utf8")).toBe("fresh");
    expect(await readFile(join(projects, "-w-new", "s1.jsonl.T.bak"), "utf8")).toBe("stale");
    expect(await readFile(join(projects, "-w-new", "s1", "subagents", "a.jsonl"), "utf8")).toBe("fresh-sub");
    // The source is left as it was
    expect(await readFile(join(projects, "-w-old", "s1.jsonl"), "utf8")).toBe("fresh");
    expect((await readdir(join(projects, "-w-old"))).sort()).toEqual(["s1", "s1.jsonl"]);
  });

  test("a transcript already in place is left alone", async () => {
    await put("-w-new", "s1", "fresh", 200);
    expect((await placeTranscript(projects, "s1", "/w/new", "T")).copies).toEqual([]);
    expect(await readdir(join(projects, "-w-new"))).toEqual(["s1.jsonl"]);
  });
});
