#!/bin/sh
# Publish to production. Spacefast refuses to publish a folder holding agent config files
# (.claude/launch.json, the editor's launch config), so it steps aside during the upload and comes back after.
set -e
cd "$(dirname "$0")/.."
hold=$(mktemp -d)
[ -d .claude ] && mv .claude "$hold/.claude"
trap '[ -d "$hold/.claude" ] && mv "$hold/.claude" .claude; rmdir "$hold" 2>/dev/null || true' EXIT
sf publish --space fork --target production --wait -y "$@"
