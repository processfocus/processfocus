import { spawnSync } from "node:child_process"
import { appendFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

const orgPath = process.env["PF_ORG"]
if (!orgPath)
  throw new Error("The MCP List fixture needs a disposable demo copy")
const org = realpathSync(orgPath)
if (
  dirname(org) !== realpathSync(process.env["PF_TEMP_ORG_ROOT"] ?? tmpdir()) ||
  !basename(org).startsWith("pf-temp-org-demo-")
) {
  throw new Error("The MCP List fixture needs a disposable demo copy")
}

const args = process.argv.slice(2)
const [command, ...rest] = args[0] === "--" ? args.slice(1) : args
if (!command)
  throw new Error("Expected a command to run with the MCP List fixture")

// Extend only the copied organisation, using the same Purchase Order data.
appendFileSync(
  join(org, "src/org.ts"),
  `
import { Schema as ES } from "effect"
import { List } from "@pf/process"
import { purchaseOrdersForm } from "./forms/org-forms"
import { DemoOperations } from "./schema"

// The Settings journey needs its Administrator invitation to stay pending.
new Invitation(org, "e2e-mcp-abandon-admin", {
  email: "mcp-abandon-admin@example.com",
  roles: [employee, administrator],
})

const mcpPurchaseOrdersView = {
  startProcess: purchaseRequest,
  defaultPageSize: 1,
  output: { id: ES.String, item: ES.String, price: ES.Number },
  query: (ctx: import("@pf/process").ListQueryContext) =>
    Effect.gen(function* () {
      const ops = yield* DemoOperations
      return yield* ops.queryPurchaseOrders(ctx)
    }).pipe(Effect.orDie),
}

new List(org, "purchase-orders-browse-only", {
  ...mcpPurchaseOrdersView,
  name: "Purchase Orders (Browse Only)",
  roles: [employee],
})

new List(org, "purchase-orders-restricted-detail", {
  ...mcpPurchaseOrdersView,
  name: "Purchase Orders (Restricted Detail)",
  roles: [employee],
  form: () => purchaseOrdersForm.fields,
  itemQuery: (id) =>
    Effect.gen(function* () {
      const ops = yield* DemoOperations
      return yield* ops.queryPurchaseOrderById(id)
    }).pipe(Effect.orDie),
})
`,
)
appendFileSync(
  join(org, "cedar/ci.cedar"),
  `
permit (
    principal is PF::ProviderUser,
    action == PF::Action::"issueDelegationSecret",
    resource is PF::ProviderUser
) when { principal == resource && context has humanSession && context.humanSession };
permit (
    principal is PF::ProviderUser,
    action == PF::Action::"listDelegationTokens",
    resource is PF::ProviderUser
) when { principal == resource };
// Exercise abandon over MCP using a Process-scoped permit in the copied org.
permit (
    principal in PF::Role::"/Administrator",
    action == PF::Action::"abandon",
    resource in PF::Process::"/finance/purchase-request"
);
// This named viewer would otherwise have write and settings access. The shared
// ceiling must still hold when the app uses its token directly at GraphQL.
permit (principal is PF::Delegation, action, resource)
when {
    principal.owner == PF::ProviderUser::"employee-finance-manager@example.com" &&
    principal.name like "MCP Test View work *"
};
// Exercise fresh verification during consent for this Passkey persona.
forbid (
    principal == PF::ProviderUser::"employee-finance-manager@example.com",
    action == PF::Action::"issueDelegationSecret",
    resource
) unless { context has humanAuthentication && context.humanAuthentication.ageMillis <= 10000 };
// Exercise permanently blocked consent independently of the general test permit.
forbid (
    principal == PF::ProviderUser::"settings-providers@example.com",
    action == PF::Action::"issueDelegationSecret",
    resource is PF::ProviderUser
);
forbid (
    principal,
    action == PF::Action::"query",
    resource == PF::GraphQLField::"Query.listItemPurchaseOrdersRestrictedDetail"
);
`,
)

const liveOrgFile = process.env["FRONTEND_E2E_LIVE_ORG_FILE"]
if (liveOrgFile) writeFileSync(liveOrgFile, org, { mode: 0o600 })
const result = spawnSync(command, rest, { stdio: "inherit" })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
