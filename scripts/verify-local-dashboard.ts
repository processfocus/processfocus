import { createHash } from "node:crypto"
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Schema } from "effect"
import { cleanupTempPathSync } from "./test-temp.mjs"

// Run after pack-check. This fixture is intentionally outside the workspace.
const workspace = resolve(import.meta.dir, "..")
const keepFixture = process.env["PF_KEEP_DASHBOARD_FIXTURE"] === "1"
const root = mkdtempSync(join(tmpdir(), "pf-dashboard-consumer-"))
try {
  const artifacts = join(root, "tarballs")
  mkdirSync(artifacts)
  mkdirSync(join(root, "src"))
  const dependencies: Record<string, string> = {}
  for (const name of [
    "processfocus",
    "@processfocus/runtime",
    "@processfocus/hosting-contract",
    "@processfocus/cloud-deploy",
    "@processfocus/cli",
    "@processfocus/runtime-local",
    "@processfocus/plugin-posthog",
  ]) {
    const prefix = name.replace("@", "").replace("/", "-")
    const directory = join(workspace, "dist/packages", prefix)
    const tar = readdirSync(directory).find((file) => file.endsWith(".tgz"))
    if (!tar) throw new Error(`Run pack-check for ${name} first`)
    cpSync(join(directory, tar), join(artifacts, tar))
    dependencies[name] = `./tarballs/${tar}`
  }
  const args = [
    "--org",
    ".",
    "--auth-port",
    "14020",
    "--graphql-port",
    "14000",
    "--dashboard-port",
    "13000",
  ]
  const manifest = {
    name: "dashboard-consumer",
    private: true,
    type: "module",
    scripts: {
      build: `pf-runtime-local --build ${args.join(" ")}`,
      start: `pf-runtime-local ${args.join(" ")}`,
    },
    dependencies,
    overrides: dependencies,
  }
  writeFileSync(join(root, "package.json"), JSON.stringify(manifest, null, 2))
  writeFileSync(
    join(root, ".gitignore"),
    "node_modules/\ndist/\ndb/\nfiles/\n.*-port.json\n.processfocus/\n",
  )
  writeFileSync(
    join(root, "src/index.ts"),
    `
import { Organisation, Role, Invitation, Process, Form, AuthenticationConfig } from "processfocus"
import { PostHog } from "@processfocus/plugin-posthog"
import { submitForm, reviewForm } from "./forms"
export const Configuration = { version: 1, groups: [] }
export const org = new Organisation({ name: "Consumer Dashboard" })
const role = new Role(org, "Operator", { name: "Operator" })
new AuthenticationConfig(org, "auth", { inviteOnly: true, passkey: { rpName: "Consumer Dashboard", rpID: "localhost", origin: "http://localhost:13000" } })
new Invitation(org, "tester", { email: "consumer@example.com", roles: [role] })
const process = new Process(org, "Request", { name: "Consumer request", purpose: "Verify the installed Dashboard" })
const submit = new Form(process, "Submit", { name: "Submit request", role, form: submitForm, browser: { entrypoint: "src/forms.ts", exportName: "submitForm" },
  embed: { externalParticipantEmailField: "email", sites: ["http://localhost:9227"], thankYou: "Request received." },
})
const review = new Form(process, "Review", { name: "Review request", role, form: reviewForm, browser: { entrypoint: "src/forms.ts", exportName: "reviewForm" } })
process.start(submit).next(review).end()
new PostHog(org, "analytics", { enabled: true, apiKey: "phc_local_fixture", host: "http://localhost:14080" })
`,
  )
  const formsSource = join(root, "src/forms.ts")
  writeFileSync(
    formsSource,
    `import { Schema } from "effect"
export const submitForm = Schema.Struct({ email: Schema.String, description: Schema.String })
export const reviewForm = Schema.Struct({ approved: Schema.Boolean })
`,
  )
  const env = {
    ...process.env,
    NODE_ENV: "development",
    PF_BYPASS_AUTH: undefined,
    PF_RUNTIME_ROOT: root,
    PF_ORG: root,
    NODE_PATH: undefined,
  }
  const failureWithLog = async (
    message: string,
    log: string,
  ): Promise<Error> => {
    const path = join(root, log)
    if (keepFixture) return new Error(`${message}; see ${path}`)

    const file = Bun.file(path)
    const output = await file.slice(Math.max(0, file.size - 8192)).text()
    if (output) console.error(`${log} (last 8 KiB):\n${output.trimEnd()}`)
    return new Error(message)
  }
  const run = async (command: string[], log: string): Promise<void> => {
    const fd = openSync(join(root, log), "w")
    const child = Bun.spawn(command, {
      cwd: root,
      env,
      stdout: fd,
      stderr: fd,
    })
    const timer = setTimeout(() => child.kill("SIGTERM"), 240_000)
    const code = await child.exited
    clearTimeout(timer)
    closeSync(fd)
    if (code !== 0)
      throw await failureWithLog(`${command[0]} failed (${code})`, log)
  }
  console.log(`Consumer: ${root}`)
  // Install into the isolated consumer as usual, fetching only missing metadata.
  await run(
    [
      process.execPath,
      "install",
      "--prefer-offline",
      `--config=${resolve(workspace, "bunfig.toml")}`,
    ],
    "install.log",
  )
  await run(
    [
      process.execPath,
      "-e",
      'try { import.meta.resolve("nx"); process.exit(1) } catch {}',
    ],
    "no-nx.log",
  )
  const installed = join(root, "node_modules/@processfocus/runtime-local")
  if (!realpathSync(installed).startsWith(`${root}/`))
    throw new Error("Runtime escaped isolated installation")
  const fingerprint = (directory: string): string => {
    const hash = createHash("sha256")
    const walk = (path: string): void => {
      for (const entry of readdirSync(path, { withFileTypes: true }).sort(
        (a, b) => a.name.localeCompare(b.name),
      )) {
        if (entry.name === "node_modules") continue
        const file = join(path, entry.name)
        if (entry.isDirectory()) walk(file)
        else
          hash.update(file.slice(directory.length)).update(readFileSync(file))
      }
    }
    walk(directory)
    return hash.digest("hex")
  }
  const installedHash = fingerprint(installed)
  const cli = join(root, "node_modules/.bin/pf-runtime-local")
  const assertServicesStopped = (): void => {
    for (const port of [13000, 14000, 14020]) {
      const listener = Bun.listen({
        hostname: "127.0.0.1",
        port,
        socket: { data() {} },
      })
      listener.stop(true)
    }
  }
  const build = async (log: string): Promise<void> => {
    await run([process.execPath, cli, "--build", ...args], log)
    assertServicesStopped()
  }
  const app = join(root, ".processfocus/dashboard/apps/frontend")
  const keyFingerprints = (): string[] => {
    const actions = Schema.decodeUnknownSync(
      Schema.Struct({ encryptionKey: Schema.String }),
    )(
      JSON.parse(
        readFileSync(
          join(app, ".next/server/server-reference-manifest.json"),
          "utf8",
        ),
      ),
    )
    const preview = Schema.decodeUnknownSync(
      Schema.Struct({
        preview: Schema.Struct({
          previewModeId: Schema.String,
          previewModeEncryptionKey: Schema.String,
          previewModeSigningKey: Schema.String,
        }),
      }),
    )(
      JSON.parse(
        readFileSync(join(app, ".next/prerender-manifest.json"), "utf8"),
      ),
    )
    return [actions.encryptionKey, ...Object.values(preview.preview)].map(
      (key) => createHash("sha256").update(key).digest("hex"),
    )
  }
  const checkEmbeddedForm = async (
    log: string,
    field: string,
  ): Promise<void> => {
    const response = await fetch("http://127.0.0.1:13000/embed/Request", {
      signal: AbortSignal.timeout(5000),
    })
    // A failed server render can stream an error template with HTTP 200.
    // Check the controls in the SSR output before any client hydration.
    const missing = new Set([
      'input[name="email"]',
      `input[name="${field}"]`,
      'button[type="submit"]',
    ])
    const parser = new HTMLRewriter()
    for (const selector of missing)
      parser.on(selector, {
        element() {
          missing.delete(selector)
        },
      })
    await parser.transform(response).text()
    if (!response.ok || missing.size)
      throw await failureWithLog(
        `Embedded form (HTTP ${response.status}) missing: ${[...missing].join(", ")}`,
        log,
      )
  }
  const checkStart = async (field: string): Promise<void> => {
    const log = "start.log"
    const fd = openSync(join(root, log), "w")
    const child = Bun.spawn([process.execPath, cli, ...args], {
      cwd: root,
      env,
      stdout: fd,
      stderr: fd,
    })
    try {
      for (let attempt = 0; attempt < 300; attempt++) {
        if (child.exitCode !== null)
          throw await failureWithLog(`Start failed (${child.exitCode})`, log)
        let ready = false
        try {
          const response = await fetch("http://127.0.0.1:13000/login", {
            signal: AbortSignal.timeout(1000),
          })
          ready =
            response.ok &&
            (await response.text()).includes("Consumer Dashboard")
        } catch {
          /* Wait for bootstrap/readiness. */
        }
        if (ready) {
          await checkEmbeddedForm(log, field)
          return
        }
        await Bun.sleep(100)
      }
      throw await failureWithLog("Dashboard login did not become ready", log)
    } finally {
      child.kill("SIGTERM")
      await child.exited
      closeSync(fd)
      assertServicesStopped()
    }
  }
  await build("build-first.log")
  const first = keyFingerprints()
  await checkStart("description")
  if (JSON.stringify(keyFingerprints()) !== JSON.stringify(first))
    throw new Error("Restart changed build keys")
  const checkIncompatible = async (log: string): Promise<void> => {
    const fd = openSync(join(root, log), "w")
    try {
      const child = Bun.spawn([process.execPath, cli, ...args], {
        cwd: root,
        env,
        stdout: fd,
        stderr: fd,
      })
      if (
        (await child.exited) === 0 ||
        !readFileSync(join(root, log), "utf8").includes(
          "missing or incompatible",
        )
      )
        throw await failureWithLog(
          "Changed inputs did not require rebuild",
          log,
        )
    } finally {
      closeSync(fd)
      assertServicesStopped()
    }
  }
  const orgSource = join(root, "src/index.ts")
  const originalOrg = readFileSync(orgSource, "utf8")
  writeFileSync(
    orgSource,
    originalOrg.replace("phc_local_fixture", "phc_updated_fixture"),
  )
  await checkIncompatible("organisation-update.log")
  writeFileSync(orgSource, originalOrg)
  // Restoring compatible inputs must let us restart the original build.
  await checkStart("description")
  if (JSON.stringify(keyFingerprints()) !== JSON.stringify(first))
    throw new Error("Second restart changed build keys")
  // Exercise a dependency update using a packed, installed dependency range.
  await run(
    [process.execPath, "add", "--prefer-offline", "@types/validator@13.15.11"],
    "dependency-update.log",
  )
  await checkIncompatible("incompatible.log")
  // A warm rebuild must render the new schema, not the cached form bundle.
  writeFileSync(
    formsSource,
    readFileSync(formsSource, "utf8").replace("description:", "details:"),
  )
  await build("build-second.log")
  const second = keyFingerprints()
  if (first.some((key, index) => key === second[index]))
    throw new Error("Fresh builds reused generated keys")
  await checkStart("details")
  if (fingerprint(installed) !== installedHash)
    throw new Error("Build mutated installed runtime contents")
  if (!existsSync(join(root, ".processfocus/.gitignore")))
    throw new Error("Generated build is not ignored")
  const composition = Schema.decodeUnknownSync(
    Schema.Struct({
      active: Schema.Array(Schema.Struct({ type: Schema.String })),
    }),
  )(
    JSON.parse(
      readFileSync(
        join(app, "lib/generated/organisation-plugin-composition.json"),
        "utf8",
      ),
    ),
  )
  if (!composition.active.some((plugin) => plugin.type === "analytics.posthog"))
    throw new Error("Missing organisation browser plugin")
  writeFileSync(
    join(root, "verification.json"),
    JSON.stringify(
      {
        root,
        noNx: true,
        independentKeys: true,
        restartReusesKeys: true,
        dependencyUpdateRebuild: true,
        organisationUpdateRequiresRebuild: true,
        installedPackageUnmodified: true,
        plugin: "analytics.posthog",
        first,
        second,
      },
      null,
      2,
    ),
  )
  console.log("Verified install/build/start/restart/rebuild.")
  if (keepFixture) console.log(`Run: cd ${root} && bun run start`)
} catch (error) {
  if (!keepFixture)
    console.error("Set PF_KEEP_DASHBOARD_FIXTURE=1 on rerun to retain logs.")
  throw error
} finally {
  if (keepFixture) console.log(`Browser fixture retained: ${root}`)
  else cleanupTempPathSync(root)
}
