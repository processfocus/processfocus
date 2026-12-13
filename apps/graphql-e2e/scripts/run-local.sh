#!/usr/bin/env bash
set -euo pipefail

# Compile the production routes used for Passkey registration, logout and login.
# Each worker supplies its own live issuer and GraphQL endpoint at server start.
# Stage outside the Dashboard project so neither generated inputs nor Next output
# can overwrite a distribution build in the same checkout.
root=$(cd ../.. && pwd)
mkdir -p "$root/tmp"
stage=$(mktemp -d "$root/tmp/graphql-dashboard.XXXXXXXX")
source "$root/scripts/test-temp.sh"
trap 'cleanup_temp_path "$stage"' EXIT
app="$stage/apps/frontend"
(
  cd "$root"
  git ls-files --cached --others --exclude-standard -z -- apps/frontend \
    packages/{form,shadcn-components}/src tsconfig.base.json |
    rsync -a --from0 --files-from=- ./ "$stage/"
)
mkdir -p "$app/lib/generated"
cp -R "$root/apps/frontend/lib/generated/gql" "$app/lib/generated/"
# Keep dependencies outside the project scanned by the CSS compiler.
ln -s "$root/apps/frontend/node_modules" "$stage/node_modules"
NX_WORKSPACE_ROOT="$stage" PF_ORG="$root/examples/demo" \
  bash "$app/scripts/prepare-build-inputs.sh"
(
  cd "$app"
  export NODE_ENV=production PF_DASHBOARD_PROJECT_BUILD=1
  export PF_RUNTIME_ROOT="$root" PF_DASHBOARD_SOURCE_ROOT="$stage"
  "$stage/node_modules/.bin/next" build --experimental-build-mode compile \
    --debug-build-paths 'app/api/auth/**,app/register/**,app/login/**,app/(protected)/page.tsx'
)

GRAPHQL_E2E_DASHBOARD="$app" NODE_ENV=development NODE_OPTIONS=--enable-source-maps \
  bun cucumber-js --import 'dist/index.js' ${CI:+--retry 2} "$@"
