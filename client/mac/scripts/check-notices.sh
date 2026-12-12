#!/usr/bin/env bash
# CLIENT-038: checks that each Virtue.app given bundles the third party notices
# with the Rust crates and Sparkle's license. Usage: check-notices.sh APP...
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: $0 VIRTUE_APP..." >&2; exit 2; }
for app in "$@"; do
  file="$app/Contents/Resources/THIRD_PARTY_NOTICES.txt"
  [ -s "$file" ] || {
    echo "ERROR: $file is missing or empty" >&2
    exit 1
  }
  # The crates, the Sparkle section, and Sparkle's own LICENSE text.
  for text in "Rust crates (" "Sparkle" "Andy Matuschak" "bsdiff" "ed25519"; do
    grep -qF "$text" "$file" || {
      echo "ERROR: $file does not contain \"$text\"" >&2
      exit 1
    }
  done
  echo "ok: $app bundles THIRD_PARTY_NOTICES.txt ($(wc -c <"$file" | tr -d ' ') bytes)"
done
