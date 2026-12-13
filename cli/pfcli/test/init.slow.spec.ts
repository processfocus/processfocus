import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { Schema } from "effect"
import { parseBrowserPluginArtifactManifest } from "@pf/process"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"
import Database from "bun:sqlite"
import { afterEach, describe, expect, it } from "bun:test"

const WORKSPACE_ROOT = resolve(__dirname, "..", "..", "..")
const PFCLI = join(WORKSPACE_ROOT, "cli/pfcli/src/main.ts")
const DEV_PASSKEY_SETUP =
  "node_modules/@processfocus/cli/dist/dev-passkey-setup.mjs"

const findPackedTarball = (packagePrefix: string) => {
  const packageDirectory = join(WORKSPACE_ROOT, "dist/packages", packagePrefix)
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
  cleanupTempPathSync(dir)
}

const adminEmail = "first-admin@example.com"
const googleCredentials = {
  GOOGLE_CLIENT_ID: "test-google-client",
  GOOGLE_CLIENT_SECRET: "test-google-secret",
}

const scaffoldOrg = (
  providers: readonly string[],
  credentials: Record<string, string>,
  orgArgument = "./my-first-org/",
) => {
  const parentDir = mkdtempSync(join(tmpdir(), "test-pfcli-init-"))
  tempDirs.push(parentDir)

  const orgPath = resolve(parentDir, orgArgument)
  const packedRuntime = findPackedTarball("processfocus-runtime")
  const packedSdk = findPackedTarball("processfocus")
  const packedLocalRuntime = findPackedTarball("processfocus-runtime-local")
  const packedCli = findPackedTarball("processfocus-cli")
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
      orgArgument,
      ...providers.flatMap((provider) => ["--identity-provider", provider]),
      "--email",
      adminEmail,
    ],
    {
      cwd: parentDir,
      env: {
        ...env,
        PFCLI_INIT_RUNTIME_OVERRIDE: `file:${packedRuntime}`,
        PFCLI_INIT_SDK_OVERRIDE: `file:${packedSdk}`,
        PFCLI_INIT_LOCAL_RUNTIME_OVERRIDE: `file:${packedLocalRuntime}`,
        PFCLI_INIT_CLI_OVERRIDE: `file:${packedCli}`,
        PFCLI_INIT_CLOUD_DEPLOY_OVERRIDE: `file:${findPackedTarball("processfocus-cloud-deploy")}`,
        PFCLI_INIT_HOSTING_CONTRACT_OVERRIDE: `file:${findPackedTarball("processfocus-hosting-contract")}`,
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

  it("imports the org during init and builds both starter forms", async () => {
    const { orgPath, status, output } = scaffoldOrg(
      ["google", "github"],
      {
        ...googleCredentials,
        GITHUB_CLIENT_ID: "test-github-client",
        GITHUB_CLIENT_SECRET: "test-github-secret",
      },
      "./my org",
    )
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

    const guide = "node_modules/processfocus/AGENTS.md"
    expect(readFileSync(join(orgPath, "AGENTS.md"), "utf8")).toContain(
      `\`${guide}\``,
    )
    const installedGuide = readFileSync(join(orgPath, guide), "utf8")
    const examples =
      installedGuide.match(/(?<=\]\()\.\/examples\/[^)]+\.ts(?=\))/g) ?? []
    expect(examples.length).toBeGreaterThan(0)
    const typecheck = spawnSync(
      process.execPath,
      [
        join(WORKSPACE_ROOT, "node_modules/typescript/lib/tsc.js"),
        "--noEmit",
        "--strict",
        "--module",
        "NodeNext",
        "--target",
        "ES2022",
        "--lib",
        "ES2022,DOM,DOM.Iterable,ESNext.Disposable",
        ...examples.map((example) => join(dirname(guide), example)),
      ],
      { cwd: orgPath, encoding: "utf8", timeout: 30_000 },
    )
    expect(typecheck.status, typecheck.stdout + typecheck.stderr).toBe(0)

    const verifyExample = spawnSync(
      process.execPath,
      ["node_modules/processfocus/examples/verify-delivery.ts"],
      { cwd: orgPath, encoding: "utf8", timeout: 30_000 },
    )
    expect(
      verifyExample.status,
      verifyExample.stdout + verifyExample.stderr,
    ).toBe(0)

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
      devDependencies: {
        "@processfocus/cli": cliPackage.dependencies["processfocus"],
      },
    })
    expect(packageJson).not.toHaveProperty(
      "dependencies.@processfocus/cloud-deploy",
    )
    const help = spawnSync(process.execPath, ["run", "pfcli", "--help"], {
      cwd: orgPath,
      env: { PATH: dirname(process.execPath) },
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(help.status, help.stdout + help.stderr).toBe(0)
    expect(help.stdout).toContain("pfcli <subcommand> [flags]")

    const build = spawnSync("bun", [PFCLI, "build", orgPath], {
      cwd: orgPath,
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(build.status, build.stdout + build.stderr).toBe(0)
    const dist = join(orgPath, "dist")
    const manifest = parseBrowserPluginArtifactManifest(
      JSON.parse(readFileSync(join(dist, "browser-plugins.json"), "utf8")),
    )
    for (const [stepPath, exportName] of Object.entries({
      "/operations/todo/Create todo": "createTodoForm",
      "/operations/todo/Complete todo": "completeTodoForm",
    })) {
      const form = manifest.forms?.find((form) => form.stepPath === stepPath)
      if (!form) throw new Error(`Missing browser artifact for ${stepPath}`)
      expect(form.exportName).toBe(exportName)
      const bundle = await import(join(dist, form.path))
      expect(Schema.isSchema(bundle[form.exportName])).toBe(true)
    }

    expect(build.stdout).toContain("[1/6] Preparing output directory...")
    expect(output).toContain("Google and Github sign-in configured")
    expect(output.trim()).toEndWith(`Next steps:
  cd './my org/'
  bun run dev

Use Google or Github to sign in to the Dashboard as ${adminEmail}.`)

    const orgFile = readFileSync(orgFilePath, "utf8")
    expect(orgFile).toContain(`email: "${adminEmail}"`)
    expect(orgFile).toContain("google: {")
    expect(orgFile).toContain("github: {")
    expect(orgFile).not.toContain("passkey:")

    const customCedar = readFileSync(customCedarPath, "utf8")
    expect(customCedar).toContain(
      `principal == PF::ProviderUser::"${adminEmail}"`,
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
      setup: `On the first interactive run, your browser will open the registration page. Click Create passkey to register a passkey for ${adminEmail}.`,
    },
    {
      providers: ["passkey", "google"],
      credentials: googleCredentials,
      storedProviders: ["google", "passkey"],
      signIn: "Passkey and Google",
      setup: `On the first interactive run, answer yes when asked to set up a passkey for ${adminEmail}. When the registration page opens, click Create passkey.
Use Google to sign in to the Dashboard as ${adminEmail}.`,
    },
  ])(
    "imports an invite-only org with $providers",
    ({ providers, credentials, storedProviders, signIn, setup }) => {
      const { orgPath, status, output } = scaffoldOrg(providers, credentials)
      expect(status, output).toBe(0)
      expect(output.trim()).toBe(
        `Initialising My First Org in ${orgPath}

[1/4] Creating project files...
[2/4] Installing dependencies with Bun...
[3/4] Building organisation...
[4/4] Importing organisation into ${join("db", "pf.db")}...
      System migrations applied. No custom migrations to apply.
      ${signIn} sign-in configured for local development.

✅ My First Org is ready.
   Start editing in src/org.ts.

Next steps:
  cd my-first-org/
  bun run dev

${setup}`,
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
        expect(passkey).toEqual({ rpName: "My First Org", inviteOnly: 1 })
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

  it.skipIf(process.platform !== "linux")(
    "opens one link after mixed-provider consent and preserves it on restart",
    async () => {
      const { orgPath, status, output } = scaffoldOrg(
        ["passkey", "google"],
        googleCredentials,
      )
      expect(status, output).toBe(0)

      const binDir = join(orgPath, "test-bin")
      const opened = join(orgPath, "opened")
      const origin = "http://localhost:3102"
      mkdirSync(binDir)
      // Record only the origin, never the registration capability.
      writeFileSync(
        join(binDir, "test-default-browser"),
        `#!/bin/sh
case "$1" in
  "$TEST_DASHBOARD_ORIGIN"/register/passkey\\#token=?*)
    echo "$TEST_DASHBOARD_ORIGIN" >> "$TEST_BROWSER_OPENED"
    ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o700 },
      )

      const startSetup = async (answer: string, project = orgPath) => {
        const child = Bun.spawn(
          [process.execPath, join(orgPath, DEV_PASSKEY_SETUP)],
          {
            cwd: orgPath,
            env: {
              ...process.env,
              NODE_ENV: "development",
              PF_ORG: project,
              SQLITE_DATABASE_PATH: join(orgPath, "db/pf.db"),
              FRONTEND_BASE_URL: origin,
              TEST_DASHBOARD_ORIGIN: origin,
              TEST_BROWSER_OPENED: opened,
              DE: "generic",
              DISPLAY: "",
              WAYLAND_DISPLAY: "",
              XDG_CURRENT_DESKTOP: "",
              BROWSER: "test-default-browser",
              PATH: `${binDir}:${process.env["PATH"]}`,
            },
            stdin: new Blob([answer]),
            stdout: "pipe",
            stderr: "pipe",
          },
        )
        const [exit, stdout, stderr] = await Promise.all([
          child.exited,
          child.stdout.text(),
          child.stderr.text(),
        ])
        expect(exit).toBe(0)
        expect((stdout + stderr).includes("/register/passkey#")).toBe(false)
        return stdout
      }

      const unmarkedProject = join(orgPath, "unmarked")
      mkdirSync(unmarkedProject)
      writeFileSync(join(unmarkedProject, "package.json"), "{}")
      expect(await startSetup("y\n", unmarkedProject)).toBe("")
      expect(existsSync(opened)).toBe(false)

      const declined = await startSetup("n\n")
      expect(declined).toContain(
        `Set up a passkey for ${adminEmail} now? [Y/n]`,
      )
      expect(existsSync(opened)).toBe(false)

      const accepted = await Promise.all([startSetup("\n"), startSetup("y\n")])
      expect(
        accepted.filter((line) => line.includes("Opening your browser")),
      ).toHaveLength(1)
      expect(readFileSync(opened, "utf8")).toBe(`${origin}\n`)

      const restarted = await startSetup("")
      expect(restarted).toContain("already outstanding")
      expect(restarted).toContain("--rotate")
      expect(restarted).not.toContain("Set up a passkey")
      expect(readFileSync(opened, "utf8")).toBe(`${origin}\n`)

      const db = new Database(join(orgPath, "db/pf.db"), { readonly: true })
      try {
        const invitations = db
          .query(`SELECT invitation_status AS status,
                         registration_link_generation AS generation,
                         registration_token_hash IS NOT NULL AS hasLink
                  FROM pf_invitation WHERE invitation_id = 'admin'`)
          .all()
        expect(invitations).toEqual([
          { status: "pending", generation: 1, hasLink: 1 },
        ])
      } finally {
        db.close()
      }
    },
    60_000,
  )

  it.skipIf(process.platform !== "linux").each([
    { launch: "default", args: [], defaultBrowser: "firefox" },
    { launch: "selected", args: ["firefox"], defaultBrowser: "true" },
  ])(
    "prints recovery instructions when the $launch browser launcher fails",
    ({ args, defaultBrowser }) => {
      const { orgPath, status, output } = scaffoldOrg(["passkey"], {})
      expect(status, output).toBe(0)
      const binDir = join(orgPath, "test-bin")
      mkdirSync(binDir)
      writeFileSync(join(binDir, "firefox"), "#!/bin/sh\nexit 42\n", {
        mode: 0o700,
      })

      const setup = spawnSync(
        process.execPath,
        [join(orgPath, DEV_PASSKEY_SETUP), ...args],
        {
          cwd: orgPath,
          env: {
            ...process.env,
            NODE_ENV: "development",
            PF_ORG: orgPath,
            SQLITE_DATABASE_PATH: join(orgPath, "db/pf.db"),
            FRONTEND_BASE_URL: "http://localhost:3102",
            DE: "generic",
            DISPLAY: "",
            WAYLAND_DISPLAY: "",
            XDG_CURRENT_DESKTOP: "",
            XDG_RUNTIME_DIR: orgPath,
            BROWSER: defaultBrowser,
            PATH: `${binDir}:${process.env["PATH"]}`,
          },
          encoding: "utf8",
          timeout: 30_000,
        },
      )
      expect(setup.status).toBe(0)
      expect(setup.stdout).toContain("Could not open your browser.")
      expect(setup.stdout).toContain("invitation registration-link")
      expect(setup.stdout).toContain("--rotate")
      expect(setup.stdout + setup.stderr).not.toContain("/register/passkey#")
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
    expect(output).not.toContain("My First Org is ready")
    expect(output).not.toContain("Next steps:")
  }, 60_000)
})
