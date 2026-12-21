import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Deferred, Effect, Exit } from "effect"
import {
  ORGANISATION_DEPLOY_MANIFEST_FILE,
  ORGANISATION_DEPLOY_MANIFEST_VERSION,
} from "@pf/process"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"
import { createDeployProgressEventSource } from "../src/utils/deploy-progress-subscription"
import type {
  DeployProgressEventSource,
  DeployProgressEventSourceConfig,
} from "../src/utils/deploy-progress-subscription.types"
import { runPfcliInProcess, useSerializedTestState } from "./test-helpers"
import { afterEach, describe, expect, it, spyOn } from "bun:test"

const WORKSPACE_ROOT = resolve(__dirname, "..", "..", "..")
const PFCLI = join(WORKSPACE_ROOT, "cli/pfcli/src/main.ts")

useSerializedTestState()

interface ExecutionSnapshot {
  readonly id: string
  readonly status: string
  readonly failureReason: string | null
  readonly abandonedReason: string | null
  readonly finishedAt: string | null
  readonly steps: unknown[]
}

interface ExecutionEventSource extends AsyncIterable<ExecutionSnapshot> {
  readonly close: () => void | Promise<void>
}

interface ExecutionEventSourceConfig {
  readonly kind: string
  readonly realtimeUrl: string
  readonly appSyncEventsHttpHost: string
  readonly accessToken: string
  readonly userId: string
}

type RunDeploy = (
  orgPath: string,
  projectId: string,
  environmentId: string,
  options?: {
    waitForCompletion?: boolean
    executionId?: string
    waitTimeoutMs?: number
  },
  dependencies?: {
    createExecutionEventSource?: (
      config: ExecutionEventSourceConfig,
    ) => Effect.Effect<ExecutionEventSource>
    createDeployProgressEventSource?: (
      config: DeployProgressEventSourceConfig,
    ) => Effect.Effect<DeployProgressEventSource, unknown>
    buildOrg?: (orgPath: string) => Effect.Effect<unknown>
    prepareArtifact?:
      | ((orgPath: string, artifactPath: string) => Effect.Effect<void>)
      | undefined
  },
) => Effect.Effect<unknown>

const loadRunDeploy = async (root = WORKSPACE_ROOT): Promise<RunDeploy> => {
  const modulePath = join(root, "cli/pfcli/src/commands/deploy.ts")
  const module = (await import(modulePath)) as {
    runDeploy: RunDeploy
  }
  return module.runDeploy
}

const executionSnapshot = (
  status = "Completed",
  failureReason: string | null = null,
): ExecutionSnapshot => ({
  id: "exec-1",
  status,
  failureReason,
  abandonedReason: null,
  finishedAt: null,
  steps: [],
})
const executionSource = (
  snapshot = executionSnapshot(),
): ExecutionEventSource => ({
  close: async () => undefined,
  async *[Symbol.asyncIterator]() {
    yield snapshot
  },
})
const silentSource = <T>(): AsyncIterable<T> & {
  close: () => Promise<void>
} => ({
  close: async () => undefined,
  [Symbol.asyncIterator]: () => ({
    next: () => new Promise<IteratorResult<T>>(() => {}),
  }),
})

const runDeployEffect = async (
  orgPath: string,
  projectId: string,
  environmentId: string,
  options?: {
    waitForCompletion?: boolean
    executionId?: string
    waitTimeoutMs?: number
  },
  dependencies?: Parameters<RunDeploy>[4],
) =>
  (await loadRunDeploy())(orgPath, projectId, environmentId, options, {
    createExecutionEventSource: () => Effect.succeed(executionSource()),
    buildOrg: () => Effect.void,
    prepareArtifact: (_orgPath, artifactPath) =>
      Effect.sync(() => writeFileSync(artifactPath, "prepared archive")),
    ...dependencies,
  })

const createTempOrg = (
  options: {
    includeCustomMigrations?: boolean
    platformRef?: string | null
    platformSource?: "public" | "private" | undefined
    processfocusVersion?: string
    legacyPlatformRef?: string
  } = {},
) => {
  const orgPath = mkdtempSync(join(tmpdir(), "pfcli-deploy-org-"))
  const distPath = join(orgPath, "dist")
  const orgBundle = "console.log('bundle')"
  mkdirSync(distPath, { recursive: true })
  mkdirSync(join(orgPath, "src"))
  writeFileSync(
    join(orgPath, "src/index.ts"),
    `export const org = ${JSON.stringify({ platformRef: options.legacyPlatformRef })}`,
  )
  if (options.processfocusVersion) {
    const version = options.processfocusVersion
    mkdirSync(join(orgPath, "node_modules/processfocus"), { recursive: true })
    writeFileSync(
      join(orgPath, "node_modules/processfocus/package.json"),
      JSON.stringify({ name: "processfocus", version }),
    )
    writeFileSync(
      join(orgPath, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "node_modules/processfocus": {
            version,
            resolved: `https://registry.npmjs.org/processfocus/-/processfocus-${version}.tgz`,
            integrity: `sha512-${createHash("sha512").update(version).digest("base64")}`,
          },
        },
      }),
    )
  } else if (options.platformRef !== null || options.platformSource) {
    writeFileSync(
      join(orgPath, "src/cloud-deploy.ts"),
      `export const cloudDeploy = ${JSON.stringify({
        platformRef:
          options.platformRef === null
            ? undefined
            : (options.platformRef ?? "a".repeat(40)),
        platformSource: options.platformSource,
      })}`,
    )
  }
  writeFileSync(join(distPath, "org.js"), orgBundle)
  writeFileSync(
    join(distPath, ORGANISATION_DEPLOY_MANIFEST_FILE),
    `${JSON.stringify(
      {
        version: ORGANISATION_DEPLOY_MANIFEST_VERSION,
        orgBundleSha256: createHash("sha256").update(orgBundle).digest("hex"),
        awsFunctionNames: [],
        hasLongDurationSteps: false,
        dockerSteps: [],
        documentStores: [],
      },
      null,
      2,
    )}\n`,
  )

  if (options.includeCustomMigrations) {
    mkdirSync(join(orgPath, "drizzle"), { recursive: true })
    writeFileSync(join(orgPath, "drizzle.config.ts"), "export default {}\n")
    writeFileSync(join(orgPath, "drizzle", "0001_test.sql"), "-- test\n")
  }

  return orgPath
}

const createCredentialsFile = (
  baseDir: string,
  baseUrl: string,
  expiresAt: string,
  accessToken = "test-token",
) => {
  const credentialsPath = join(baseDir, "credentials.json")
  writeFileSync(
    credentialsPath,
    JSON.stringify(
      {
        version: 1,
        baseUrl,
        accessToken,
        expiresAt,
        loginAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  )
  return credentialsPath
}

const createJwt = (payload: Record<string, unknown>): string => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "")

  return `${encode({ alg: "none", typ: "JWT" })}.${encode(payload)}.signature`
}

const createFakeZip = (
  baseDir: string,
  options: { requireCustomMigrations?: boolean } = {},
) => {
  const binDir = join(baseDir, "bin")
  mkdirSync(binDir, { recursive: true })
  const zipPath = join(binDir, "zip")
  writeFileSync(
    zipPath,
    `#!/usr/bin/env bash
set -euo pipefail
out="$3"
[ -d dist ]
[ -f "dist/${ORGANISATION_DEPLOY_MANIFEST_FILE}" ]
[ -f .pf-deploy.json ]
${options.requireCustomMigrations ? "[ -f drizzle.config.ts ]\n[ -d drizzle ]\n[ -f drizzle/0001_test.sql ]" : ""}
echo "fake-zip" > "$out"
`,
    { mode: 0o755 },
  )
  return binDir
}

const runCliDeploy = (
  orgPath: string,
  credentialsPath: string,
  extraEnv: Record<string, string> = {},
  includeDeployOptions = true,
) =>
  spawnSync(
    "bun",
    includeDeployOptions
      ? [
          PFCLI,
          "deploy",
          orgPath,
          "--project",
          "project-123",
          "--env",
          "env-456",
          "--no-wait",
        ]
      : [PFCLI, "deploy", orgPath],
    {
      cwd: WORKSPACE_ROOT,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        PFCLI_CREDENTIALS_PATH: credentialsPath,
        ...extraEnv,
      },
    },
  )

interface DeployFetchMockOptions {
  uploadUrl?: string
  subscriptionTransportKind?: "GRAPHQL_WS" | "APPSYNC_EVENTS"
  appSyncEventsHttpHost?: string | null
  onStartOperationsDeploy?: () => void
  activeDeploy?: { executionId: string; status: string }
  admissionConflict?: boolean
  failDnsRecordsRequest?: boolean
  dnsRecords?: {
    customDomain?: string | null
    frontendUrl?: string
    frontendUrlNote?: string | null
  }
}

const createDeployFetchMock = (options: DeployFetchMockOptions = {}) =>
  (async (_input: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      return new Response("", { status: 200 })
    }

    const body = JSON.parse(String(init?.body)) as { query: string }

    if (body.query.includes("activeDeploy"))
      return Response.json({
        data: { activeDeploy: options.activeDeploy ?? null },
      })

    if (body.query.includes("requestUploadUrl")) {
      return new Response(
        JSON.stringify({
          data: {
            requestUploadUrl: {
              fileId: "file-1",
              uploadUrl: options.uploadUrl ?? "http://upload.test/put",
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (body.query.includes("subscriptionTransport")) {
      return new Response(
        JSON.stringify({
          data: {
            subscriptionTransport: {
              kind: options.subscriptionTransportKind ?? "GRAPHQL_WS",
              appSyncEventsHttpHost: options.appSyncEventsHttpHost ?? null,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (body.query.includes("startOperationsDeploy")) {
      options.onStartOperationsDeploy?.()
      if (options.admissionConflict)
        return Response.json({
          errors: [
            {
              message:
                "Deployment already active for project 1000-2000-3000, environment dev: pex-winner. Check status before retrying.",
              extensions: {
                code: "ProcessActivationConflict",
                executionId: "pex-winner",
              },
            },
          ],
        })
      return new Response(
        JSON.stringify({
          data: {
            startOperationsDeploy: {
              executionId: "exec-1",
              processPath: "operations/deploy",
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    if (body.query.includes("DeployExecutionSnapshot")) {
      return Response.json({
        data: {
          execution: executionSnapshot("Running"),
        },
      })
    }

    if (body.query.includes("getDnsRecords")) {
      if (options.failDnsRecordsRequest) {
        return new Response("boom", { status: 500 })
      }

      return new Response(
        JSON.stringify({
          data: {
            getDnsRecords: {
              customDomain: options.dnsRecords?.customDomain ?? null,
              frontendUrl:
                options.dnsRecords?.frontendUrl ??
                "https://env-456.project-123.app.processfocus.com",
              frontendUrlNote: options.dnsRecords?.frontendUrlNote ?? null,
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }

    return new Response("not-found", { status: 404 })
  }) as unknown as typeof fetch

const captureConsoleLogs = async (
  run: () => Promise<void>,
): Promise<string[]> => {
  const logs: string[] = []
  const originalConsoleLog = console.log
  console.log = (...args: unknown[]) => {
    logs.push(args.map(String).join(" "))
  }

  try {
    await run()
    return logs
  } finally {
    console.log = originalConsoleLog
  }
}

describe("pfcli deploy", () => {
  const tempPaths: string[] = []
  const originalFetch = globalThis.fetch
  const originalPath = process.env["PATH"]
  const originalCredPath = process.env["PFCLI_CREDENTIALS_PATH"]
  const originalReceiptPath = process.env["PFCLI_START_RECEIPT_PATH"]
  const originalRuntimeRoot = process.env["PF_RUNTIME_ROOT"]

  const hookEnvironment = new Map<string, string>()
  afterEach(() => {
    for (const [name, value] of hookEnvironment) process.env[name] = value
    hookEnvironment.clear()
    if (originalReceiptPath === undefined)
      delete process.env["PFCLI_START_RECEIPT_PATH"]
    else process.env["PFCLI_START_RECEIPT_PATH"] = originalReceiptPath
    for (const p of tempPaths) {
      cleanupTempPathSync(p)
    }
    tempPaths.length = 0
    globalThis.fetch = originalFetch
    process.env["PATH"] = originalPath
    if (originalCredPath === undefined) {
      delete process.env["PFCLI_CREDENTIALS_PATH"]
    } else {
      process.env["PFCLI_CREDENTIALS_PATH"] = originalCredPath
    }
    if (originalRuntimeRoot === undefined) {
      delete process.env["PF_RUNTIME_ROOT"]
    } else {
      process.env["PF_RUNTIME_ROOT"] = originalRuntimeRoot
    }
  })

  const isCliError = (
    value: unknown,
  ): value is { _tag: string; message: string } =>
    typeof value === "object" &&
    value !== null &&
    "_tag" in value &&
    "message" in value

  it.each([false, true])(
    "reports the active execution before building or uploading (admission race: %s)",
    async (admissionConflict) => {
      const orgPath = createTempOrg()
      tempPaths.push(orgPath)
      process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
        orgPath,
        "http://mocked.test",
        new Date(Date.now() + 60_000).toISOString(),
      )
      let builds = 0
      let uploads = 0
      let starts = 0
      const fetchMock = createDeployFetchMock({
        ...(admissionConflict
          ? { admissionConflict }
          : { activeDeploy: { executionId: "pex-winner", status: "RUNNING" } }),
        onStartOperationsDeploy: () => {
          starts++
        },
      })
      globalThis.fetch = (async (input, init) => {
        if (init?.method === "PUT") uploads++
        return fetchMock(input, init)
      }) as typeof fetch
      const error = await Effect.runPromise(
        (
          await runDeployEffect(
            orgPath,
            "1000-2000-3000",
            "dev",
            { waitForCompletion: false },
            {
              buildOrg: () =>
                Effect.sync(() => {
                  builds++
                }),
            },
          )
        ).pipe(Effect.flip),
      )
      expect(error).toMatchObject({
        message:
          "Deployment already active for project 1000-2000-3000, environment dev: pex-winner. Check status before retrying.",
      })
      expect([builds, uploads, starts]).toEqual(
        admissionConflict ? [1, 1, 1] : [0, 0, 0],
      )
    },
  )

  it.each([
    [{ platformRef: null }, "Expected exactly one platform selection"],
    [
      { platformRef: null, platformSource: "public" },
      "src/cloud-deploy.ts is present but sets no platformRef",
    ],
    [{ legacyPlatformRef: "trunk" }, "Remove the deprecated Organisation"],
  ] as const)(
    "rejects invalid platform selection %o before upload",
    async (config, message) => {
      const orgPath = createTempOrg(config)
      tempPaths.push(orgPath)
      process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
        orgPath,
        "http://mocked.test",
        new Date(Date.now() + 60_000).toISOString(),
      )
      const fetchMock = createDeployFetchMock({})
      let uploadRequested = false
      globalThis.fetch = (async (input, init) => {
        if (String(init?.body).includes("requestUploadUrl"))
          uploadRequested = true
        return fetchMock(input, init)
      }) as typeof fetch
      const error = await Effect.runPromise(
        (
          await runDeployEffect(orgPath, "1000-2000-3000", "dev", {
            waitForCompletion: false,
          })
        ).pipe(Effect.flip),
      )
      expect(error).toMatchObject({
        message: expect.stringContaining(message),
      })
      expect(uploadRequested).toBe(false)
    },
  )

  it("checks deployment status without an org directory and distinguishes errors from idle", async () => {
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      orgPath,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const command = [
      "deploy",
      "status",
      "--project",
      "project-123",
      "--env",
      "dev",
    ]
    globalThis.fetch = createDeployFetchMock()
    const idle = await runPfcliInProcess(command)
    expect(idle.status).toBe(0)
    expect(idle.output).toContain(
      "No deployment is active for project project-123, environment dev.",
    )

    globalThis.fetch = createDeployFetchMock({
      activeDeploy: { executionId: "pex-running", status: "RUNNING" },
    })
    const active = await runPfcliInProcess(command)
    expect(active.status).toBe(0)
    expect(active.output).toContain("pex-running (RUNNING)")

    globalThis.fetch = Object.assign(
      async () => new Response("unavailable", { status: 503 }),
      { preconnect: originalFetch.preconnect },
    )
    const failure = await runPfcliInProcess(command)
    expect(failure.status).toBe(1)
    expect(failure.output).not.toContain("No deployment is active")
  })

  it.each([true, false])(
    "reconciles a terminal receipt while another deployment is active (receipt exists: %s)",
    async (receiptExists) => {
      const orgPath = createTempOrg()
      tempPaths.push(orgPath)
      process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
        orgPath,
        "http://mocked.test",
        new Date(Date.now() + 60_000).toISOString(),
      )
      const fetchMock = createDeployFetchMock({
        activeDeploy: { executionId: "pex-newer", status: "RUNNING" },
      })
      globalThis.fetch = (async (input, init) => {
        if (init?.method === "PUT")
          throw new Error("Receipt reconciliation must not upload")
        if (String(init?.body).includes("deployReceipt"))
          return Response.json({
            data: {
              deployReceipt: receiptExists ? "SUCCEEDED" : null,
            },
          })
        if (String(init?.body).includes("startOperationsDeploy"))
          throw new Error("Receipt reconciliation must not start a deployment")
        return fetchMock(input, init)
      }) as typeof fetch

      const result = await Effect.runPromise(
        (
          await runDeployEffect(
            orgPath,
            "1000-2000-3000",
            "dev",
            { waitForCompletion: false, executionId: "pex-earlier" },
            {
              buildOrg: () =>
                Effect.die("Receipt reconciliation must not build"),
            },
          )
        ).pipe(Effect.result),
      )
      if (receiptExists) {
        expect(result._tag).toBe("Success")
      } else {
        expect(result).toMatchObject({
          failure: { message: expect.stringContaining("pex-newer") },
        })
      }
    },
  )

  it("blocks retry after interrupting the local wait for an accepted deploy", async () => {
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      orgPath,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const waiting = await Effect.runPromise(Deferred.make<void>())
    let starts = 0
    const fetchMock = () =>
      createDeployFetchMock({
        ...(starts === 0
          ? {}
          : { activeDeploy: { executionId: "exec-1", status: "RUNNING" } }),
        onStartOperationsDeploy: () => {
          starts++
        },
      })
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) =>
        fetchMock()(input, init),
      { preconnect: originalFetch.preconnect },
    )
    const controller = new AbortController()
    const source = silentSource<ExecutionSnapshot>()
    const first = Effect.runPromiseExit(
      await runDeployEffect(
        orgPath,
        "project-123",
        "dev",
        {},
        {
          createExecutionEventSource: () =>
            Effect.succeed({
              ...source,
              [Symbol.asyncIterator]() {
                const iterator = source[Symbol.asyncIterator]()
                return {
                  next: () =>
                    Effect.runPromise(
                      Deferred.succeed(waiting, undefined),
                    ).then(() => iterator.next()),
                }
              },
            }),
        },
      ),
      { signal: controller.signal },
    )
    try {
      await Effect.runPromise(
        Deferred.await(waiting).pipe(Effect.timeout("2 seconds")),
      )
      controller.abort()
      expect(Exit.isFailure(await first)).toBe(true)
      const retry = await Effect.runPromise(
        (
          await runDeployEffect(orgPath, "project-123", "dev", {
            waitForCompletion: false,
          })
        ).pipe(Effect.flip),
      )
      expect(retry).toMatchObject({
        message: expect.stringContaining("exec-1"),
      })
      expect(starts).toBe(1)
    } finally {
      controller.abort()
      await first
    }
  })

  it("fails when credentials are missing", () => {
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const missingCredentials = join(orgPath, "missing-credentials.json")
    const result = runCliDeploy(orgPath, missingCredentials)

    expect(result.status).not.toBe(0)
    const output = result.stdout + result.stderr
    expect(output).toContain('Run "pfcli auth login"')
  })

  it.each(["source", "distribution"])(
    "builds embed origins for consecutive %s deploys",
    async (mode) => {
      // Resolve workspace packages while keeping retained CI fixtures out of Git.
      const fixtureRoot = join(__dirname, "tmp")
      mkdirSync(fixtureRoot, { recursive: true })
      const orgPath = mkdtempSync(join(fixtureRoot, "deploy-build-"))
      tempPaths.push(orgPath)
      mkdirSync(join(orgPath, "src"))
      writeFileSync(
        join(orgPath, "src/form.ts"),
        `import { Schema } from "effect"
export const form = Schema.Struct({ email: Schema.String })
`,
      )
      writeFileSync(
        join(orgPath, "src/cloud-deploy.ts"),
        `import { CloudDeploy } from "@processfocus/cloud-deploy"
export const cloudDeploy = new CloudDeploy({ platformRef: process.env["PF_ENV"] })
`,
      )
      writeFileSync(
        join(orgPath, "src/index.ts"),
        `import { Form, Organisation, Process, Role } from "@pf/process"
import { form } from "./form"
export const org = new Organisation({ name: "Deploy environment" })
const role = new Role(org, "Staff", { name: "Staff" })
const process = new Process(org, "Enquiry", { name: "Enquiry", purpose: "Enquiry" })
const entry = new Form(process, "Submit", {
  name: "Submit", role, form,
  browser: { entrypoint: "src/form.ts", exportName: "form" },
  embed: {
    externalParticipantEmailField: "email",
    thankYou: "Thank you",
    sites: [globalThis.process.env["PF_ENV"] === "dev" ? "https://staging.example.com" : "https://www.example.com"],
  },
})
process.start(entry).end()
`,
      )
      // Resolve the configured branches against a real, local Git remote.
      // Both fixture Git and the CLI child must discover the fixture's own index and repository.
      const localVars = execFileSync("git", ["rev-parse", "--local-env-vars"], {
        encoding: "utf8",
      })
      for (const name of localVars.trim().split("\n")) {
        const value = process.env[name]
        if (value === undefined) continue
        hookEnvironment.set(name, value)
        delete process.env[name]
      }
      const git = (...args: string[]) => {
        const result = spawnSync("git", args, {
          cwd: orgPath,
          encoding: "utf8",
        })
        expect(result.status, result.stderr).toBe(0)
        return result.stdout.trim()
      }
      git("init", "-q", "-b", "fixture")
      git("config", "core.hooksPath", "/dev/null")
      git("config", "commit.gpgsign", "false")
      git(
        "config",
        `url.${orgPath}.insteadOf`,
        "https://github.com/processfocus/monorepo.git",
      )
      // The customer repository has no platform origin. Only SSH can reach
      // the private platform in the distribution case.
      if (mode === "distribution") {
        git(
          "config",
          `url.${orgPath}.insteadOf`,
          "git@github.com:processfocus/monorepo.git",
        )
        git(
          "config",
          `url.${orgPath}/missing.insteadOf`,
          "https://github.com/processfocus/monorepo.git",
        )
      }
      const commit = (directory: string, message: string) =>
        git(
          "-C",
          directory,
          "-c",
          "commit.gpgsign=false",
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "commit",
          "--allow-empty",
          "-qm",
          message,
        )
      let source = WORKSPACE_ROOT
      if (mode === "source") {
        // Run the CLI and bundle Cedar from the same Git checkout.
        for (const path of [
          "cli/pfcli/src",
          "cli/pfcli/package.json",
          "packages/auth-policy/cedar",
        ]) {
          cpSync(join(WORKSPACE_ROOT, path), join(orgPath, path), {
            recursive: true,
          })
          git("add", path)
        }
      }
      const revisions = new Map<string, string>()
      for (const branch of ["dev", "prd"]) {
        commit(orgPath, branch)
        git("branch", "-f", branch, "HEAD")
        revisions.set(branch, git("rev-parse", "HEAD"))
      }
      const checkout = revisions.get("dev")
      if (mode === "source") {
        // The source checkout tracks the platform via upstream, with a fork as origin.
        source = mkdtempSync(join(fixtureRoot, "platform-"))
        tempPaths.push(source)
        git(
          "clone",
          "-q",
          "--single-branch",
          "-o",
          "upstream",
          "-b",
          "dev",
          orgPath,
          source,
        )
        git(
          "-C",
          source,
          "remote",
          "add",
          "origin",
          "git@github.com:contributor/monorepo.git",
        )
        const platform = "https://builder@github.com/ProcessFocus/monorepo.git"
        git("-C", source, "remote", "set-url", "upstream", platform)
        git("branch", "-f", "dev", "prd")
        git("-C", source, "config", `url.${orgPath}.insteadOf`, platform)
        const build = () => {
          const standalone = spawnSync(
            process.execPath,
            [join(source, "cli/pfcli/src/main.ts"), "build", orgPath],
            {
              encoding: "utf8",
              env: {
                ...process.env,
                // A hook in the organisation checkout can export its own Git directory.
                GIT_DIR: join(orgPath, ".git"),
                GIT_ALLOW_PROTOCOL: "file",
                PF_ENV: "dev",
                PF_DEPLOY_PLATFORM_SHA: "f".repeat(40),
              },
            },
          )
          expect(standalone.status, standalone.stderr).toBe(0)
          const manifest = JSON.parse(
            readFileSync(join(orgPath, "dist/deploy-manifest.json"), "utf8"),
          )
          return manifest.extensions["processfocus/platform"].platformRef
        }
        commit(source, "unpushed")
        expect(build()).toBe(revisions.get("prd"))
        git("-C", source, "checkout", "-q", "--detach", "upstream/dev")
        // Without a tracking ref, the probe must honor the checkout's URL rewrite.
        git("-C", source, "branch", "-rd", "upstream/dev")
        expect(build()).toBe(checkout)
        git("-C", source, "fetch", "upstream")
        git(
          "-C",
          source,
          "remote",
          "set-url",
          "upstream",
          "ssh://github.com/processfocus/monorepo.git",
        )
      }
      const platforms: string[] = []
      const fetchMock = createDeployFetchMock()
      const capturePlatform = (body: string) => {
        // Advance dev after packaging but before CodeBuild receives the mutation.
        if (
          mode === "distribution" &&
          body.includes("requestUploadUrl") &&
          platforms.length === 0
        ) {
          git("branch", "-f", "dev", "prd")
        }
        if (body.includes("startOperationsDeploy")) {
          platforms.push(JSON.parse(body).variables.platformRef)
        }
      }
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        async fetch(request) {
          const body = await request.text()
          capturePlatform(body)
          return createDeployFetchMock({
            uploadUrl: `${new URL(request.url).origin}/put`,
          })(request.url, {
            method: request.method,
            body,
          })
        },
      })
      writeFileSync(
        join(orgPath, ".graphql-port.json"),
        JSON.stringify({ port: server.port }),
      )
      process.env["PF_RUNTIME_ROOT"] = orgPath
      process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
        orgPath,
        server.url.origin,
        new Date(Date.now() + 60_000).toISOString(),
      )
      globalThis.fetch = Object.assign(
        (input: string | URL | Request, init?: RequestInit) => {
          capturePlatform(String(init?.body))
          return fetchMock(input, init)
        },
        { preconnect: fetchMock.preconnect },
      )
      const originalEnvironment = process.env["PF_ENV"]
      const runDeploy = await loadRunDeploy(source)
      try {
        process.env["PF_ENV"] = "wrong-environment"
        for (const [environment, origin] of [
          ["dev", "https://staging.example.com"],
          ["prd", "https://www.example.com"],
        ]) {
          if (mode === "source") {
            await Effect.runPromise(
              runDeploy(orgPath, "project-123", environment!, {
                waitForCompletion: false,
              }).pipe(Effect.provide(NodeServices.layer)),
            )
          } else {
            const child = Bun.spawn(
              [
                process.execPath,
                join(WORKSPACE_ROOT, "cli/pfcli/dist/main.mjs"),
                "deploy",
                orgPath,
                "--project",
                "project-123",
                "--env",
                environment!,
                "--no-wait",
              ],
              { env: { ...process.env }, stdout: "pipe", stderr: "pipe" },
            )
            const [exitCode, stdout, stderr] = await Promise.all([
              child.exited,
              new Response(child.stdout).text(),
              new Response(child.stderr).text(),
            ])
            expect({
              exitCode,
              diagnostics: exitCode === 0 ? "" : stdout + stderr,
            }).toEqual({ exitCode: 0, diagnostics: "" })
          }
          expect(
            JSON.parse(
              readFileSync(
                join(orgPath, "dist/frontend-manifest.json"),
                "utf8",
              ),
            ),
          ).toMatchObject({ embed: { entries: [{ sites: [origin] }] } })
          const revision =
            mode === "source" ? checkout : revisions.get(environment!)
          expect(platforms.at(-1)).toBe(revision)
          expect(
            JSON.parse(
              readFileSync(join(orgPath, "dist/deploy-manifest.json"), "utf8"),
            ).extensions["processfocus/platform"],
          ).toEqual({ platformRef: revision })
          expect(process.env["PF_ENV"]).toBe("wrong-environment")
        }
      } finally {
        server.stop(true)
        if (originalEnvironment === undefined) delete process.env["PF_ENV"]
        else process.env["PF_ENV"] = originalEnvironment
      }
    },
    120_000,
  )

  it("shows a clear error when required deploy options are missing", async () => {
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const result = await runPfcliInProcess(["deploy", orgPath])

    expect(result.status).not.toBe(0)
    const output = result.output
    expect(output).toContain("Missing required deploy option(s)")
    expect(output).toContain("--project")
    expect(output).toContain("--env")
  })

  it("shows a clean error when deploy org-path argument is missing", async () => {
    const result = await runPfcliInProcess(["deploy"])

    expect(result.status).not.toBe(0)
    const output = result.output
    expect(output).toContain("Missing required argument: org-path")
    expect(output).not.toContain('"_tag":"MissingValue"')
    expect(output).not.toContain("ERROR (#")
  })

  it("fails when credentials are expired", () => {
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      orgPath,
      "http://example.test",
      new Date(Date.now() - 60_000).toISOString(),
    )
    const result = runCliDeploy(orgPath, credentialsPath)

    expect(result.status).not.toBe(0)
    const output = result.stdout + result.stderr
    expect(output).toContain('Run "pfcli auth login"')
  })

  it("shows clear message when token audience is not graphql-api", () => {
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      orgPath,
      "http://example.test",
      new Date(Date.now() + 60_000).toISOString(),
      createJwt({ aud: "frontend" }),
    )

    const result = runCliDeploy(orgPath, credentialsPath)

    expect(result.status).not.toBe(0)
    const output = result.stdout + result.stderr
    expect(output).toContain("CLI token audience is frontend")
    expect(output).toContain("expected graphql-api")
  })

  it("uses GraphQL port file when credentials base URL is localhost", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://localhost:3000",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    const graphqlPort = 5100
    writeFileSync(
      join(testDir, ".graphql-port.json"),
      JSON.stringify({ port: graphqlPort }),
    )

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`
    process.env["PF_RUNTIME_ROOT"] = testDir

    let usedFrontendEndpoint = false
    let usedGraphqlEndpoint = false

    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (init?.method === "PUT") {
        return new Response("", { status: 200 })
      }

      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url

      if (url === "http://localhost:3000/graphql") {
        usedFrontendEndpoint = true
        return new Response("<!DOCTYPE html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })
      }

      if (url === `http://localhost:${String(graphqlPort)}/graphql`) {
        usedGraphqlEndpoint = true

        const body = JSON.parse(String(init?.body)) as { query: string }

        if (body.query.includes("activeDeploy"))
          return Response.json({ data: { activeDeploy: null } })

        if (body.query.includes("requestUploadUrl")) {
          return new Response(
            JSON.stringify({
              data: {
                requestUploadUrl: {
                  fileId: "file-1",
                  uploadUrl: "http://upload.test/put",
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }

        if (body.query.includes("startOperationsDeploy")) {
          return new Response(
            JSON.stringify({
              data: {
                startOperationsDeploy: {
                  executionId: "exec-1",
                  processPath: "operations/deploy",
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }
      }

      return new Response("not-found", { status: 404 })
    }) as unknown as typeof fetch

    await Effect.runPromise(
      await runDeployEffect(orgPath, "project-123", "env-456", {
        waitForCompletion: false,
      }),
    )

    expect(usedFrontendEndpoint).toBe(false)
    expect(usedGraphqlEndpoint).toBe(true)
  })

  it("fails with auth guidance when requestUploadUrl returns 401", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    const fetchMock = createDeployFetchMock()
    globalThis.fetch = (async (input, init) => {
      const { query } = JSON.parse(String(init?.body))
      return query.includes("requestUploadUrl")
        ? new Response("unauthorized", { status: 401 })
        : fetchMock(input, init)
    }) as typeof fetch

    const error: unknown = await Effect.runPromise(
      (
        await runDeployEffect(orgPath, "project-123", "env-456", {
          waitForCompletion: false,
        })
      ).pipe(Effect.flip),
    )

    expect(isCliError(error)).toBe(true)
    if (isCliError(error)) {
      expect(error._tag).toBe("CliError")
      expect(error.message).toContain('Run "pfcli auth login"')
    }
  })

  it("fails with auth guidance when start deploy returns 401", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    const fetchMock = createDeployFetchMock()
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const query =
        init?.method === "POST" ? JSON.parse(String(init.body)).query : ""
      return query.includes("startOperationsDeploy")
        ? new Response("unauthorized", { status: 401 })
        : fetchMock(input, init)
    }) as unknown as typeof fetch

    const error: unknown = await Effect.runPromise(
      (
        await runDeployEffect(orgPath, "project-123", "env-456", {
          waitForCompletion: false,
        })
      ).pipe(Effect.flip),
    )

    expect(isCliError(error)).toBe(true)
    if (isCliError(error)) {
      expect(error._tag).toBe("CliError")
      expect(error.message).toContain('Run "pfcli auth login"')
    }
  })

  it.each([
    [
      { platformRef: "a".repeat(40), platformSource: "private" },
      { platformRef: "a".repeat(40) },
    ],
    [
      { platformRef: "1".repeat(40), platformSource: "public" },
      { platformRef: "1".repeat(40), platformSource: "public" },
    ],
    [
      { processfocusVersion: "0.1.0-next.3" },
      { processfocusVersion: "0.1.0-next.3" },
    ],
    [
      { platformRef: null, legacyPlatformRef: "b".repeat(40) },
      { platformRef: "b".repeat(40) },
    ],
  ] as const)(
    "uploads artifact and deploys with %o",
    async (config, platform) => {
      const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
      tempPaths.push(testDir)
      const receiptPath = join(testDir, "start.json")
      process.env["PFCLI_START_RECEIPT_PATH"] = receiptPath

      const orgPath = createTempOrg(config)
      tempPaths.push(orgPath)

      const credentialsPath = createCredentialsFile(
        testDir,
        "http://mocked.test",
        new Date(Date.now() + 60_000).toISOString(),
      )
      process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath

      let startCalled = false
      let uploadCalled = false

      globalThis.fetch = (async (
        _input: string | URL | Request,
        init?: RequestInit,
      ) => {
        if (init?.method === "PUT") {
          uploadCalled = true
          if (!(init.body instanceof Uint8Array)) {
            throw new Error("Expected deployment upload body to be bytes")
          }
          expect(Buffer.from(init.body).subarray(0, 2).toString()).toBe("PK")
          return new Response("", { status: 200 })
        }

        const body = JSON.parse(String(init?.body)) as {
          query: string
          variables?: {
            documentStore?: string
            stepPath?: string
            projectId?: string
            environmentId?: string
            fileId?: string
            executionId?: string
            platformRef?: string
            platformSource?: string
            processfocusVersion?: string
          }
        }

        if (body.query.includes("activeDeploy"))
          return Response.json({
            data: {
              activeDeploy: {
                executionId: "pex-durable-canary-receipt",
                status: "RUNNING",
              },
            },
          })

        if (body.query.includes("requestUploadUrl")) {
          expect(body.variables?.stepPath).toBe(
            "/operations/deploy/Upload artifact",
          )
          expect(body.variables?.documentStore).toBe("/org-upload")
          return new Response(
            JSON.stringify({
              data: {
                requestUploadUrl: {
                  fileId: "file-1",
                  uploadUrl: "http://upload.test/put",
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }

        if (body.query.includes("startOperationsDeploy")) {
          startCalled = true
          expect(body.variables).toEqual({
            projectId: "project-123",
            environmentId: "env-456",
            fileId: "file-1",
            executionId: "pex-durable-canary-receipt",
            ...platform,
          })
          expect(body.query.includes("platformSource: $platformSource")).toBe(
            "platformSource" in platform,
          )
          expect(
            body.query.includes("processfocusVersion: $processfocusVersion"),
          ).toBe("processfocusVersion" in platform)
          expect(JSON.parse(readFileSync(receiptPath, "utf8"))).toEqual({
            executionId: "pex-durable-canary-receipt",
            attempted: true,
          })
          return new Response(
            JSON.stringify({
              data: {
                startOperationsDeploy: {
                  executionId: "exec-1",
                  processPath: "operations/deploy",
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          )
        }

        return new Response("not-found", { status: 404 })
      }) as unknown as typeof fetch

      const warn = spyOn(console, "warn")
      await Effect.runPromise(
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          {
            waitForCompletion: false,
            executionId: "pex-durable-canary-receipt",
          },
          { prepareArtifact: undefined },
        ),
      )

      expect(uploadCalled).toBe(true)
      expect(startCalled).toBe(true)
      if ("legacyPlatformRef" in config) {
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("src/cloud-deploy.ts"),
        )
      } else {
        expect(warn).not.toHaveBeenCalled()
      }
      warn.mockRestore()
    },
  )

  it("includes custom migration files in the deployment artifact when present", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg({ includeCustomMigrations: true })
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir, { requireCustomMigrations: true })

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`
    globalThis.fetch = createDeployFetchMock()

    await Effect.runPromise(
      await runDeployEffect(
        orgPath,
        "project-123",
        "env-456",
        {
          waitForCompletion: false,
        },
        { prepareArtifact: undefined },
      ),
    )
  })

  it("surfaces deployment archive command failures", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)
    const artifactPath = join(testDir, "missing", "failed.zip")
    const module = await import("../src/commands/deploy")

    const error: unknown = await Effect.runPromise(
      module.prepareDeploymentArtifact(orgPath, artifactPath).pipe(Effect.flip),
    )

    expect(isCliError(error)).toBe(true)
    if (isCliError(error)) {
      expect(error.message).toBe("zip command failed with exit code 15")
    }
  })

  it("subscribes before starting deployment and waits for completion when requested", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    let eventSourceCreated = false
    let eventSourceClosed = false
    let startCalled = false

    const snapshots: ExecutionSnapshot[] = [
      {
        id: "other-execution",
        status: "Running",
        failureReason: null,
        abandonedReason: null,
        finishedAt: null,
        steps: [],
      },
      {
        id: "exec-1",
        status: "Running",
        failureReason: null,
        abandonedReason: null,
        finishedAt: null,
        steps: [
          {
            name: "Execute deployment",
            path: "/deploy",
            status: "Waiting",
            failureReason: null,
          },
        ],
      },
      {
        id: "exec-1",
        status: "Completed",
        failureReason: null,
        abandonedReason: null,
        finishedAt: new Date().toISOString(),
        steps: [
          {
            name: "Execute deployment",
            path: "/deploy",
            status: "Completed",
            failureReason: null,
          },
        ],
      },
    ]

    globalThis.fetch = createDeployFetchMock({
      onStartOperationsDeploy: () => {
        startCalled = true
        expect(eventSourceCreated).toBe(true)
      },
    })

    const fakeEventSource: ExecutionEventSource = {
      close: async () => {
        eventSourceClosed = true
      },
      async *[Symbol.asyncIterator]() {
        for (const snapshot of snapshots) {
          yield snapshot
        }
      },
    }

    await Effect.runPromise(
      await runDeployEffect(
        orgPath,
        "project-123",
        "env-456",
        { waitForCompletion: true },
        {
          createExecutionEventSource: () =>
            Effect.sync(() => {
              eventSourceCreated = true
              return fakeEventSource
            }),
        },
      ),
    )

    expect(startCalled).toBe(true)
    expect(eventSourceClosed).toBe(true)
  })

  it("prints the live frontend URL after a successful deployment", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock({
      dnsRecords: {
        customDomain: "dashboard.example.com",
        frontendUrl: "https://dashboard.example.com",
      },
    })

    const fakeEventSource: ExecutionEventSource = {
      close: async () => undefined,
      async *[Symbol.asyncIterator]() {
        yield {
          id: "exec-1",
          status: "Completed",
          failureReason: null,
          abandonedReason: null,
          finishedAt: new Date().toISOString(),
          steps: [],
        }
      },
    }

    const logs = await captureConsoleLogs(async () => {
      await Effect.runPromise(
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          { waitForCompletion: true },
          {
            createExecutionEventSource: () => Effect.succeed(fakeEventSource),
          },
        ),
      )
    })

    expect(logs).toContain("Frontend URL: https://dashboard.example.com")
    expect(logs.some((log) => log.includes("Configured custom domain:"))).toBe(
      false,
    )
    expect(logs.some((log) => log.includes("Note:"))).toBe(false)
  })

  it("prints the fallback frontend URL and custom-domain note after deployment", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock({
      dnsRecords: {
        customDomain: "dashboard.example.com",
        frontendUrl: "https://env-456.project-123.app.processfocus.com",
        frontendUrlNote:
          "custom domain is not live yet; keep using the default app domain until validation completes and you redeploy.",
      },
    })

    const fakeEventSource: ExecutionEventSource = {
      close: async () => undefined,
      async *[Symbol.asyncIterator]() {
        yield {
          id: "exec-1",
          status: "Completed",
          failureReason: null,
          abandonedReason: null,
          finishedAt: new Date().toISOString(),
          steps: [],
        }
      },
    }

    const logs = await captureConsoleLogs(async () => {
      await Effect.runPromise(
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          { waitForCompletion: true },
          {
            createExecutionEventSource: () => Effect.succeed(fakeEventSource),
          },
        ),
      )
    })

    expect(logs).toContain(
      "Frontend URL: https://env-456.project-123.app.processfocus.com",
    )
    expect(logs).toContain(
      "Configured custom domain: https://dashboard.example.com",
    )
    expect(logs).toContain(
      "Note: custom domain is not live yet; keep using the default app domain until validation completes and you redeploy.",
    )
  })

  it("keeps deploy completion successful when dns records lookup fails", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock({
      failDnsRecordsRequest: true,
    })

    const fakeEventSource: ExecutionEventSource = {
      close: async () => undefined,
      async *[Symbol.asyncIterator]() {
        yield {
          id: "exec-1",
          status: "Completed",
          failureReason: null,
          abandonedReason: null,
          finishedAt: new Date().toISOString(),
          steps: [],
        }
      },
    }

    const logs = await captureConsoleLogs(async () => {
      await Effect.runPromise(
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          { waitForCompletion: true },
          {
            createExecutionEventSource: () => Effect.succeed(fakeEventSource),
          },
        ),
      )
    })

    expect(logs.some((log) => log.endsWith("Deployment completed."))).toBe(true)
    expect(logs.some((log) => log.includes("Frontend URL:"))).toBe(false)
  })

  const configurationFailure = [
    "[configuration-preflight] project=1000-0000-0001 environment=test stage=Staging invalid-configuration owner=email.resend target=job-worker key=EXAMPLE_RESEND_SEND_KEY: Set a valid secret in the owning stage configuration: pfcli config set --project 1000-0000-0001 --stage Staging --secret EXAMPLE_RESEND_SEND_KEY (reads the exported variable).",
    "[configuration-preflight] project=1000-0000-0001 environment=test stage=Staging invalid-configuration owner=email.resend target=job-worker key=RESEND_REROUTE_EMAIL: Set a valid value in the owning stage configuration: pfcli config set --project 1000-0000-0001 --stage Staging RESEND_REROUTE_EMAIL (reads the exported variable).",
    "[configuration-preflight] project=1000-0000-0001 environment=test stage=Staging invalid-configuration owner=email.resend target=webhook key=RESEND_WEBHOOK_SECRET: Set a valid secret in the owning stage configuration: pfcli config set --project 1000-0000-0001 --stage Staging --secret RESEND_WEBHOOK_SECRET (reads the exported variable).",
  ].join("\n")

  for (const timing of [
    "before subscription",
    "during snapshot",
    "after snapshot",
  ] as const) {
    it.each([
      null,
      configurationFailure,
      "Command exited with code 1 | build status FAILED | current phase COMPLETED",
      "Insufficient project credit for project 1000-0000-0001. Remaining balance: USD -0.001. An operator must add credit before deploying.",
      "Unable to check project credit for project 1000-0000-0001. Please retry the deployment.",
    ])(
      `reports persisted outcomes ${timing} with silent progress: %s`,
      async (failure) => {
        const testDir = mkdtempSync(join(tmpdir(), "pfcli-outcome-"))
        const orgPath = createTempOrg()
        tempPaths.push(testDir, orgPath)
        process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
          testDir,
          "https://deploy.example.test",
          new Date(Date.now() + 60_000).toISOString(),
          createJwt({ aud: "graphql-api", properties: { userId: "user-123" } }),
        )
        const terminal = executionSnapshot(
          failure ? "Failed" : "Completed",
          failure,
        )
        const ready = Promise.withResolvers<void>()
        const snapshotStarted = Promise.withResolvers<void>()
        const snapshotRead = Promise.withResolvers<void>()
        const events: ExecutionSnapshot[] = []
        let pending:
          | ((value: IteratorResult<ExecutionSnapshot>) => void)
          | undefined
        let executionClosed = 0
        let progressClosed = 0
        const push = (value: ExecutionSnapshot) => {
          if (pending) {
            const resolve = pending
            pending = undefined
            resolve({ done: false, value })
          } else events.push(value)
        }
        const source: ExecutionEventSource = {
          close: async () => {
            executionClosed++
            pending?.({ done: true, value: undefined })
          },
          [Symbol.asyncIterator]: () => ({
            next: () => {
              const value = events.shift()
              return value
                ? Promise.resolve({ done: false, value })
                : new Promise((resolve) => {
                    pending = resolve
                  })
            },
          }),
        }
        const baseFetch = createDeployFetchMock({
          subscriptionTransportKind: "APPSYNC_EVENTS",
          appSyncEventsHttpHost: "appsync.test",
        })
        let subscribed = false
        let queried = false
        globalThis.fetch = Object.assign(
          async (input: string | URL | Request, init?: RequestInit) => {
            if (String(init?.body).includes("DeployExecutionSnapshot")) {
              expect(subscribed).toBe(true)
              queried = true
              snapshotStarted.resolve()
              if (timing === "during snapshot") {
                push({ ...terminal, id: "other-execution" })
                push(terminal)
                push(terminal)
                await snapshotRead.promise
              }
              const response = Response.json({
                data: {
                  execution:
                    timing === "before subscription"
                      ? terminal
                      : executionSnapshot("Running"),
                },
              })
              snapshotRead.resolve()
              return response
            }
            return baseFetch(input, init)
          },
          { preconnect: baseFetch.preconnect },
        )
        const effect = await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          {},
          {
            createExecutionEventSource: () =>
              Effect.promise(async () => {
                await ready.promise
                subscribed = true
                return source
              }),
            createDeployProgressEventSource: () =>
              Effect.succeed({
                ...silentSource(),
                close: async () => {
                  progressClosed++
                },
              }),
          },
        )
        const logs = await captureConsoleLogs(async () => {
          const result = Effect.runPromise(Effect.result(effect))
          expect(queried).toBe(false)
          ready.resolve()
          await snapshotStarted.promise
          if (timing === "during snapshot") {
            // The terminal event must finish the command without awaiting this stale response.
            const outcome = await result
            expect(outcome._tag).toBe(failure ? "Failure" : "Success")
            snapshotRead.resolve()
          } else if (timing === "after snapshot") {
            await snapshotRead.promise
            push({ ...terminal, id: "other-execution" })
            push(terminal)
            push(terminal)
          }
          const outcome = await result
          if (failure) {
            expect(outcome._tag).toBe("Failure")
            if (outcome._tag === "Failure")
              expect(String(outcome.failure)).toContain(failure)
          } else expect(outcome._tag).toBe("Success")
        })
        expect(executionClosed).toBe(1)
        expect(progressClosed).toBe(1)
        expect(
          logs.filter((line) => line.includes("Deployment completed.")).length,
        ).toBe(failure ? 0 : 1)
        if (!failure) expect(logs.join("\n")).toContain("Frontend URL:")
      },
    )
  }

  it.each(["silent", "matching", "unrelated", "failure"])(
    "recovers silent execution updates with %s progress",
    async (mode) => {
      const testDir = mkdtempSync(join(tmpdir(), "pfcli-silent-deploy-"))
      const orgPath = createTempOrg()
      tempPaths.push(testDir, orgPath)
      process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
        testDir,
        "https://deploy.example.test",
        new Date(Date.now() + 60_000).toISOString(),
        createJwt({
          aud: "graphql-api",
          sub: "sub-user-456",
          properties: { userId: "user-123" },
        }),
      )
      const originalWaitTimeout = process.env["PFCLI_DEPLOY_WAIT_TIMEOUT_MS"]
      process.env["PFCLI_DEPLOY_WAIT_TIMEOUT_MS"] =
        mode === "silent" ? "invalid-ignored" : "200"
      try {
        const baseFetch = createDeployFetchMock({
          subscriptionTransportKind: "APPSYNC_EVENTS",
          appSyncEventsHttpHost: "appsync.test",
        })
        let snapshotQueries = 0
        globalThis.fetch = Object.assign(
          async (input: string | URL | Request, init?: RequestInit) => {
            if (String(init?.body).includes("DeployExecutionSnapshot")) {
              snapshotQueries += 1
              return Response.json({
                data: {
                  execution: executionSnapshot(
                    snapshotQueries <= 2
                      ? "Running"
                      : mode === "failure"
                        ? "Failed"
                        : "Completed",
                  ),
                },
              })
            }
            return baseFetch(input, init)
          },
          { preconnect: baseFetch.preconnect },
        )
        let executionClosed = 0
        let progressClosed = 0
        const effect = await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          mode === "silent" ? { waitTimeoutMs: 200 } : {},
          {
            createExecutionEventSource: () =>
              Effect.succeed({
                ...silentSource<ExecutionSnapshot>(),
                close: async () => {
                  executionClosed++
                },
              }),
            createDeployProgressEventSource: () =>
              Effect.succeed({
                ...(mode !== "silent"
                  ? {
                      [Symbol.asyncIterator]: () => ({
                        next: async () => {
                          await new Promise((resolve) =>
                            setTimeout(resolve, 10),
                          )
                          return {
                            done: false as const,
                            value: {
                              version: 1 as const,
                              executionId:
                                mode === "unrelated" ? "other" : "exec-1",
                              timestamp: new Date().toISOString(),
                              status: "progress" as const,
                              phase: "frontend" as const,
                              message: "Building frontend",
                            },
                          }
                        },
                      }),
                    }
                  : silentSource()),
                close: async () => {
                  progressClosed++
                },
              }),
          },
        )
        const logs = await captureConsoleLogs(async () => {
          if (mode === "failure") {
            await expect(Effect.runPromise(effect)).rejects.toThrow(
              "Deployment failed.",
            )
          } else {
            await Effect.runPromise(effect)
          }
        })

        expect(snapshotQueries).toBeGreaterThan(2)
        expect(
          logs
            .join("\n")
            .includes("deployment is still Running; continuing to wait"),
        ).toBe(mode === "silent" || mode === "unrelated")
        expect(
          logs.filter((line) => line.includes("Deployment completed.")),
        ).toHaveLength(mode === "failure" ? 0 : 1)
        expect(executionClosed).toBe(1)
        expect(progressClosed).toBe(1)
      } finally {
        if (originalWaitTimeout === undefined) {
          delete process.env["PFCLI_DEPLOY_WAIT_TIMEOUT_MS"]
        } else {
          process.env["PFCLI_DEPLOY_WAIT_TIMEOUT_MS"] = originalWaitTimeout
        }
      }
    },
  )

  it.each(["snapshot error", "cancel"])(
    "cleans up a silent AppSync deployment on %s",
    async (mode) => {
      const testDir = mkdtempSync(join(tmpdir(), "pfcli-cleanup-"))
      const orgPath = createTempOrg()
      tempPaths.push(testDir, orgPath)
      process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
        testDir,
        "https://deploy.example.test",
        new Date(Date.now() + 60_000).toISOString(),
        createJwt({ properties: { userId: "user-123" } }),
      )
      const fetched = Promise.withResolvers<void>()
      const baseFetch = createDeployFetchMock({
        subscriptionTransportKind: "APPSYNC_EVENTS",
        appSyncEventsHttpHost: "appsync.test",
      })
      globalThis.fetch = Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
          if (String(init?.body).includes("DeployExecutionSnapshot")) {
            fetched.resolve()
            return mode === "snapshot error"
              ? Response.json({
                  errors: [{ message: "Execution access denied" }],
                })
              : Response.json({
                  data: {
                    execution: executionSnapshot("Running"),
                  },
                })
          }
          return baseFetch(input, init)
        },
        { preconnect: baseFetch.preconnect },
      )
      let executionClosed = 0
      let progressClosed = 0
      const controller = new AbortController()
      const effect = await runDeployEffect(
        orgPath,
        "project-123",
        "env-456",
        {},
        {
          createExecutionEventSource: () =>
            Effect.succeed({
              ...silentSource<ExecutionSnapshot>(),
              close: async () => {
                executionClosed++
              },
            }),
          createDeployProgressEventSource: () =>
            Effect.succeed({
              ...silentSource(),
              close: async () => {
                progressClosed++
              },
            }),
        },
      )
      const result = Effect.runPromise(effect, { signal: controller.signal })
      await fetched.promise
      if (mode === "cancel") controller.abort()
      await expect(result).rejects.toThrow(
        mode === "cancel"
          ? ""
          : "Failed to read deployment execution status: GraphQL error: Execution access denied",
      )
      expect(executionClosed).toBe(1)
      expect(progressClosed).toBe(1)
    },
  )

  it("waits for dedicated AppSync deploy progress events when available", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const accessToken = createJwt({
      aud: "graphql-api",
      sub: "sub-user-456",
      properties: {
        userId: "user-123",
      },
    })

    const credentialsPath = createCredentialsFile(
      testDir,
      "https://deploy.example.test",
      new Date(Date.now() + 60_000).toISOString(),
      accessToken,
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    let startCalled = false
    let progressSourceCreated = false
    let progressSourceClosed = false

    globalThis.fetch = createDeployFetchMock({
      subscriptionTransportKind: "APPSYNC_EVENTS",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
      onStartOperationsDeploy: () => {
        startCalled = true
      },
    })

    let output = ""
    const progressDelivered = Promise.withResolvers<void>()
    const write = spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output += chunk.toString()
      return true
    })
    const fakeProgressSource: DeployProgressEventSource = {
      close: async () => {
        progressSourceClosed = true
      },
      async *[Symbol.asyncIterator]() {
        for (const [executionId, phase, message] of [
          ["another-execution", "setup", "Must not display"],
          ["exec-1", "setup", "Setting up deployment..."],
          ["exec-1", "setup-heartbeat", "Still setting up deployment…"],
          ["exec-1", "setup-heartbeat", "Still setting up deployment…"],
          ["exec-1", "runner", "Starting deployment runner..."],
          ["exec-1", "dependencies", "Installing deployment dependencies..."],
          ["exec-1", "build-environments", "Preparing build environments..."],
          ["exec-1", "prepare", "Validating deployment artifact..."],
        ] as const) {
          yield {
            version: 1,
            executionId,
            phase,
            message,
            status: "progress",
            timestamp: new Date().toISOString(),
          }
        }
        yield {
          version: 1,
          executionId: "exec-1",
          phase: "store",
          status: "progress",
          message: "Deploying database and document store",
          timestamp: new Date().toISOString(),
        }
        progressDelivered.resolve()
        yield {
          version: 1,
          executionId: "exec-1",
          phase: "deployment",
          status: "completed",
          message: "Deployment completed.",
          timestamp: new Date().toISOString(),
        }
      },
    }

    try {
      await Effect.runPromise(
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          { waitForCompletion: true },
          {
            createDeployProgressEventSource: () =>
              Effect.sync(() => {
                progressSourceCreated = true
                expect(startCalled).toBe(true)
                expect(output).toContain("Setting up deployment...")
                return fakeProgressSource
              }),
            createExecutionEventSource: () =>
              Effect.succeed({
                close: async () => undefined,
                async *[Symbol.asyncIterator]() {
                  await progressDelivered.promise
                  yield executionSnapshot()
                },
              }),
          },
        ),
      )

      expect(progressSourceCreated).toBe(true)
      expect(progressSourceClosed).toBe(true)
      expect(output.match(/Setting up deployment\.\.\./g)).toHaveLength(1)
      expect(output.match(/Still setting up deployment…/g)).toHaveLength(2)
      expect(output).not.toContain("Must not display")
      expect(output).toMatch(
        /Setting up deployment[\s\S]*Starting deployment runner[\s\S]*Installing deployment dependencies[\s\S]*Preparing build environments[\s\S]*Validating deployment artifact[\s\S]*Deploying database/,
      )
    } finally {
      write.mockRestore()
    }
  })

  it("falls back to execution updates when AppSync deploy progress disconnects", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const accessToken = createJwt({
      aud: "graphql-api",
      sub: "sub-user-456",
      properties: {
        userId: "user-123",
      },
    })

    const credentialsPath = createCredentialsFile(
      testDir,
      "https://deploy.example.test",
      new Date(Date.now() + 60_000).toISOString(),
      accessToken,
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock({
      subscriptionTransportKind: "APPSYNC_EVENTS",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
    })

    let progressSourceClosed = false
    let executionSourceCreated = false
    let executionSourceClosed = false

    const fakeProgressSource: DeployProgressEventSource = {
      close: async () => {
        progressSourceClosed = true
      },
      async *[Symbol.asyncIterator]() {
        yield {
          version: 1,
          executionId: "exec-1",
          phase: "frontend",
          status: "progress",
          message: "Deploying frontend",
          timestamp: new Date().toISOString(),
        }
        throw new Error("Lost the deploy progress connection (close code 1000)")
      },
    }

    const fakeEventSource: ExecutionEventSource = {
      close: async () => {
        executionSourceClosed = true
      },
      async *[Symbol.asyncIterator]() {
        yield {
          id: "exec-1",
          status: "Completed",
          failureReason: null,
          abandonedReason: null,
          finishedAt: new Date().toISOString(),
          steps: [],
        }
      },
    }

    await Effect.runPromise(
      await runDeployEffect(
        orgPath,
        "project-123",
        "env-456",
        { waitForCompletion: true },
        {
          createDeployProgressEventSource: () =>
            Effect.succeed(fakeProgressSource),
          createExecutionEventSource: () =>
            Effect.sync(() => {
              executionSourceCreated = true
              return fakeEventSource
            }),
        },
      ),
    )

    expect(progressSourceClosed).toBe(true)
    expect(executionSourceCreated).toBe(true)
    expect(executionSourceClosed).toBe(true)
  })

  it("falls back to execution updates when AppSync deploy progress ends early", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const accessToken = createJwt({
      aud: "graphql-api",
      sub: "sub-user-456",
      properties: {
        userId: "user-123",
      },
    })

    const credentialsPath = createCredentialsFile(
      testDir,
      "https://deploy.example.test",
      new Date(Date.now() + 60_000).toISOString(),
      accessToken,
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock({
      subscriptionTransportKind: "APPSYNC_EVENTS",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
    })

    let progressSourceClosed = false
    let executionSourceCreated = false
    let executionSourceClosed = false

    const fakeProgressSource: DeployProgressEventSource = {
      close: async () => {
        progressSourceClosed = true
      },
      async *[Symbol.asyncIterator]() {
        yield {
          version: 1,
          executionId: "exec-1",
          phase: "frontend",
          status: "progress",
          message: "Deploying frontend",
          timestamp: new Date().toISOString(),
        }
      },
    }

    const fakeEventSource: ExecutionEventSource = {
      close: async () => {
        executionSourceClosed = true
      },
      async *[Symbol.asyncIterator]() {
        yield {
          id: "exec-1",
          status: "Completed",
          failureReason: null,
          abandonedReason: null,
          finishedAt: new Date().toISOString(),
          steps: [],
        }
      },
    }

    await Effect.runPromise(
      await runDeployEffect(
        orgPath,
        "project-123",
        "env-456",
        { waitForCompletion: true },
        {
          createDeployProgressEventSource: () =>
            Effect.succeed(fakeProgressSource),
          createExecutionEventSource: () =>
            Effect.sync(() => {
              executionSourceCreated = true
              return fakeEventSource
            }),
        },
      ),
    )

    expect(progressSourceClosed).toBe(true)
    expect(executionSourceCreated).toBe(true)
    expect(executionSourceClosed).toBe(true)
  })

  it("reports the accepted deployment result when AppSync denies live progress", async () => {
    const orgPath = createTempOrg()
    tempPaths.push(orgPath)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      orgPath,
      "https://deploy.example.test",
      new Date(Date.now() + 60_000).toISOString(),
      createJwt({ aud: "graphql-api", sub: "user-123" }),
    )
    let starts = 0
    globalThis.fetch = createDeployFetchMock({
      subscriptionTransportKind: "APPSYNC_EVENTS",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
      onStartOperationsDeploy: () => {
        starts++
      },
    })

    const progressClosed = Promise.withResolvers<void>()
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) =>
        server.upgrade(request)
          ? undefined
          : new Response("upgrade required", { status: 400 }),
      websocket: {
        message: (socket, data) => {
          const message: { type: string; id?: string } = JSON.parse(
            data.toString(),
          )
          if (message.type === "connection_init") {
            socket.send(JSON.stringify({ type: "connection_ack" }))
          } else if (message.type === "subscribe") {
            socket.send(
              JSON.stringify({
                type: "subscribe_error",
                id: message.id,
                errors: [
                  {
                    errorType: "UnauthorizedException",
                    message: "You are not authorized to make this call.",
                  },
                ],
              }),
            )
          }
        },
        close: () => progressClosed.resolve(),
      },
    })

    try {
      const deploy = await runDeployEffect(
        orgPath,
        "project-123",
        "env-456",
        {},
        {
          createDeployProgressEventSource: (config) =>
            createDeployProgressEventSource({
              ...config,
              realtimeUrl: `ws://${server.hostname}:${server.port}`,
            }),
          createExecutionEventSource: () =>
            Effect.succeed({
              close: async () => undefined,
              async *[Symbol.asyncIterator]() {
                await progressClosed.promise
                yield executionSnapshot()
              },
            }),
        },
      )
      const output = await captureConsoleLogs(async () => {
        await Effect.runPromise(deploy)
      })
      expect(starts).toBe(1)
      expect(output.join("\n")).toMatch(
        /waiting for the persisted deployment result[\s\S]*Deployment completed/,
      )
    } finally {
      await server.stop(true)
    }
  })

  it("does not fall back when AppSync deploy progress fails for another reason", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const accessToken = createJwt({
      aud: "graphql-api",
      sub: "sub-user-456",
      properties: {
        userId: "user-123",
      },
    })

    const credentialsPath = createCredentialsFile(
      testDir,
      "https://deploy.example.test",
      new Date(Date.now() + 60_000).toISOString(),
      accessToken,
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock({
      subscriptionTransportKind: "APPSYNC_EVENTS",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
    })

    const fakeProgressSource: DeployProgressEventSource = {
      close: async () => undefined,
      [Symbol.asyncIterator]() {
        return {
          next: async () => {
            throw new Error("AppSync authorization failed")
          },
        }
      },
    }

    const error: unknown = await Effect.runPromise(
      (
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          { waitForCompletion: true },
          {
            createDeployProgressEventSource: () =>
              Effect.succeed(fakeProgressSource),
            createExecutionEventSource: () =>
              Effect.succeed(silentSource<ExecutionSnapshot>()),
          },
        )
      ).pipe(Effect.flip),
    )

    expect(isCliError(error)).toBe(true)
    if (isCliError(error)) {
      expect(error.message).toContain("AppSync authorization failed")
    }
  })

  it.each([
    "Command exited with code 1 | build status FAILED | current phase COMPLETED",
    "Insufficient project credit for project project-123. Remaining balance: USD 0. An operator must add credit before deploying.",
    "Insufficient project credit for project project-123. Remaining balance: USD -0.001. An operator must add credit before deploying.",
    "Unable to check project credit for project project-123. Please retry the deployment.",
  ])("surfaces backend deployment failure: %s", async (noisyFailureReason) => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock()

    const fakeEventSource: ExecutionEventSource = {
      close: async () => undefined,
      async *[Symbol.asyncIterator]() {
        yield {
          id: "exec-1",
          status: "Running",
          failureReason: null,
          abandonedReason: null,
          finishedAt: null,
          steps: [],
        }
        yield {
          id: "exec-1",
          status: "Failed",
          failureReason: noisyFailureReason,
          abandonedReason: null,
          finishedAt: new Date().toISOString(),
          steps: [
            {
              name: "Execute deployment",
              path: "/deploy",
              status: "Failed",
              failureReason: noisyFailureReason,
            },
          ],
        }
      },
    }

    const error: unknown = await Effect.runPromise(
      (
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          { waitForCompletion: true },
          {
            createExecutionEventSource: () => Effect.succeed(fakeEventSource),
          },
        )
      ).pipe(Effect.flip),
    )

    expect(isCliError(error)).toBe(true)
    if (isCliError(error)) {
      expect(error.message).toBe(noisyFailureReason)
    }
  })

  it("surfaces persisted AppSync failure reasons alongside progress", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const accessToken = createJwt({
      aud: "graphql-api",
      sub: "sub-user-456",
      properties: {
        userId: "user-123",
      },
    })

    const credentialsPath = createCredentialsFile(
      testDir,
      "https://deploy.example.test",
      new Date(Date.now() + 60_000).toISOString(),
      accessToken,
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock({
      subscriptionTransportKind: "APPSYNC_EVENTS",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
    })

    const detailedFailure =
      "Deployment failed during import.\n❌ Organisation Missing Error:\n   Missing data at SCHOOL_PRINCIPAL_EMAIL"

    const fakeProgressSource: DeployProgressEventSource = {
      close: async () => undefined,
      async *[Symbol.asyncIterator]() {
        yield {
          version: 1,
          executionId: "exec-1",
          phase: "import",
          status: "progress",
          message: "Importing organisation",
          timestamp: new Date().toISOString(),
        }
        yield {
          version: 1,
          executionId: "exec-1",
          phase: "deployment",
          status: "failed",
          message: detailedFailure,
          timestamp: new Date().toISOString(),
        }
      },
    }

    const error: unknown = await Effect.runPromise(
      (
        await runDeployEffect(
          orgPath,
          "project-123",
          "env-456",
          { waitForCompletion: true },
          {
            createDeployProgressEventSource: () =>
              Effect.succeed(fakeProgressSource),
            createExecutionEventSource: () =>
              Effect.succeed(
                executionSource(executionSnapshot("Failed", detailedFailure)),
              ),
          },
        )
      ).pipe(Effect.flip),
    )

    expect(isCliError(error)).toBe(true)
    if (isCliError(error)) {
      expect(error.message).toBe(detailedFailure)
    }
  })

  it("derives AppSync deploy progress subscriptions from baseUrl and access-token userId", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const accessToken = createJwt({
      aud: "graphql-api",
      sub: "sub-user-456",
      properties: {
        userId: "user-123",
      },
    })

    const credentialsPath = createCredentialsFile(
      testDir,
      "https://deploy.example.test",
      new Date(Date.now() + 60_000).toISOString(),
      accessToken,
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    let receivedConfig: DeployProgressEventSourceConfig | undefined

    globalThis.fetch = createDeployFetchMock({
      subscriptionTransportKind: "APPSYNC_EVENTS",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
    })

    const fakeEventSource: DeployProgressEventSource = {
      close: async () => undefined,
      async *[Symbol.asyncIterator]() {
        yield {
          version: 1,
          executionId: "exec-1",
          phase: "deployment",
          status: "completed",
          message: "Deployment completed.",
          timestamp: new Date().toISOString(),
        }
      },
    }

    await Effect.runPromise(
      await runDeployEffect(
        orgPath,
        "project-123",
        "env-456",
        { waitForCompletion: true },
        {
          createDeployProgressEventSource: (
            config: DeployProgressEventSourceConfig,
          ) =>
            Effect.sync(() => {
              receivedConfig = config
              return fakeEventSource
            }),
        },
      ),
    )

    expect(receivedConfig).toEqual({
      realtimeUrl: "wss://deploy.example.test/event/realtime",
      appSyncEventsHttpHost: "abc123.appsync-api.us-west-2.amazonaws.com",
      accessToken,
      channel: "/cloud/deploy/user-123/exec-1",
    })
  })

  it.each([
    "https://backend.processfocus.com",
    "https://console.processfocus.com",
  ])(
    "logs standard upload message for standard operator URL %s",
    async (baseUrl) => {
      const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
      tempPaths.push(testDir)

      const orgPath = createTempOrg()
      tempPaths.push(orgPath)

      const credentialsPath = createCredentialsFile(
        testDir,
        baseUrl,
        new Date(Date.now() + 60_000).toISOString(),
      )
      const fakeZipBin = createFakeZip(testDir)

      process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
      process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

      globalThis.fetch = createDeployFetchMock()

      const logs: string[] = []

      const runDeployWithLogsCapture = async () => {
        const modulePath = join(
          WORKSPACE_ROOT,
          "cli/pfcli/src/commands/deploy.ts",
        )
        const module = (await import(modulePath)) as {
          runDeploy: RunDeploy
        }

        const originalConsoleLog = console.log
        console.log = (...args: unknown[]) => {
          logs.push(args.map(String).join(" "))
        }

        try {
          await Effect.runPromise(
            module.runDeploy(
              orgPath,
              "project-123",
              "env-456",
              {
                waitForCompletion: false,
              },
              {
                buildOrg: () => Effect.void,
                prepareArtifact: (_orgPath, artifactPath) =>
                  Effect.sync(() =>
                    writeFileSync(artifactPath, "prepared archive"),
                  ),
              },
            ),
          )
        } finally {
          console.log = originalConsoleLog
        }
      }

      await runDeployWithLogsCapture()

      expect(logs).toContain("Uploading artifact...")
      expect(logs.some((log) => log.includes("Uploading artifact to"))).toBe(
        false,
      )
    },
  )

  it("logs upload message with URL for nonstandard operator URL", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-deploy-test-"))
    tempPaths.push(testDir)

    const orgPath = createTempOrg()
    tempPaths.push(orgPath)

    const credentialsPath = createCredentialsFile(
      testDir,
      "http://mocked.test",
      new Date(Date.now() + 60_000).toISOString(),
    )
    const fakeZipBin = createFakeZip(testDir)

    process.env["PFCLI_CREDENTIALS_PATH"] = credentialsPath
    process.env["PATH"] = `${fakeZipBin}:${process.env["PATH"] ?? ""}`

    globalThis.fetch = createDeployFetchMock()

    const logs: string[] = []

    const runDeployWithLogsCapture = async () => {
      const modulePath = join(
        WORKSPACE_ROOT,
        "cli/pfcli/src/commands/deploy.ts",
      )
      const module = (await import(modulePath)) as {
        runDeploy: RunDeploy
      }

      const originalConsoleLog = console.log
      console.log = (...args: unknown[]) => {
        logs.push(args.map(String).join(" "))
      }

      try {
        await Effect.runPromise(
          module.runDeploy(
            orgPath,
            "project-123",
            "env-456",
            {
              waitForCompletion: false,
            },
            {
              buildOrg: () => Effect.void,
              prepareArtifact: (_orgPath, artifactPath) =>
                Effect.sync(() =>
                  writeFileSync(artifactPath, "prepared archive"),
                ),
            },
          ),
        )
      } finally {
        console.log = originalConsoleLog
      }
    }

    await runDeployWithLogsCapture()

    expect(logs).toContain("Uploading artifact to http://mocked.test...")
    expect(logs).not.toContain("Uploading artifact...")
  })
})
