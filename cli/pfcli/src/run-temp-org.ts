#!/usr/bin/env bun

import { spawn } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { constants, tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { Effect } from "effect"
import { runBuild } from "./commands/build"
import { runImport } from "./commands/import"

const workspaceRoot =
  process.env["NX_WORKSPACE_ROOT"] ?? resolve(import.meta.dir, "..", "..", "..")

const portFiles = [
  ".auth-port.json",
  ".graphql-port.json",
  ".frontend-port.json",
]

const usage = `Usage:
  bun cli/pfcli/src/run-temp-org.ts <org-path> --copy [-- <command> [args...]]
  bun cli/pfcli/src/run-temp-org.ts <org-path> --build [-- <command> [args...]]
  bun cli/pfcli/src/run-temp-org.ts <org-path> --import [-- <command> [args...]]
`

const runWithNodeContext = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.runPromise(
    effect.pipe(Effect.provide(NodeServices.layer)) as Effect.Effect<A, E>,
  )

const parseArgs = (argv: string[]) => {
  const commandSeparatorIndex = argv.indexOf("--")
  const commandArgs =
    commandSeparatorIndex === -1 ? [] : argv.slice(commandSeparatorIndex + 1)
  const args =
    commandSeparatorIndex === -1 ? argv : argv.slice(0, commandSeparatorIndex)

  const orgPath = args[0]
  const mode =
    args[1] === "--copy"
      ? "copy"
      : args[1] === "--build"
        ? "build"
        : args[1] === "--import"
          ? "import"
          : undefined

  if (!orgPath || !mode || args.length !== 2) {
    throw new Error(usage)
  }

  return { orgPath, mode, commandArgs }
}

const main = async () => {
  const { orgPath, mode, commandArgs } = parseArgs(Bun.argv.slice(2))
  const sourceOrgPath = resolve(workspaceRoot, orgPath)
  const tempRoot = resolve(process.env["PF_TEMP_ORG_ROOT"] ?? tmpdir())
  mkdirSync(tempRoot, { recursive: true })
  const tempOrgPath = mkdtempSync(
    join(tempRoot, `pf-temp-org-${basename(orgPath)}-`),
  )
  const originalCwd = process.cwd()
  const originalPfOrg = process.env["PF_ORG"]
  let child: ReturnType<typeof spawn> | undefined
  let signalExitCode: number | undefined
  let killTimeout: ReturnType<typeof setTimeout> | undefined

  const cleanup = () => {
    try {
      rmSync(tempOrgPath, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      })
    } catch (error) {
      console.error(`Could not remove temporary org at ${tempOrgPath}:`, error)
      process.exitCode ||= 1
    }
  }

  const stop = (signal: NodeJS.Signals) => {
    if (signalExitCode !== undefined) return
    signalExitCode = 128 + constants.signals[signal]
    if (!child) process.exit(signalExitCode)

    const runningChild = child
    runningChild.kill(signal)
    // Leave time for removal before Playwright's five-second kill deadline.
    killTimeout = setTimeout(() => runningChild.kill("SIGKILL"), 4_000)
  }

  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)
  process.once("exit", cleanup)

  try {
    cpSync(sourceOrgPath, tempOrgPath, { recursive: true })
    if (mode === "copy") {
      rmSync(resolve(tempOrgPath, "db"), { recursive: true, force: true })
    }
    for (const portFile of portFiles) {
      rmSync(resolve(workspaceRoot, portFile), { force: true })
    }
    process.env["PF_ORG"] = tempOrgPath
    process.chdir(workspaceRoot)

    if (mode === "copy") {
      // The child command is responsible for any build/import bootstrap.
    } else if (mode === "build") {
      await runWithNodeContext(runBuild(tempOrgPath, "dist", "local"))
    } else {
      rmSync(resolve(tempOrgPath, "db"), { recursive: true, force: true })
      await runWithNodeContext(runImport(tempOrgPath))
    }

    if (commandArgs.length === 0) {
      return
    }

    const [command, ...commandRestArgs] = commandArgs
    if (!command) {
      return
    }

    const runningChild = spawn(command, commandRestArgs, {
      cwd: workspaceRoot,
      env: {
        ...process.env,
        PF_ORG: tempOrgPath,
        PF_TEMP_ORG_NODE_MODULES: resolve(workspaceRoot, "node_modules"),
      },
      stdio: "inherit",
    })
    child = runningChild

    const status = await new Promise<number | null>((resolve, reject) => {
      runningChild.once("exit", resolve)
      runningChild.once("error", reject)
    })
    process.exitCode = signalExitCode ?? status ?? 1
  } finally {
    clearTimeout(killTimeout)
    process.chdir(originalCwd)
    if (originalPfOrg === undefined) {
      delete process.env["PF_ORG"]
    } else {
      process.env["PF_ORG"] = originalPfOrg
    }
    cleanup()
    process.off("exit", cleanup)
    process.off("SIGINT", stop)
    process.off("SIGTERM", stop)
  }
}

await main()
