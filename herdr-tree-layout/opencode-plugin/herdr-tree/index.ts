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

    // Once per session: a resumed session has had its agent, model and first prompt
    const begin = async (id: string) => {
      if (sid && id !== sid) return;
      if (done && existsSync(done)) return;
      if (done) writeFileSync(done, id);
      const model = modelOf(env.TREE_MODEL);
      await ctx.session.switchAgent({ sessionID: id, agent: env.TREE_AGENT ?? "tree" });
      if (model) await ctx.session.switchModel({ sessionID: id, model });
      if (firstFile && existsSync(firstFile)) await ctx.session.prompt({ sessionID: id, text: readFileSync(firstFile, "utf8").trim(), delivery: "steer" });
    };
    void (async () => {
      for await (const ev of ctx.event.subscribe({ signal: ac.signal, types: ["session.created"] })) {
        const id = (ev as any).data?.sessionID ?? (ev as any).data?.info?.id;
        if (id) await begin(id).catch(() => {});
      }
    })();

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
