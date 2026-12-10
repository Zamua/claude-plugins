# Delivering inbox answers as MCP events: research notes

Read 2026-12-05. These notes cover what the herdr-tree events adapter targets and what each transport needs.

## 1. SEP-3415, the Events extension

- **Status: Final, merged.** PR [modelcontextprotocol#3415](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3415) was merged on 2026-11-19 as `8a18b4b3292b9f9b3aee73f6325f9f62f19a89f9`, with the labels `SEP`, `final` and `extension`. It was registered in the docs by `bbc31f8ded` (#3568) on 2026-11-20. The text is at `seps/3415-events-extension.md`, with `Status: Final`.
- **Why sources conflict.** The SEP is Final, but the extension's own spec is published as **beta** in [`modelcontextprotocol/ext-events`](https://github.com/modelcontextprotocol/ext-events) under `specification/beta/events/events.mdx` (`c77b84395e`, 2026-11-20). Its incubator, [`experimental-ext-triggers-events`](https://github.com/modelcontextprotocol/experimental-ext-triggers-events), is marked "Experimental". The SDK reference implementation, [typescript-sdk#3209](https://github.com/modelcontextprotocol/typescript-sdk/pull/3209), is still **open**. The five error codes (`-32023` to `-32027`) are marked provisional.
- **Wire format I target: the Final SEP text at `8a18b4b`.**
  - It needs protocol revision `2026-07-28`, because it relies on `server/discover`, per-request client capabilities and `subscriptions/listen`.
  - The server advertises `capabilities.extensions["io.modelcontextprotocol/events"] = { listChanged?: bool }`.
  - The methods are `events/list` → `{resultType:"complete", events:[{name, description, delivery:["push","poll"], inputSchema, payloadSchema}]}`.
  - Poll: `events/poll {name, arguments, cursor, maxEvents?}` → `{events, cursor, truncated, hasMore, nextPollMs}`.
  - Push: `events/stream` (a long-lived request). On stdio its events come back as `notifications/events/active`, `notifications/events/event` and `notifications/events/heartbeat`, each carrying `_meta["io.modelcontextprotocol/subscriptionId"] = <request id>`.
  - Each occurrence is `{eventId, name, timestamp, data, cursor}`.
  - Webhook is out of scope here: it needs a public https URL.
- **Not targeted: the pre-standard draft.** That form puts a top-level `capabilities.events` key from the design sketch (the form ChatGPT reads) and is incompatible with the above.
- **Official SDK.** `@modelcontextprotocol/server@2.4.0` (with `core@2.4.0`, the v2 split packages; `@modelcontextprotocol/sdk` latest is 1.32.2) already answers `server/discover` for 2026-07-28 (`dist/mcp-*.mjs`). It has no `events/*` helpers: those are in the open #3209. The server would register the `events/*` handlers itself.

## 2. AgentPolyfill `mcp-events` (the Claude Code plugin)

Source: [idosal/AgentPolyfill](https://github.com/idosal/AgentPolyfill) at `c7c888b810ee6f9bb3cc67ecb2f8f02b461ec517`, `polyfills/events/claude-code/`, plugin version 0.7.6. It implements the Final SEP text "as fetched on 24 November 2026" (README, "Spec and conformance").

- **What it is.** A Claude Code **mod**: a plugin whose `hooks/hooks.json` is `{"modules":["./register.ts"]}`, so it runs as a hooks module inside Claude Code. Mods are on by default from Claude Code 2.1.287, and the plugin needs 2.1.326 or later. Here it is 2.1.337. `register.ts` spawns a helper, `mod/dist/helper.js` (a 550 KB bundle of `src/` plus `core/`, built on `@modelcontextprotocol/client@2.4.0`), on Node 20+ or Bun.
- **How an event reaches the session:**
  1. The helper opens **its own second MCP connection** to each server, so a stdio server runs twice.
  2. It subscribes using webhook, then push, then poll, in that order of preference.
  3. It writes each event to disk.
  4. It tells the hooks module, which calls **`$.prompt.submit({text})`** (`register.ts:369`).
  5. That starts a turn once the session is idle, shown as "Prompt from the mcp-events plugin". The text names the server, the event type and the event ids, and nothing the server wrote. Claude then calls `get_event` to read the payload (README "Security"; `MCP_EVENTS_WAKE_VALUES=1` puts a few fields inline).
  6. It is not a channel or a monitor. The README says an earlier version used an `experimental` monitor.
- **Tools it adds.** It registers six tools through `$.tool.register`: `list_event_types`, `watch_event`, `unwatch_event`, `list_watches`, `get_event` and `recent_events`. **A watch is created by Claude calling `watch_event`.** Nothing subscribes on its own.
- **Launch flags.** None. It loads from a marketplace install, or with `claude --plugin-dir mod` from a checkout. It needs an interactive or streaming session; `claude -p` gets no wakes.
- **Which servers it sees** (`src/config.ts`). It reads `.mcp.json`, plus the user and local scopes in `~/.claude.json`, or else **`MCP_EVENTS_CONFIG`** (a `{mcpServers}` file kept outside the project). It does **not** read `--mcp-config`. It also asks `$.mcp.connect(name)` whether Claude Code itself uses that server in this session, and skips the server if not.
- **State and ownership.** Watches belong to the project folder, and "one session per project runs the watches" (README). Several herdr-tree sessions in one cwd would share watches. `MCP_EVENTS_STATE` moves the state elsewhere, so it can be set per session.
- **Rate limits.** Wakes are at least 60 s apart per watch (`MCP_EVENTS_WAKE_GAP_S`) and at most 30 per hour (`MCP_EVENTS_WAKES_PER_HOUR`). Events are batched over 1000 ms (`MCP_EVENTS_BATCH_MS`). Delivery is at least once.
- **`MCP_EVENTS_PRE_STANDARD`.** By default the client also accepts servers that advertise only the pre-standard top-level `events` capability, which is a step outside the SEP. Its MUST NOT is to send `events/*` to servers that did not advertise the extension. The value `off` refuses those servers and follows the SEP exactly. A comma-separated list of server names allows the old form for those servers only (`core/src/events-client.ts:124-261`). Our server advertises the SEP form, so the setting doesn't affect us. Setting it to `off` is harmless.
- **When native support lands.** Claude Code 2.1.337 has no native Events: its binary has no `io.modelcontextprotocol/events`, and its `events/stream` strings are unrelated HTTP paths. Once native support ships, you uninstall the mod or set `MCP_EVENTS_OFF=1`, because running both would show each event twice.

## 3. Claude Code channels (research preview)

Source: https://code.claude.com/docs/en/channels-reference and https://code.claude.com/docs/en/channels.

- **What it is.** The server declares `capabilities.experimental["claude/channel"] = {}` and sends `notifications/claude/channel {content, meta?: Record<string,string>}`. That lands in context as `<channel source="<server>" k="v">content</channel>`. It is a true push with no second connection and no wake limit. Meta keys must be identifiers, letters, digits and underscores only; other keys are dropped silently.
- **Flags.** Allowlisted plugins use `--channels plugin:<name>@<marketplace>`. Custom servers use `--dangerously-load-development-channels server:<name>`. The development flag is ignored with `-p` and the Agent SDK, so it needs interactive sessions, which herdr sessions are. Being in `.mcp.json` alone is not enough: the server must also be named in the flag. Neither flag is in `--help`. Both strings are present in the 2.1.337 binary.
- **Limits:**
  - It needs claude.ai or Console authentication, not Bedrock, Vertex or Foundry.
  - Team and Enterprise orgs block it until an owner enables `channelsEnabled`. Pro and Max users without an org skip those checks.
  - The allowlist is `claude-plugins-official` (Telegram, Discord, iMessage, fakechat).
  - Whether a server given by `--mcp-config` can be a `server:` channel is **not documented**, so it needs a test.
  - Notifications are not acknowledged, and they are dropped silently if the server isn't loaded as a channel.
- **Fit.** It is not SEP-3415, so it would be a third adapter, `channel`. It needs no third-party code.

## What this means for the build

(Written for the first build. Since then `hc-send` and the `AnswerDelivery` port are gone: events are the only delivery, and the same server carries `message.received` and the `send_message` tool. See the README.)

The adapters plug in behind the `AnswerDelivery` port, and config picks one: `hc-send` is the default, then `mcp-events`, then optionally `channel`.

**The per-session herdr-tree MCP server (stdio).** `herdr-tree start` attaches it with `--mcp-config`. It speaks 2026-07-28 and offers:
- The tools `ask` and `close_ask`.
- `events/list`, `events/poll` and `events/stream` for a single event type, `ask.answered`. Its delivery is `["push","poll"]`, its arguments are `{}`, and its payload is `{id, asker, project, title, answer}`.
- Per-session filtering, the "Main gets every answer" rule:
  - the root's server yields every answered ask;
  - a coordinator's server yields its own;
  - a worker's server yields nothing.
- The event store is the existing asks directory. Answered asks carry `resolved`, so the cursor is the latest `resolved` time plus the id. Replay comes free, and the second connection the polyfill opens is harmless because the server holds no state.

**What the mcp-events adapter needs at launch:**
- the plugin installed (a stop point);
- `MCP_EVENTS_CONFIG` set to a per-session file naming the same server;
- `MCP_EVENTS_STATE` set to a per-session directory;
- `MCP_EVENTS_WAKE_GAP_S=0`;
- a way for the session to call `watch_event` once at start.

For that last point, either the role prompt says so, or the brief is prefixed with it. I don't recommend seeding the polyfill's private store.
