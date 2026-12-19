#!/usr/bin/env bun

import { randomBytes } from "node:crypto"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { Schema } from "effect"
import { apps } from "open"
import {
  assertDashboardBuild,
  dashboardDirectory,
  dashboardEnvironment,
  dashboardNext,
  prepareDashboardInputs,
  recordDashboardBuild,
  stageDashboardSource,
} from "./dashboard-build"

export interface LocalRuntimeOptions {
  readonly orgPath: string
  readonly runtimeRoot?: string
  readonly authPort?: number
  readonly graphqlPort?: number
  readonly dashboardPort?: number
  readonly dashboard?: boolean
  readonly build?: boolean
  readonly dev?: boolean
  readonly noOpen?: boolean
  readonly browser?: string
}

const CliPackageJson = Schema.Struct({
  bin: Schema.Struct({ pfcli: Schema.String }),
})

const decodeBrowserApp = Schema.decodeUnknownSync(
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
)

const browserApps = (browser: string | undefined): readonly string[] => {
  if (browser === undefined) return []

  const supported = new Map<string, readonly string[]>()
  for (const name of Object.keys(apps)) {
    let app: string | readonly string[]
    try {
      app = decodeBrowserApp(Reflect.get(apps, name))
    } catch {
      // open.apps getters throw when the browser is unavailable on this platform.
      continue
    }
    const candidates = typeof app === "string" ? [app] : app
    supported.set(name, candidates)
    for (const candidate of candidates) {
      // Accept named channel/binary variants, rather than executable paths.
      if (/^[a-z0-9-]+$/.test(candidate) && candidate !== name) {
        supported.set(candidate, [candidate])
      }
    }
  }
  const selected = supported.get(browser)
  if (selected === undefined) {
    throw new Error(
      `Unsupported --browser value ${JSON.stringify(browser)}. Supported values on ${process.platform}: ${[...supported.keys()].join(", ")}.`,
    )
  }
  return selected
}

type RuntimeEnvironment = NodeJS.ProcessEnv & {
  readonly PF_RUNTIME_ROOT: string
}

const resolveCli = (): string => {
  const manifestPath = fileURLToPath(
    import.meta.resolve("@processfocus/cli/package.json"),
  )
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"))
  const { bin } = Schema.decodeUnknownSync(CliPackageJson)(manifest)
  return resolve(dirname(manifestPath), bin.pfcli)
}

const runCli = (
  cli: string,
  args: readonly string[],
  env: RuntimeEnvironment,
): string => {
  const result = Bun.spawnSync([process.execPath, cli, ...args], {
    cwd: env["PF_RUNTIME_ROOT"],
    env,
    stderr: "pipe",
    stdout: "pipe",
  })
  const stdout = result.stdout.toString().trim()
  if (result.exitCode !== 0) {
    const detail = result.stderr.toString().trim() || stdout
    throw new Error(`pfcli ${args[0] ?? ""} failed: ${detail}`)
  }
  return stdout
}

const waitForHttp = async (url: string, init?: RequestInit): Promise<void> => {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(2000),
      })
      if (response.ok) {
        if (init?.method !== "POST") return
        const body: unknown = await response.json()
        if (
          typeof body === "object" &&
          body !== null &&
          "data" in body &&
          !("errors" in body)
        )
          return
      }
    } catch {
      // The child process may not have bound its port yet.
    }
    await Bun.sleep(100)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

export const startLocalRuntime = async (
  options: LocalRuntimeOptions,
): Promise<number> => {
  const passkeyBrowserApps = browserApps(options.browser)
  const runtimeRoot = resolve(
    options.runtimeRoot ?? process.env["PF_RUNTIME_ROOT"] ?? process.cwd(),
  )
  const orgPath = resolve(runtimeRoot, options.orgPath)
  const authPort = options.authPort ?? 4020
  const graphqlPort = options.graphqlPort ?? 4000
  const dev = options.dev === true
  if (dev && (options.build || options.dashboard === false)) {
    throw new Error("--dev cannot be used with --build or --no-dashboard")
  }
  const dashboardPort = options.dashboardPort ?? 3000
  let authUrl = `http://localhost:${authPort}`
  let graphqlUrl = `http://localhost:${graphqlPort}/graphql`
  let dashboardUrl = `http://localhost:${dashboardPort}`
  const cli = resolveCli()
  const env: RuntimeEnvironment = {
    ...process.env,
    NODE_ENV: dev ? "development" : (process.env["NODE_ENV"] ?? "development"),
    PF_ORG: orgPath,
    PF_RUNTIME_ROOT: runtimeRoot,
    PF_CEDAR_ROOT: fileURLToPath(new URL("./resources/cedar", import.meta.url)),
    PF_GRAPHQL_SCHEMA_ROOT: fileURLToPath(
      new URL("./resources/graphql-schema", import.meta.url),
    ),
    BASE_URL: undefined,
    FRONTEND_BASE_URL: dashboardUrl,
    PF_LOCAL_FRONTEND_ORIGIN: dashboardUrl,
    ...(dev && {
      PORT: undefined,
      PF_LOCAL_GRAPHQL_IMPORT: "1",
      PF_DASHBOARD_FORM_GENERATOR: fileURLToPath(
        new URL("./generate-organisation-form-loaders.mjs", import.meta.url),
      ),
    }),
    AUTH_URL: authUrl,
    GRAPHQL_ENDPOINT: graphqlUrl,
    OAUTH_ISSUER_URL: authUrl,
    JWKS_URI: `${authUrl}/.well-known/jwks.json`,
    INTERNAL_API_SECRET:
      process.env["INTERNAL_API_SECRET"] ?? randomBytes(32).toString("hex"),
  }

  const devApp = dev
    ? stageDashboardSource(runtimeRoot, "development")
    : undefined
  if (devApp) {
    env["PF_DASHBOARD_SOURCE_ROOT"] = resolve(devApp, "../..")
    rmSync(resolve(runtimeRoot, ".frontend-port.json"), { force: true })
  }
  console.log(`Importing ${orgPath}`)
  runCli(
    cli,
    ["import", orgPath],
    dev ? { ...env, PF_LOCAL_GRAPHQL_BOOTSTRAP: "1" } : env,
  )

  const children: Bun.Subprocess[] = []
  const spawn = ({
    command,
    bunArgs = [],
    args = [],
    cwd = runtimeRoot,
    childEnv = env,
  }: {
    readonly command: string
    readonly bunArgs?: readonly string[]
    readonly args?: readonly string[]
    readonly cwd?: string
    readonly childEnv?: NodeJS.ProcessEnv
  }) => {
    const child = Bun.spawn([process.execPath, ...bunArgs, command, ...args], {
      cwd,
      env: childEnv,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
    children.push(child)
    return child
  }

  let stopping = false
  const stop = () => {
    stopping = true
    for (const child of children) child.kill("SIGTERM")
  }
  const waitForPort = async (
    file: string,
    child: Bun.Subprocess,
    attempts = 150,
  ): Promise<number> => {
    const schema = Schema.Struct({
      port: Schema.Number.pipe(
        Schema.check(
          Schema.isInt(),
          Schema.isBetween({ minimum: 1, maximum: 65535 }),
        ),
      ),
    })
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (stopping || child.exitCode !== null)
        throw new Error(`Service exited before writing ${file}`)
      const path = resolve(runtimeRoot, file)
      if (existsSync(path))
        return Schema.decodeUnknownSync(schema)(
          JSON.parse(readFileSync(path, "utf8")),
        ).port
      await Bun.sleep(100)
    }
    throw new Error(`Timed out waiting for ${file}`)
  }
  process.once("SIGINT", stop)
  process.once("SIGTERM", stop)

  try {
    rmSync(resolve(runtimeRoot, ".auth-port.json"), { force: true })
    const auth = spawn({
      command: fileURLToPath(
        new URL("./authentication-server.mjs", import.meta.url),
      ),
      args: options.authPort === undefined ? [] : ["--port", String(authPort)],
    })
    authUrl = `http://localhost:${options.authPort ?? (await waitForPort(".auth-port.json", auth))}`
    env["OAUTH_ISSUER_URL"] = authUrl
    env["AUTH_URL"] = authUrl
    env["JWKS_URI"] = `${authUrl}/.well-known/jwks.json`
    await waitForHttp(env["JWKS_URI"])
    writeFileSync(
      resolve(runtimeRoot, ".auth-port.json"),
      JSON.stringify({ port: Number(new URL(authUrl).port) }),
    )

    runCli(cli, ["refresh-frontend-jwt", orgPath], env)
    env["FRONTEND_JWT_TOKEN"] = runCli(cli, ["get-frontend-jwt", orgPath], env)

    rmSync(resolve(runtimeRoot, ".graphql-port.json"), { force: true })
    const startGraphql = (port: number | undefined) =>
      spawn({
        command: fileURLToPath(
          new URL("./graphql-server.mjs", import.meta.url),
        ),
        bunArgs: dev ? ["--watch"] : [],
        args: [
          ...(port === undefined ? [] : ["--port", String(port)]),
          "--org",
          orgPath,
        ],
      })
    const graphqlIndex = children.length
    const graphql = startGraphql(options.graphqlPort)
    const boundGraphqlPort =
      options.graphqlPort ?? (await waitForPort(".graphql-port.json", graphql))
    graphqlUrl = `http://localhost:${boundGraphqlPort}/graphql`
    env["GRAPHQL_ENDPOINT"] = graphqlUrl
    const graphqlReadiness: RequestInit = {
      method: "POST",
      headers: {
        authorization: `Bearer ${env["FRONTEND_JWT_TOKEN"]}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query: "query RuntimeReadiness { __typename }" }),
    }
    await waitForHttp(graphqlUrl, graphqlReadiness)

    writeFileSync(
      resolve(runtimeRoot, ".graphql-port.json"),
      JSON.stringify({ port: boundGraphqlPort }),
    )

    if (options.build) {
      const app = stageDashboardSource(runtimeRoot, "production")
      prepareDashboardInputs(app, env, "production")
      const build = spawn({
        command: dashboardNext(),
        args: ["build"],
        cwd: app,
        childEnv: dashboardEnvironment(env),
      })
      const result = await Promise.race(
        children.map(async (child) => ({ child, code: await child.exited })),
      )
      if (result.child !== build || result.code !== 0)
        throw new Error(
          "Dashboard build or supporting service failed; see output above",
        )
      await recordDashboardBuild(env)
      console.log(`Dashboard built in ${app}`)
      return 0
    }

    if (devApp) {
      prepareDashboardInputs(devApp, env, "development")
      const dashboard = spawn({
        command: dashboardNext(),
        args: [
          "dev",
          "--hostname",
          "127.0.0.1",
          ...(options.dashboardPort === undefined
            ? []
            : ["--port", String(dashboardPort)]),
        ],
        cwd: devApp,
        childEnv: dashboardEnvironment(
          {
            ...env,
            FRONTEND_BASE_URL: undefined,
            PF_LOCAL_FRONTEND_ORIGIN: undefined,
          },
          "development",
        ),
      })
      const port = await waitForPort(".frontend-port.json", dashboard, 600)
      if (port !== dashboardPort) {
        // The already-running GraphQL process inherited the provisional origin.
        // Set the real origin before re-importing and starting its replacement.
        graphql.kill("SIGTERM")
        await graphql.exited
        children.splice(graphqlIndex, 1)
        if (stopping) throw new Error("Local runtime stopped during startup")
        dashboardUrl = `http://localhost:${port}`
        env["FRONTEND_BASE_URL"] = dashboardUrl
        env["PF_LOCAL_FRONTEND_ORIGIN"] = dashboardUrl
        runCli(cli, ["import", orgPath], {
          ...env,
          PF_IMPORT_SKIP_MIGRATIONS: "1",
          PF_IMPORT_SKIP_FRONTEND_JWT: "1",
        })
        const restartedGraphql = startGraphql(boundGraphqlPort)
        await Promise.race([
          waitForHttp(graphqlUrl, graphqlReadiness),
          restartedGraphql.exited.then(() => {
            throw new Error("GraphQL server exited before readiness")
          }),
        ])
      }
      await Promise.race([
        waitForHttp(`${dashboardUrl}/_pf/health`),
        dashboard.exited.then(() => {
          throw new Error(
            "Dashboard development server exited before readiness",
          )
        }),
      ])
    }

    // The issuer and GraphQL endpoints are now known. Reject stale builds
    // before starting background work or watching for further imports.
    const serveDashboard = !dev && options.dashboard !== false
    if (serveDashboard) await assertDashboardBuild(env)

    const workerStateFile =
      env["PF_LOCAL_QUEUE_STATE_FILE"] ||
      resolve(runtimeRoot, ".queue-worker-state.json")
    env["PF_LOCAL_QUEUE_STATE_FILE"] = workerStateFile
    rmSync(workerStateFile, { force: true })
    const worker = spawn({
      command: fileURLToPath(
        new URL("./job-worker-supervisor.mjs", import.meta.url),
      ),
      args: [...(dev ? ["--watch-worker"] : []), "--org", orgPath],
    })
    await (async () => {
      for (let attempt = 0; attempt < 650; attempt += 1) {
        if (stopping || worker.exitCode !== null)
          throw new Error("Local queue supervisor exited before readiness")
        if (existsSync(workerStateFile)) {
          const state = Schema.decodeUnknownSync(
            Schema.Struct({ health: Schema.String }),
          )(JSON.parse(readFileSync(workerStateFile, "utf8")))
          if (state.health === "ready") return
          if (state.health === "failed")
            throw new Error(
              "Local queue supervision failed; see worker diagnostics",
            )
        }
        await Bun.sleep(100)
      }
      throw new Error("Timed out waiting for local queue worker readiness")
    })()
    spawn({
      command: cli,
      args: ["import", "--watch", "--watch-skip-initial", orgPath],
    })

    if (serveDashboard) {
      env["PORT"] = String(dashboardPort)
      env["HOSTNAME"] = "127.0.0.1"
      rmSync(resolve(runtimeRoot, ".frontend-port.json"), { force: true })
      const dashboard = spawn({
        command: dashboardNext(),
        args: [
          "start",
          "--port",
          String(dashboardPort),
          "--hostname",
          "127.0.0.1",
        ],
        cwd: dashboardDirectory(runtimeRoot),
        childEnv: dashboardEnvironment({
          ...env,
          PF_DASHBOARD_PUBLISH_PORT: "1",
        }),
      })
      await waitForPort(".frontend-port.json", dashboard)
      await waitForHttp(`${dashboardUrl}/_pf/health`)
    }

    console.log(
      options.dashboard === false
        ? "Process Focus local runtime services are ready"
        : `Process Focus local runtime is ready at ${dashboardUrl}`,
    )
    const runtimeExit = Promise.race(children.map((child) => child.exited))
    if (
      dev &&
      !stopping &&
      !options.noOpen &&
      !process.env["CI"] &&
      process.stdin.isTTY &&
      process.stdout.isTTY
    ) {
      try {
        const setup = spawn({
          command: resolve(dirname(cli), "dev-passkey-setup.mjs"),
          args: passkeyBrowserApps,
        })
        await Promise.race([runtimeExit, setup.exited])
      } catch {
        console.error("Could not start automatic passkey setup.")
      }
    }
    return await runtimeExit
  } finally {
    stop()
    const killTimer = setTimeout(() => {
      for (const child of children)
        if (child.exitCode === null) child.kill("SIGKILL")
    }, 5000)
    await Promise.all(children.map((child) => child.exited))
    clearTimeout(killTimer)
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
  }
}

if (import.meta.main) {
  try {
    const parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        org: { type: "string", short: "o" },
        "auth-port": { type: "string" },
        "graphql-port": { type: "string" },
        "dashboard-port": { type: "string" },
        "no-dashboard": { type: "boolean" },
        "no-open": { type: "boolean" },
        browser: { type: "string" },
        build: { type: "boolean" },
        dev: { type: "boolean" },
      },
      strict: true,
      allowPositionals: false,
    })
    const orgPath = parsed.values.org ?? process.env["PF_ORG"]
    if (!orgPath) throw new Error("--org is required (or set PF_ORG)")
    const port = (name: "auth-port" | "graphql-port" | "dashboard-port") => {
      const value =
        parsed.values[name] ??
        (name === "dashboard-port" && parsed.values.dev
          ? process.env["FRONTEND_PORT"] || process.env["PORT"] || undefined
          : undefined)
      if (value === undefined) return undefined
      const parsedPort = Number(value)
      if (
        !Number.isInteger(parsedPort) ||
        parsedPort < 1 ||
        parsedPort > 65535
      ) {
        throw new Error(`--${name} must be a valid port`)
      }
      return parsedPort
    }
    const authPort = port("auth-port")
    const graphqlPort = port("graphql-port")
    const dashboardPort = port("dashboard-port")
    process.exitCode = await startLocalRuntime({
      orgPath,
      ...(authPort === undefined ? {} : { authPort }),
      ...(graphqlPort === undefined ? {} : { graphqlPort }),
      ...(dashboardPort === undefined ? {} : { dashboardPort }),
      build: parsed.values.build === true,
      dev: parsed.values.dev === true,
      noOpen: parsed.values["no-open"] === true,
      ...(parsed.values.browser === undefined
        ? {}
        : { browser: parsed.values.browser }),
      dashboard: parsed.values["no-dashboard"] !== true,
    })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
