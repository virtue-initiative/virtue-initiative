#!/usr/bin/env bash
# CLIENT-038: checks that each VirtueIOS.app given bundles the third party
# notices with the Rust crates. Usage: check-notices.sh APP...
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: $0 VIRTUE_IOS_APP..." >&2; exit 2; }
for app in "$@"; do
  file="$app/THIRD_PARTY_NOTICES.txt"
  [ -s "$file" ] || {
    echo "ERROR: $file is missing or empty" >&2
    exit 1
  }
  for text in "Third party notices for Virtue for iOS" "Rust crates (" "MIT License"; do
    grep -qF "$text" "$file" || {
      echo "ERROR: $file does not contain \"$text\"" >&2
      exit 1
    }
  done
  echo "ok: $app bundles THIRD_PARTY_NOTICES.txt ($(wc -c <"$file" | tr -d ' ') bytes)"
done
