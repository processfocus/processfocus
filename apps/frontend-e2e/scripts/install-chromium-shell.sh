#!/usr/bin/env bash
set -euo pipefail

node_modules/.bin/playwright install --only-shell chromium
if [[ ${1:-} == --with-deps ]]; then
  launch='require("@playwright/test").chromium.launch().then(browser => browser.close())'
  if ! node -e "$launch"; then
    node_modules/.bin/playwright install-deps chromium
    node -e "$launch"
  fi
fi
