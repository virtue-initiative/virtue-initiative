#!/usr/bin/env bash
# CLIENT-038: checks that each APK or app bundle given packages the third party
# notices, with all three of their Android parts. Usage: check-notices.sh FILE...
set -euo pipefail

[ $# -gt 0 ] || { echo "usage: $0 APK_OR_AAB..." >&2; exit 2; }
for archive in "$@"; do
  case "$archive" in
    *.aab) entry="base/assets/THIRD_PARTY_NOTICES.txt" ;;
    *) entry="assets/THIRD_PARTY_NOTICES.txt" ;;
  esac
  notices="$(unzip -p "$archive" "$entry" 2>/dev/null)" || {
    echo "ERROR: $archive has no $entry" >&2
    exit 1
  }
  for heading in "Rust crates (" "Android libraries (" "Open source software in ML Kit"; do
    grep -qF "$heading" <<<"$notices" || {
      echo "ERROR: $entry in $archive has no \"$heading\" section" >&2
      exit 1
    }
  done
  echo "ok: $archive packages $entry"
done
