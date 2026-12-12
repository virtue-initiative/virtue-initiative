#!/bin/sh
# Xcode build phase (CLIENT-038): puts THIRD_PARTY_NOTICES.txt in the app's
# resources. That is the iOS notices file `just notices ios` writes (the Rust
# crates). The app uses no Swift packages from outside this repo, so there is
# nothing to append. Fails if the file is missing.
set -eu

SRC="${SRCROOT:?run this from an Xcode build phase}/../target-notices/ios/THIRD_PARTY_NOTICES.txt"
if [ ! -s "$SRC" ]; then
  echo "error: $SRC is missing. Run 'just notices ios' (CLIENT-038)." >&2
  exit 1
fi

DEST_DIR="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH"
mkdir -p "$DEST_DIR"
cp "$SRC" "$DEST_DIR/THIRD_PARTY_NOTICES.txt"
echo "Bundled THIRD_PARTY_NOTICES.txt"
