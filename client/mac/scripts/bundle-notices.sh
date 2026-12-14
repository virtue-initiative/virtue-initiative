#!/bin/sh
# Xcode build phase (CLIENT-038): puts THIRD_PARTY_NOTICES.txt in the app's
# Resources. That is the macOS notices file `just notices macos` writes (the
# Rust crates), then the full text of Sparkle's LICENSE, which also covers the
# code Sparkle bundles (bsdiff, ed25519 and others). The Sparkle checkout is the
# one SwiftPM resolved into this build's derived data. Fails if either is missing.
set -eu

SRC="${SRCROOT:?run this from an Xcode build phase}/../target-notices/macos/THIRD_PARTY_NOTICES.txt"
if [ ! -s "$SRC" ]; then
  echo "error: $SRC is missing. Run 'just notices macos' (CLIENT-038)." >&2
  exit 1
fi

SPARKLE_LICENSE="${VIRTUE_SPARKLE_LICENSE:-$BUILD_DIR/../../SourcePackages/checkouts/Sparkle/LICENSE}"
if [ ! -s "$SPARKLE_LICENSE" ]; then
  echo "error: Sparkle's LICENSE is not at $SPARKLE_LICENSE. Resolve the Swift packages first (CLIENT-038)." >&2
  exit 1
fi

DEST_DIR="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
mkdir -p "$DEST_DIR"
{
  cat "$SRC"
  printf '%s\n' \
    '================================================================================' \
    'Sparkle' \
    '' \
    'Virtue checks for updates with Sparkle, https://sparkle-project.org. Its source' \
    'code is at https://github.com/sparkle-project/Sparkle. This is its LICENSE file,' \
    'which also covers the code it bundles.' \
    '' \
    '--------------------------------------------------------------------------------' \
    ''
  cat "$SPARKLE_LICENSE"
  printf '\n'
} >"$DEST_DIR/THIRD_PARTY_NOTICES.txt"
echo "Bundled THIRD_PARTY_NOTICES.txt ($(wc -c <"$DEST_DIR/THIRD_PARTY_NOTICES.txt" | tr -d ' ') bytes)"
