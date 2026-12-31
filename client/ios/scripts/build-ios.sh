#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CLIENT_ROOT="$(cd "${IOS_DIR}/.." && pwd)"
PROJECT_PATH="$IOS_DIR/VirtueIOS.xcodeproj"
SCHEME="VirtueIOS"
CONFIGURATION="Debug"
DERIVED_DATA_PATH="$IOS_DIR/.derived-data"
DESTINATION="generic/platform=iOS Simulator"
TEAM_ID="${TEAM_ID:-}"
BUNDLE_ID="${BUNDLE_ID:-org.virtueinitiative.virtueios}"
CODE_SIGNING_ALLOWED="${CODE_SIGNING_ALLOWED:-YES}"
ARCH=""
SDK=""

source "${CLIENT_ROOT}/scripts/version.sh"

MARKETING_VERSION="$(virtue_base_version)"
CURRENT_PROJECT_VERSION="$(virtue_apple_build_number)"
VIRTUE_BUILD_LABEL="$(virtue_build_label)"

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --destination <xcodebuild destination>   Default: ${DESTINATION}
  --team-id <apple development team id>    Optional for simulator, required for device signing
  --bundle-id <bundle identifier>          Default: ${BUNDLE_ID}
  --configuration <Debug|Release>          Default: ${CONFIGURATION}
  --derived-data <path>                    Default: ${DERIVED_DATA_PATH}
  --code-signing-allowed <YES|NO>          Default: ${CODE_SIGNING_ALLOWED}
  --arch <x86_64|arm64>                    Build only this arch. Default: Xcode's choice
  --sdk <iphonesimulator|iphoneos>         Build the app target against an SDK instead of the scheme
                                           against a destination. Xcode finds no destinations when no
                                           simulator runtime exactly matches its SDK, as on a Mac with
                                           Xcode 16.4 and the iOS 18.6 runtime.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --destination)
      DESTINATION="$2"
      shift 2
      ;;
    --team-id)
      TEAM_ID="$2"
      shift 2
      ;;
    --bundle-id)
      BUNDLE_ID="$2"
      shift 2
      ;;
    --configuration)
      CONFIGURATION="$2"
      shift 2
      ;;
    --derived-data)
      DERIVED_DATA_PATH="$2"
      shift 2
      ;;
    --code-signing-allowed)
      CODE_SIGNING_ALLOWED="$2"
      shift 2
      ;;
    --arch)
      ARCH="$2"
      shift 2
      ;;
    --sdk)
      SDK="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

ARGS=(
  -project "$PROJECT_PATH"
  -configuration "$CONFIGURATION"
  VIRTUE_APP_BUNDLE_ID="$BUNDLE_ID"
  MARKETING_VERSION="$MARKETING_VERSION"
  CURRENT_PROJECT_VERSION="$CURRENT_PROJECT_VERSION"
  VIRTUE_BUILD_LABEL="$VIRTUE_BUILD_LABEL"
  CODE_SIGNING_ALLOWED="$CODE_SIGNING_ALLOWED"
)

if [[ -n "$SDK" ]]; then
  # -derivedDataPath needs a scheme. These put the output in the same places.
  ARGS+=(
    -target "$SCHEME"
    -sdk "$SDK"
    SYMROOT="$DERIVED_DATA_PATH/Build/Products"
    OBJROOT="$DERIVED_DATA_PATH/Build/Intermediates.noindex"
  )
else
  ARGS+=(-scheme "$SCHEME" -destination "$DESTINATION" -derivedDataPath "$DERIVED_DATA_PATH")
fi

if [[ -n "$ARCH" ]]; then
  ARGS+=(ARCHS="$ARCH" ONLY_ACTIVE_ARCH=NO)
fi

if [[ -n "$TEAM_ID" ]]; then
  ARGS+=(
    DEVELOPMENT_TEAM="$TEAM_ID"
    CODE_SIGN_STYLE=Automatic
    -allowProvisioningUpdates
  )
fi

# A Simulator build has no team to sign with, but the App Group entitlement only
# takes effect when the app and the extension are signed (CLIENT-002), so sign
# them ad hoc during the build. Signing afterwards leaves the group preferences
# unshared. --sdk wins over --destination, which xcodebuild then ignores.
is_simulator() {
  if [[ -n "$SDK" ]]; then [[ "$SDK" == "iphonesimulator" ]]; return; fi
  [[ "$DESTINATION" == *Simulator* ]] && return
  [[ "$DESTINATION" =~ id=([^,]+) ]] && xcrun simctl list devices | grep -q "${BASH_REMATCH[1]}"
}
if [[ "$CODE_SIGNING_ALLOWED" == "YES" && -z "$TEAM_ID" ]] && is_simulator; then
  ARGS+=(
    CODE_SIGN_IDENTITY="-"
    CODE_SIGN_STYLE=Manual
    PROVISIONING_PROFILE_SPECIFIER=""
  )
fi

# The notices for the Rust crates (CLIENT-038), which the "Bundle Third Party
# Notices" build phase puts in the app. remote-apple-build.sh writes them on
# Linux along with the Rust it prebuilds.
if [[ -z "${VIRTUE_IOS_RUST_PREBUILT:-}" ]]; then
  command -v bun >/dev/null || { echo "bun is needed to write the third party notices." >&2; exit 1; }
  cargo about --version >/dev/null 2>&1 ||
    { echo "cargo-about is needed to write the third party notices (cargo install --locked cargo-about --features cli)." >&2; exit 1; }
  bun "${CLIENT_ROOT}/../scripts/notices.ts" ios
fi

"${CLIENT_ROOT}/scripts/generate-text.sh"

xcodebuild "${ARGS[@]}" build

echo "Build complete"
echo "Derived data: $DERIVED_DATA_PATH"
