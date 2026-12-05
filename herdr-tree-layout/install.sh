#!/usr/bin/env bash
# Installs the agent tree into Herdr: the herdr-tree mod and layout, and the herdr-tree command.
# Mod files are hard links, not symlinks: Herdr refuses mod code whose real path is outside its mod
# folder. A git pull or checkout replaces files and breaks the links, so run this again after one.
#
#   install.sh            install (or refresh after a pull)
#   install.sh --remove   take it all out again
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
app=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
bin=$HOME/.local/bin
mod=$app/mods/herdr-tree
keys=$app/keys.json

# Sets or removes only our "layout:herdr-tree" section of the person's keys.json; jq keeps the rest as it was
keys() {
  [ -f "$keys" ] || { echo "No $keys; skipped the herdr-tree keys" >&2; return 0; }
  command -v jq >/dev/null || { echo "herdr-tree keys need jq; skipped them" >&2; return 0; }
  local tmp=$keys.herdr-tree.tmp
  if [ "$1" = remove ]; then jq 'del(.["layout:herdr-tree"])' "$keys" > "$tmp"
  else jq --slurpfile add "$here/layout/keys.json" '. + $add[0]' "$keys" > "$tmp"; fi
  if cmp -s "$tmp" "$keys"; then rm "$tmp"; else mv "$tmp" "$keys"; fi
}

if [ "${1:-}" = --remove ]; then
  keys remove
  rm -rf "$mod" "$app/layouts/herdr-tree.json" "$app/layouts/herdr-tree.svg" "$bin/herdr-tree"
  echo "Removed. Switch Herdr back with: herdr-app do layout.switch '{\"name\":\"main\"}'"
  exit 0
fi

bun=$(command -v bun) || { echo "herdr-tree needs bun on PATH" >&2; exit 1; }

# The herdr-tree MCP server (lib/mcp.ts) needs the MCP SDK; the lockfile pins it
(cd "$here" && "$bun" install --frozen-lockfile >/dev/null)

mkdir -p "$mod" "$app/layouts" "$bin"
find "$mod" -type f -delete
for f in "$here"/mod/*; do
  case $(basename "$f") in gpui-kit.d.ts | jsconfig.json) continue ;; esac
  ln -f "$f" "$mod/"
done
ln -f "$here/layout/herdr-tree.json" "$app/layouts/herdr-tree.json"
ln -f "$here/layout/herdr-tree.svg" "$app/layouts/herdr-tree.svg"

cat > "$bin/herdr-tree" <<EOF
#!/bin/sh
# Written by $here/install.sh
HERDR_TREE_CLI="$bin/herdr-tree" exec "$bun" "$here/bin/herdr-tree.ts" "\$@"
EOF
chmod +x "$bin/herdr-tree"
keys set

echo "Installed. Show it with: herdr-app do layout.switch '{\"name\":\"herdr-tree\"}'"
