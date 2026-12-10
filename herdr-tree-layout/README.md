# herdr-tree-layout

A [Herdr app](https://herdr.dev) layout for running a tree of Claude Code sessions:

1. **Main**, the root: a chief of staff that manages projects. You talk to it.
2. **Project coordinators**, one per project: report status to Main and manage workers.
3. **Workers**: implement features, fix bugs, investigate. They do the long-running work.

Sessions message each other with the `send_message` tool of their herdr-tree MCP server, and only along
the tree: Main and its coordinators, a coordinator and its workers. The server refuses any message that
skips a level, and a hook turns Claude Code's own SendMessage away from tree sessions.

A Stop hook keeps a coordinator's questions for the person from getting lost in its chat. When a
coordinator's reply ends with a question put to the person and the turn raised no ask, the hook
raises it, as `herdr-tree ask` would: the question as the title, the end of the reply as detail. It
never blocks the stop and prints nothing. It reads only the final paragraph, skips quoted, relayed
and rhetorical questions, and never raises the same question twice. It is a text heuristic with no
model call. Main is exempt, since the person reads its chat; workers ask their coordinator.

The window is a rail of buttons (Agents, for now), the menu for the selected button (the tree), the
chat with the selected agent, and an inbox of the asks Main and the coordinators raised for you,
with any tree session held up by a prompt (workspace trust, a permission dialog) listed first. Its
**Open** shows that session so you can answer the prompt there; nothing is accepted for you.
Clicking an ask opens it: pick an option or write an answer, and it reaches the asking
session as an `ask.answered` event. Main hears every answer too, so it knows what the person decided across projects.

## Install

```sh
./install.sh                                        # again after every pull
herdr-app do layout.switch '{"name":"herdr-tree"}'  # show it
```

It hard-links the mod into `~/.config/herdr-app/mods/herdr-tree/`, the layout into
`~/.config/herdr-app/layouts/`, and writes `~/.local/bin/herdr-tree`. `./install.sh --remove`
takes it out. Needs `bun`; `bun install` here for the MCP server.

Press **Start main** at the top of the tree, or run `herdr-tree start root`.

## Keys

While this layout shows, `install.sh` adds Ghostty-style keys as the `layout:herdr-tree` section of
`~/.config/herdr-app/keys.json` (from `layout/keys.json`, merged with `jq`; the rest of the file is
left as it was, and `--remove` takes the section out):

| Keys | Moves to |
|---|---|
| `cmd-[` / `cmd-]` | previous / next split in the tab, wrapping |
| `cmd-shift-[` / `cmd-shift-]` | previous / next tab |
| `cmd-alt-[` / `cmd-alt-]` | up / down the agent tree |
| `cmd-b` | hide or show the tree and the inbox together; the rail stays |
| `cmd-w` | close the tab; one holding a live tree session asks first |

## Models and permissions

Each role's model, effort and permission mode, overridable in `~/.config/herdr-tree/config.json`:

| Role | Default |
|---|---|
| root | `claude-opus-5-5`, medium effort, `bypassPermissions` |
| project | `claude-opus-5-5`, medium effort, `bypassPermissions` |
| worker | `claude-sonnet-5-5`, medium effort, `bypassPermissions` |

```json
{ "models": { "worker": { "model": "claude-haiku-5-5", "effort": "low", "permissionMode": "auto" } } }
```

Workers also get Claude Code's advisor, what `/advisor opus` turns on: a stronger model they
consult at key moments. Main and coordinators don't. `workerAdvisor` names its model, `opus` by
default; `"off"`, `false`, `null` or `""` turns it off. It applies on start and on resume, as the
session's `advisorModel` setting, so a running worker gets a change only once it is restarted.

The advisor must be at least as capable as the worker's model, or Claude Code leaves it off: `opus`
suits Sonnet and Opus workers, and a Fable worker needs `fable`. herdr-tree checks the families it
knows (haiku < sonnet < opus < fable), leaves a weaker advisor off and says so when it starts the
worker.

```json
{ "workerAdvisor": "opus" }
```

Every session gets a herdr-tree MCP server of its own (`herdr-tree mcp`), the tree's one bus:

- Tools: `ask` and `close_ask` (Main and coordinators), `send_message {to, text}` and `list_tree`.
  `send_message` enforces the tree rule: a session messages only its parent and its own children, and
  only a session that is running.
- Events ([SEP-3415](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/3415-events-extension.md),
  push and poll): `ask.answered` (the person's answers: Main hears all of them, a coordinator its own)
  and `message.received` (messages from other tree sessions; a worker hears only these). Both are read
  from folders under the state folder (`asks/`, `inbox/<name>/`), and a change wakes the push at once.

Answers and messages reach a session only as events. Until Claude Code supports Events itself, the
client is the
[mcp-events](https://github.com/idosal/AgentPolyfill/tree/main/polyfills/events/claude-code) plugin,
loaded from `pluginDirs` or installed; each session is told to `watch_event` the events it needs at
start. A `PreToolUse` hook on Claude Code's own SendMessage denies a send to a tree session and points
at `send_message`; names outside the tree (subagents, sessions you started by hand) pass. Notes:
`docs/mcp-events-research.md`.

```json
{ "pluginDirs": ["/path/to/AgentPolyfill/polyfills/events/claude-code/mod"] }
```

## Harnesses

A session runs on Claude Code (the default) or OpenCode, chosen per role, so a tree can mix them:

```json
{ "harness": { "worker": "opencode" }, "opencodeModels": { "worker": { "model": "provider/model" } } }
```

A session keeps the harness it started on when it resumes (its record and its `agent.harness` label
say which; sessions from before harnesses are Claude Code). `models` and the defaults above are
Claude model ids, so a role on OpenCode takes its model from `opencodeModels` as `provider/model`,
and without one OpenCode's own default.

OpenCode (2.5.1 or newer, signed in to a provider) is started as `opencode --standalone --session
<id>` with a config file of its own per session (`<state>/opencode/<name>/opencode.jsonc`): the role
prompt as an agent, the session's herdr-tree MCP server with Code Mode off, and the plugin in
`opencode-plugin/herdr-tree`. The plugin switches the session to that agent and model, submits the
first prompt and hands each ended turn to `herdr-tree stop-guard`; its TUI half (`tui.ts`) points the view at the session, which the TUI would otherwise leave on its home screen. `bypassPermissions` becomes
`--auto`. Instruction files are read as OpenCode reads them. Differences from Claude Code:

- Events arrive through OpenCode's own MCP Events: the session is told to create one automation per
  event (in `execute`, `tools.automation.create`) and each event is steered into it as an "External
  MCP event" prompt, within tens of milliseconds.
- There is no advisor; a worker on OpenCode starts without one and says so.
- Each OpenCode session has its own data and state dirs (`<state>/opencode/<name>/{data,state}`, as
  `XDG_DATA_HOME` and `XDG_STATE_HOME`; your home and config stay yours). OpenCode runs every
  automation of a data dir in one process, so sessions sharing a dir would wake in each other's. A new
  dir imports your `auth.json` once, through a symlink (never a copy); a login or token refresh made
  later stays in that session's dir. A session started before this change resumes in your shared store.
- No PreToolUse hook: the tree rule is enforced by `send_message` itself, and OpenCode has no
  built-in SendMessage to deny.

A coordinator started without `--cwd` works in its own folder, `<projectsRoot>/<name>`, created if
missing. `projectsRoot` defaults to `~/projects`; an explicit `--cwd` wins. The project folder is a
container, and the role prompts tell sessions to keep it that way:

```
~/projects/<name>/
  <repo>/              the project's repositories and shared clones; workers start here
  worktrees/<name>/    git worktrees
  local/               local-only material: screenshots, notes, scratch
```

```json
{ "projectsRoot": "~/projects" }
```

## The `herdr-tree` command

Sessions use it themselves; their role prompts (`roles/`) say how.

```
herdr-tree start root [name]                         the person starts Main, or resumes the newest root
herdr-tree start project <name> [--cwd] --brief      Main starts a coordinator
herdr-tree start worker <name> --cwd <dir> --brief   a coordinator starts a worker
herdr-tree resume <name>                             reopen a closed session with its conversation
herdr-tree ls                                        the live tree
herdr-tree records                                   every session on record, live or not
herdr-tree ask <title> --option ... --recommend <n>  raise an ask (Main and coordinators)
herdr-tree asks | answer <id> <text> | close <id>    the inbox
herdr-tree mcp                                       a session's MCP server (started by Claude Code)
```

Each session is a herdr-core terminal labelled `tree.role`, `tree.name`, `tree.project` and
`tree.parent`, in a Herdr space per project and a tab per session. Asks and launch records live in
`~/.local/state/herdr-tree/`.

A closed session comes back with its conversation. `start` with a name on record whose transcript
still exists resumes it, and `start root` resumes the newest root on record, whatever its name; `--new`
starts a fresh conversation instead. The sidebar's **Reopen** does the same for the root. Each record
keeps the session's id, folder, space and tab. Claude Code files transcripts by working folder, so
when a session's newest transcript sits under another folder's key (after a move), resume copies it
under the recorded folder first, keeping a `.bak` of whatever it replaces.

## Layout

```
bin/herdr-tree.ts   the command
lib/                launch planning, asks, the messaging and asks guards (tested)
roles/              the system prompt appended for each role
mod/                the Herdr mod: rail, tree, inbox and ask dialog, by the `part` prop
layout/             the Herdr layout and its preview
tests/              bun test
```
