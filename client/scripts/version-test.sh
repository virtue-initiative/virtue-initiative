#!/usr/bin/env bash
# NO-SPEC: tests a CI helper script.
# Checks the Android version codes virtue_android_build_version_code gives (docs/releasing.md).
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(mktemp -d)"
trap 'rm -rf "${repo}"' EXIT

mkdir -p "${repo}/client/scripts"
cp "${script_dir}/version.sh" "${repo}/client/scripts/version.sh"
git -C "${repo}" init --quiet
git -C "${repo}" config user.email test@example.com
git -C "${repo}" config user.name test

failures=0

set_code() {
  printf 'VERSION=0.1.%s\nANDROID_VERSION_CODE=%s\nAPPLE_BUILD_NUMBER=%s\n' "$1" "$1" "$1" \
    > "${repo}/client/version.properties"
  git -C "${repo}" add -A
  git -C "${repo}" commit --quiet -m "Bump to $1"
}

empty_commit() {
  git -C "${repo}" commit --quiet --allow-empty -m "Change"
}

expect_code() {
  local channel="$1" expected="$2" actual
  actual="$(cd "${repo}/client" && VIRTUE_RELEASE_CHANNEL="${channel}" bash -c \
    'source ./scripts/version.sh && virtue_android_build_version_code')"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "Expected ${expected} for a ${channel} build, got ${actual}." >&2
    failures=$((failures + 1))
  fi
}

set_code 20
expect_code stable 20000
expect_code dev 19001
empty_commit
empty_commit
expect_code dev 19003
# A dev build stays below the release it leads up to.
set_code 21
expect_code dev 20001
expect_code stable 21000

if (( failures > 0 )); then
  echo "${failures} version code test case(s) failed." >&2
  exit 1
fi

echo "All version code test cases passed."
