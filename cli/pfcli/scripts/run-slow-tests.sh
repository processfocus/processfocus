#!/usr/bin/env bash

set -euo pipefail

export PFCLI_TEST_FIXTURE_ROOT
PFCLI_TEST_FIXTURE_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/pfcli-fixtures-XXXXXX")"
source ../../scripts/test-temp.sh
trap 'cleanup_temp_path "$PFCLI_TEST_FIXTURE_ROOT"' EXIT

shopt -s nullglob

slow_test_files=(test/*.slow.spec.ts)

if [ ${#slow_test_files[@]} -eq 0 ]; then
  exit 0
fi

# Keep one fixture root per run: test-helpers.ts locks each shared build and
# database until ready, then gives each test a private copy. Pair isolated
# files so real socket and token waits can overlap other work.
for ((i = 0; i < ${#slow_test_files[@]}; i += 2)); do
  bun test "${slow_test_files[@]:i:2}" --parallel=2 --isolate --max-concurrency=1 --timeout=60000
done
