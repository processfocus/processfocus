import { mkdirSync, mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"
import { expect, it } from "bun:test"

const script = resolve(import.meta.dir, "../src/run-temp-org.ts")

it.each([
  { event: "child exit", signal: undefined, exitCode: 23 },
  { event: "SIGINT", signal: "SIGINT", exitCode: 130 },
  { event: "SIGTERM", signal: "SIGTERM", exitCode: 143 },
] as const)(
  "removes the temporary org on $event",
  async ({ signal, exitCode }) => {
    const workspace = mkdtempSync(join(tmpdir(), "run-temp-org-test-"))
    const tempRoot = join(workspace, "tmp")
    mkdirSync(join(workspace, "org"))
    const wrapper = Bun.spawn({
      cmd: [
        process.execPath,
        script,
        "org",
        "--copy",
        "--",
        process.execPath,
        "-e",
        signal
          ? `process.once("${signal}", () => setTimeout(() => {
               require("node:fs").accessSync(process.env.PF_ORG)
               console.log("child stopped")
               process.exit(0)
             }, 50))
             console.log("ready")
             setTimeout(() => {}, 3000)`
          : `process.exit(23)`,
      ],
      env: {
        ...process.env,
        NX_WORKSPACE_ROOT: workspace,
        PF_TEMP_ORG_ROOT: tempRoot,
      },
      stdout: "pipe",
      stderr: "inherit",
    })
    const output = wrapper.stdout.getReader()
    try {
      if (signal) {
        expect((await output.read()).done).toBe(false)
        expect(readdirSync(tempRoot)).toHaveLength(1)
        wrapper.kill(signal)
      }
      const status = await wrapper.exited
      expect(readdirSync(tempRoot)).toEqual([])
      expect(status).toBe(exitCode)
      if (signal) {
        expect(new TextDecoder().decode((await output.read()).value)).toContain(
          "child stopped",
        )
      }
    } finally {
      wrapper.kill("SIGKILL")
      await wrapper.exited
      await output.cancel()
      cleanupTempPathSync(workspace)
    }
  },
)
