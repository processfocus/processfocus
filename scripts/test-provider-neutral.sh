#!/usr/bin/env bash
set -euo pipefail

# Keep Vitest's file filters, coverage provider and report paths for custom runs.
if (($#)); then
  exec vitest run "$@"
fi

# Match the hosting-contract and runtime vitest.config.mts include patterns.
shopt -s globstar nullglob dotglob
# Bun treats paths without ./ as substring filters and skips hidden directories.
files=()
for file in ./{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}; do
  case "$file" in
    */node_modules/*|*/.git/*|*/dist/*|*/test-output/*) continue ;;
  esac
  [[ -f "$file" ]] && files+=("$file")
done
if ((${#files[@]} == 0)); then
  echo "No test files found in src or tests" >&2
  exit 1
fi

exec bun test --isolate --globals=vitest --dots "${files[@]}"
