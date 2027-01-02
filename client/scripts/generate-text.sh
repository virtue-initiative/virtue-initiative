#!/usr/bin/env bash
# Writes the app text generated from text/ (docs/text.md), which the Swift code needs to compile.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# remote-apple-build.sh copies only client/ to the Mac, with the files already written.
[[ -f "$REPO_ROOT/scripts/text.ts" ]] || exit 0
# Xcode runs scheme actions with a short PATH.
PATH="$PATH:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin"
command -v bun >/dev/null || { echo "bun is needed to write the app text." >&2; exit 1; }
bun "$REPO_ROOT/scripts/text.ts"
