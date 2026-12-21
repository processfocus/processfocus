// For a trusted app that uses PF_RUNTIME_ROOT and gives its tests private stores.
// Run from the app root, before plain bun test. This is a diagnostic, not a sandbox.
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const outer = mkdtempSync(join(resolve(tmpdir()), "pf-suite-"))
try {
  // A test worker that silently inherits the test runner's initial root will
  // now write to this empty directory instead of the active pilot store.
  const suite = Bun.spawnSync({
    cmd: [process.execPath, "--no-env-file", "test"],
    env: { ...process.env, PF_RUNTIME_ROOT: outer },
    stdout: "inherit",
    stderr: "inherit",
  })
  if (readdirSync(outer).length) {
    throw Error(
      "The suite wrote under the inherited PF_RUNTIME_ROOT. Give tests a private store and pass its path to every child. See writes.md.",
    )
  }
  if (!suite.success) throw Error(`bun test failed (exit ${suite.exitCode}).`)
  console.log(
    "Tests passed. Nothing was left under the inherited PF_RUNTIME_ROOT.",
  )
} finally {
  rmSync(outer, { recursive: true, force: true })
}
