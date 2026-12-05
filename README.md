# Claude Code plugins

A personal [Claude Code](https://code.claude.com) plugin marketplace.

## Install

```
/plugin marketplace add <owner>/claude-plugins
/plugin install <plugin>@zamua
```

## Plugins

- **[telegram](plugins/telegram/)**: route one Telegram bot's forum topics to many concurrent agent conversations.
- **[code-review](plugins/code-review/)**: review code from ownership and approach down to the fourteen clean-code smells.

## Found plugins

Plugins by other people that are worth keeping. Each is either a copy under `plugins/` with credit, or a reference to the author's repository pinned to a commit, so an update is a deliberate change here.

- **[clean-copy](plugins/clean-copy/)**: cut interface copy that shouldn't exist, adapted from a skill by Rachel ([@chaotictransfem](https://x.com/chaotictransfem)).
- **[modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance)**: current web platform best practices for HTML, CSS and client-side JavaScript, by Google Chrome (pinned reference).

## Herdr

- **[herdr-tree-layout](herdr-tree-layout/)**: a Herdr layout for a tree of Claude sessions (Main, project coordinators, workers), with an agents rail, the tree, the chat and an inbox of asks.

## License

MIT: see [LICENSE](LICENSE).
