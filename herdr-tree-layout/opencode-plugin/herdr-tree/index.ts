// The herdr-tree server plugin for OpenCode, loaded by the per-session config lib/harness/opencode.ts
// writes. It does only what the 2.5.1 TUI cannot be told on its command line: it switches the new
// session to the tree's agent and model, submits the session's first prompt, and hands each ended turn
// to `herdr-tree stop-guard`. Everything else (what a session may do, what reaches it) is the tree's
// own MCP server, so this stays thin. It reads the launch's TREE_* env: the server is the TUI's child.

import { Plugin } from "@opencode/plugin";
import { modelOf } from "../../lib/harness/opencode";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const env = process.env;

export default Plugin.define({
  id: "herdr-tree",
  async setup(ctx: any) {
    const sid = env.TREE_SESSION_ID;
    const firstFile = env.TREE_FIRST_PROMPT_FILE;
    const done = firstFile ? `${firstFile}.sent` : "";
    const ac = new AbortController();

    // Once per session, and only when it all worked: a resumed session has had its agent, model and
    // first prompt (the marker names the session, so a fresh one of the same name still begins). Several events name the session, so a begin in flight is not started twice.
    let running = false;
    const begin = async (id: string) => {
      if (running || (sid && id !== sid) || (done && existsSync(done) && readFileSync(done, "utf8") === id)) return;
      running = true;
      try {
        const model = modelOf(env.TREE_MODEL);
        await ctx.session.switchAgent({ sessionID: id, agent: env.TREE_AGENT ?? "tree" });
        if (model) await ctx.session.switchModel({ sessionID: id, model });
        if (firstFile && existsSync(firstFile)) await ctx.session.prompt({ sessionID: id, text: readFileSync(firstFile, "utf8").trim(), delivery: "steer" });
        if (done) writeFileSync(done, id);
      } finally {
        running = false;
      }
    };
    void (async () => {
      for await (const ev of ctx.event.subscribe({ signal: ac.signal, types: ["session.created", "session.viewed", "session.status"] })) {
        const id = (ev as any).data?.sessionID ?? (ev as any).data?.info?.id;
        if (id) await begin(id).catch(() => {});
      }
    })();

    // The 2.5.1 TUI makes no session until something is typed, so no creation event comes: make the
    // session the launch named, then begin it. A session that already exists is left to its events.
    if (sid && !(done && existsSync(done) && readFileSync(done, "utf8") === sid)) {
      void (async () => {
        try {
          await ctx.session.create({ id: sid, title: env.TREE_NAME });
        } catch {}
        await begin(sid).catch(() => {});
      })();
    }

    // The end of a turn goes to the stop guard, which never blocks and prints nothing
    await ctx.session.hook("experimental.idle", async (e: any) => {
      try {
        const messages = await ctx.session.context({ sessionID: e.sessionID });
        const p = Bun.spawn([env.TREE_CLI ?? "herdr-tree", "stop-guard"], { stdin: "pipe", stdout: "ignore", stderr: "ignore", env });
        p.stdin.write(JSON.stringify({ harness: "opencode", messages }));
        await p.stdin.end();
        await p.exited;
      } catch {}
    });
    return () => ac.abort();
  },
});
