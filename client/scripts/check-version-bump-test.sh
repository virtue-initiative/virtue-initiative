#!/usr/bin/env bash
# NO-SPEC: tests a CI helper script.
set -euo pipefail

checker="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-version-bump.sh"
temp_dir="$(mktemp -d)"
trap 'rm -rf "${temp_dir}"' EXIT

failures=0

write_properties() {
  local file="$1"
  local version="$2"
  local code="$3"

  printf 'VERSION=%s\nANDROID_VERSION_CODE=%s\nAPPLE_BUILD_NUMBER=%s\n' \
    "${version}" "${code}" "${code}" > "${file}"
}

expect_result() {
  local expected="$1"
  local base_version="$2"
  local head_version="$3"

  write_properties "${temp_dir}/base.properties" "${base_version}" 20
  write_properties "${temp_dir}/head.properties" "${head_version}" 21

  local result="pass"
  if ! "${checker}" "${temp_dir}/base.properties" "${temp_dir}/head.properties" >/dev/null 2>&1; then
    result="fail"
  fi

  if [[ "${result}" != "${expected}" ]]; then
    echo "Expected ${expected} for ${base_version} -> ${head_version}, got ${result}." >&2
    failures=$((failures + 1))
  fi
}

expect_result pass 0.1.9 0.1.10
expect_result fail 0.1.9 0.1.9
expect_result fail 0.1.9 0.1.1
expect_result pass 0.1.8 0.1.9
expect_result pass 0.9.0 0.10.0
expect_result fail 0.10.0 0.9.9
expect_result fail 0.1.9 not-a-version

if (( failures > 0 )); then
  echo "${failures} check-version-bump test case(s) failed." >&2
  exit 1
fi

echo "All check-version-bump test cases passed."
