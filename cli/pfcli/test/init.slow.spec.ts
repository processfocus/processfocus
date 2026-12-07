import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Schema } from "effect"
import Database from "bun:sqlite"
import { afterEach, describe, expect, it } from "bun:test"

const WORKSPACE_ROOT = resolve(__dirname, "..", "..", "..")
const PFCLI = join(WORKSPACE_ROOT, "cli/pfcli/src/main.ts")

const findPackedTarball = (directory: string, packagePrefix: string) => {
  const packageDirectory = join(WORKSPACE_ROOT, "dist/packages", directory)
  const tarballs = readdirSync(packageDirectory).filter(
    (file) => file.startsWith(`${packagePrefix}-`) && file.endsWith(".tgz"),
  )
  const tarball = tarballs.at(0)
  if (tarballs.length !== 1 || tarball === undefined) {
    throw new Error(
      `Expected one ${packagePrefix} tarball in ${packageDirectory}, found ${tarballs.length}`,
    )
  }
  return join(packageDirectory, tarball)
}

const tempDirs: string[] = []

const cleanupDir = (dir: string) => {
  rmSync(dir, { force: true, recursive: true })
}

const adminEmail = "admin@example.com"
const googleCredentials = {
  GOOGLE_CLIENT_ID: "test-google-client",
  GOOGLE_CLIENT_SECRET: "test-google-secret",
}

const scaffoldOrg = (
  providers: readonly string[],
  credentials: Record<string, string>,
) => {
  const parentDir = mkdtempSync(join(tmpdir(), "test-pfcli-init-"))
  tempDirs.push(parentDir)

  const orgPath = join(parentDir, "my-org")
  const packedRuntime = findPackedTarball(
    "processfocus-runtime",
    "processfocus-runtime",
  )
  const packedSdk = findPackedTarball("processfocus", "processfocus")
  const packedLocalRuntime = findPackedTarball(
    "processfocus-runtime-local",
    "processfocus-runtime-local",
  )
  const packedCli = findPackedTarball("processfocus-cli", "processfocus-cli")
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/_(CLIENT_ID|CLIENT_SECRET)$/.test(name),
    ),
  )

  const result = spawnSync(
    "bun",
    [
      PFCLI,
      "init",
      orgPath,
      ...providers.flatMap((provider) => ["--identity-provider", provider]),
      "--email",
      adminEmail,
    ],
    {
      cwd: WORKSPACE_ROOT,
      env: {
        ...env,
        PFCLI_INIT_RUNTIME_OVERRIDE: `file:${packedRuntime}`,
        PFCLI_INIT_SDK_OVERRIDE: `file:${packedSdk}`,
        PFCLI_INIT_LOCAL_RUNTIME_OVERRIDE: `file:${packedLocalRuntime}`,
        PFCLI_INIT_CLI_OVERRIDE: `file:${packedCli}`,
        SQLITE_DATABASE_PATH: "",
        ...credentials,
      },
      encoding: "utf8",
      timeout: 30_000,
    },
  )

  return {
    orgPath,
    status: result.status,
    output: result.stdout + result.stderr,
  }
}

describe("pfcli init slow smoke", () => {
  afterEach(() => {
    for (const dir of tempDirs) cleanupDir(dir)
    tempDirs.length = 0
  })

  it("imports the org during init so the db and frontend JWT exist", () => {
    const { orgPath, status, output } = scaffoldOrg(["google", "github"], {
      ...googleCredentials,
      GITHUB_CLIENT_ID: "test-github-client",
      GITHUB_CLIENT_SECRET: "test-github-secret",
    })
    expect(status, output).toBe(0)
    const dbPath = join(orgPath, "db", "pf.db")
    const orgFilePath = join(orgPath, "src", "org.ts")
    const customCedarPath = join(orgPath, "cedar", "custom.cedar")
    const packageJsonPath = join(orgPath, "package.json")

    expect(existsSync(dbPath)).toBe(true)
    expect(existsSync(packageJsonPath)).toBe(true)
    expect(existsSync(orgFilePath)).toBe(true)
    expect(existsSync(customCedarPath)).toBe(true)
    expect(existsSync(join(orgPath, "src/cloud-deploy.ts"))).toBe(false)
    const packageJson: unknown = JSON.parse(
      readFileSync(packageJsonPath, "utf8"),
    )
    const cliPackage = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          dependencies: Schema.Record(Schema.String, Schema.String),
        }),
      ),
    )(readFileSync(join(WORKSPACE_ROOT, "cli/pfcli/package.json"), "utf8"))
    expect(packageJson).toMatchObject({
      dependencies: {
        "@cedar-policy/cedar-wasm":
          cliPackage.dependencies["@cedar-policy/cedar-wasm"],
        "@tursodatabase/database":
          cliPackage.dependencies["@tursodatabase/database"],
        "@tursodatabase/serverless":
          cliPackage.dependencies["@tursodatabase/serverless"],
        "@tursodatabase/sync": cliPackage.dependencies["@tursodatabase/sync"],
        processfocus: cliPackage.dependencies["processfocus"],
        "@processfocus/runtime-local": cliPackage.dependencies["processfocus"],
      },
    })
    expect(packageJson).not.toHaveProperty(
      "dependencies.@processfocus/cloud-deploy",
    )
    const build = spawnSync("bun", [PFCLI, "build", orgPath], {
      cwd: orgPath,
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(build.status, build.stdout + build.stderr).toBe(0)

    expect(build.stdout).toContain("[1/6] Preparing output directory...")
    expect(output).toContain("Google and Github sign-in configured")

    const orgFile = readFileSync(orgFilePath, "utf8")
    expect(orgFile).toContain('email: "admin@example.com"')
    expect(orgFile).toContain("google: {")
    expect(orgFile).toContain("github: {")
    expect(orgFile).not.toContain("passkey:")

    const customCedar = readFileSync(customCedarPath, "utf8")
    expect(customCedar).toContain(
      'principal == PF::ProviderUser::"admin@example.com"',
    )
    expect(customCedar).toContain(
      'action == PF::Action::"administerOAuthProviders"',
    )
    expect(customCedar).not.toContain('principal in PF::Role::"/Employee"')

    const db = new Database(dbPath, { readonly: true })
    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations_pf'",
      )
      .all()
    db.close()

    expect(tables).toHaveLength(1)

    const jwtResult = spawnSync("bun", [PFCLI, "get-frontend-jwt", orgPath], {
      cwd: WORKSPACE_ROOT,
      env: {
        ...process.env,
        SQLITE_DATABASE_PATH: "",
      },
      encoding: "utf8",
      timeout: 30_000,
    })

    expect(jwtResult.status).toBe(0)
    expect(jwtResult.stdout.trim().split(".")).toHaveLength(3)
  }, 60_000)

  it.each([
    {
      providers: ["passkey"],
      credentials: {},
      storedProviders: ["passkey"],
      signIn: "Passkey",
    },
    {
      providers: ["passkey", "google"],
      credentials: googleCredentials,
      storedProviders: ["google", "passkey"],
      signIn: "Passkey and Google",
    },
  ])(
    "imports an invite-only org with $providers",
    ({ providers, credentials, storedProviders, signIn }) => {
      const { orgPath, status, output } = scaffoldOrg(providers, credentials)
      expect(status, output).toBe(0)
      expect(output.trim()).toBe(
        `Initialising My Org in ${orgPath}

[1/4] Creating project files...
[2/4] Installing dependencies with Bun...
[3/4] Building organisation...
[4/4] Importing organisation into ${join("db", "pf.db")}...
      System migrations applied. No custom migrations to apply.
      ${signIn} sign-in configured for local development.

✅ My Org is ready.
   Start editing in src/org.ts.`,
      )
      expect(existsSync(join(orgPath, "drizzle"))).toBe(false)
      expect(
        existsSync(join(orgPath, "node_modules/@processfocus/runtime-local")),
      ).toBe(true)
      const db = new Database(join(orgPath, "db", "pf.db"), { readonly: true })
      try {
        const activeProviders = db
          .query<{ name: string }, []>(
            "SELECT provider_name AS name FROM pf_oauth_provider WHERE _deleted = 0 ORDER BY provider_name",
          )
          .all()
        expect<readonly string[]>(
          activeProviders.map(({ name }) => name),
        ).toEqual(storedProviders)
        const passkey = db
          .query(
            `SELECT json_extract(provider_config, '$.rpName') AS rpName,
                json_extract(provider_config, '$.inviteOnly') AS inviteOnly
         FROM pf_oauth_provider WHERE provider_name = 'passkey' AND _deleted = 0`,
          )
          .get()
        expect(passkey).toEqual({ rpName: "My Org", inviteOnly: 1 })
        const invitation = db
          .query(
            "SELECT email FROM pf_invitation WHERE invitation_id = 'admin' AND _deleted = 0",
          )
          .get()
        expect(invitation).toEqual({ email: adminEmail })
      } finally {
        db.close()
      }
    },
    60_000,
  )

  it("fails init when frontend sign-in setup fails after import", () => {
    const { status, output } = scaffoldOrg(["google"], {
      ...googleCredentials,
      OAUTH_ISSUER_URL: "invalid-issuer",
    })
    expect(status, output).toBe(1)
    expect(output).toContain("System migrations applied.")
    expect(output).toContain("Importing organisation failed")
    expect(output.match(/Invalid issuer URL: invalid-issuer/g)).toHaveLength(1)
    expect(output).not.toContain("sign-in configured")
    expect(output).not.toContain("My Org is ready")
  }, 60_000)
})
