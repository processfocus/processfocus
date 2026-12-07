import { spawnSync } from "node:child_process"
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

// Run inside run-temp-org --copy: provision configuration, never sessions.
const org = process.env["PF_ORG"]
if (!org?.includes("pf-temp-org-"))
  throw new Error("Disposable organisation required")
const cloudMcp = process.argv.includes("--cloud-mcp")
const workspace = process.argv.includes("--workspace")
const workspaceClientId = "controlled-workspace-client"
if (cloudMcp) {
  appendFileSync(
    join(org, "cedar/custom.cedar"),
    `
// Local controlled-SSO acceptance fixture: the other customer cannot issue.
forbid (
  principal == PF::ProviderUser::"customer-b@example.com",
  action == PF::Action::"issueDelegationSecret",
  resource is PF::ProviderUser
);
`,
  )
} else {
  const source = join(org, "src/org.ts")
  const original = readFileSync(source, "utf8")
  const passkey = / {4}passkey: \{\s*rpName: "Process Focus Demo",\s*\},/
  if (!passkey.test(original))
    throw new Error(
      "Demo Passkey configuration changed; cannot ensure SSO-only",
    )
  let configured = original.replace(passkey, "")
  if (workspace) {
    const google =
      / {6}google: \{\s*clientID: googleClientId,\s*clientSecret: googleClientSecret,\s*scopes: \["openid", "email", "profile"\],\s*\},/
    const port = process.env["FRONTEND_PORT"]
    if (!port || !google.test(configured))
      throw new Error(
        "Workspace journey needs a Dashboard port and Google configuration",
      )
    configured = configured.replace(
      google,
      `      google: {
        configurations: {
          workspace: {
            clientID: ${JSON.stringify(workspaceClientId)},
            clientSecret: "controlled-workspace-secret",
            scopes: ["openid", "email", "profile"],
            allowedWorkspaceDomains: ["processfocus.com"],
            clients: [{
              clientId: "frontend",
              redirectUri: ${JSON.stringify(`http://localhost:${port}/api/auth/callback`)},
            }],
          },
        },
      },`,
    )
  }
  writeFileSync(source, configured)
}
const env: NodeJS.ProcessEnv = {
  ...process.env,
  MY_EMAIL: "test@example.com",
  GOOGLE_CLIENT_ID: "controlled-client",
  GOOGLE_CLIENT_SECRET: "controlled-secret",
  SSO_ONLY_JOURNEY: workspace ? "0" : "1",
  SSO_PROVIDER_PORT: workspace
    ? (process.env["SSO_PROVIDER_PORT"] ?? "4599")
    : "0",
  SQLITE_DATABASE_PATH: join(org, "db/pf.db"),
  NODE_ENV: "development",
  ...(workspace
    ? {
        GOOGLE_WORKSPACE_ENABLED: "true",
        GOOGLE_WORKSPACE_CLIENT_ID: workspaceClientId,
      }
    : {}),
  ...(cloudMcp
    ? {
        PF_ENV: "dev",
        SSO_USER_EMAIL: "customer-a@example.com",
        SSO_OTHER_EMAIL: "customer-b@example.com",
        TURSO_API_TOKEN: "isolated-local-test",
        TURSO_ORG: "isolated-local-test",
        AWS_EC2_METADATA_DISABLED: "true",
      }
    : {}),
}
delete env["PF_BYPASS_AUTH"]
for (const args of [
  ["cli/pfcli/src/main.ts", "import", org],
  ["apps/frontend-e2e/scripts/run-sso-runtime.mjs"],
]) {
  const result = spawnSync(process.execPath, args, { env, stdio: "inherit" })
  if (result.error) throw result.error
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1
    break
  }
}
