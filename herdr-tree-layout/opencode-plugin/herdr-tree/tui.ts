// The TUI half of the herdr-tree plugin: show the session the launch named. The 2.5.1 TUI started with
// `--session <id>` sits on its home screen until something is typed, and the server half creates the
// session behind its back, so the view is pointed at it as soon as it exists.

import { Plugin } from "@opencode/plugin/tui";

export default Plugin.define({
  id: "herdr-tree.tui",
  setup(context: any) {
    const sid = process.env.TREE_SESSION_ID;
    if (!sid) return;
    let shown = false;
    const show = () => {
      if (shown) return;
      try {
        context.ui.router.navigate({ type: "session", sessionID: sid });
        shown = true;
      } catch {}
    };
    // The session may exist already (a resume) or appear a moment later (the server half creates it)
    const timer = setInterval(() => (shown ? clearInterval(timer) : show()), 500);
    const stop = context.data.on("session.created", (e: any) => {
      if ((e?.data?.sessionID ?? e?.sessionID) === sid) show();
    });
    return () => {
      clearInterval(timer);
      stop?.();
    };
  },
});
