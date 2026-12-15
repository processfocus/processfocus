import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { cleanupTempPath } from "../../../scripts/test-temp.mjs"
import { LocalRuntime, type Server } from "./local-runtime"
import { expect, it } from "bun:test"

it("reports a crashed GraphQL child and isolates all its retries, including crashes during restart", async () => {
  const files = new Set<string>()
  const cancellation = new AbortController()
  const runtime = new LocalRuntime(
    (error) => cancellation.abort(error),
    () => null,
  )
  let child: Server | undefined
  const server = () => {
    if (!child) throw new Error("missing GraphQL child")
    return child
  }
  let crashOnRestart = false
  const start = async (database: string) => {
    files.add(database)
    const proc = spawn("sh", [
      "-c",
      `
      ulimit -c 0
      trap 'exit 143' TERM
      echo $$ >> "$1"
      echo "old noise" >&2
      printf '%40s' '' | tr ' ' '\\n' >&2
      echo "Authorization: Bearer private-value" >&2
      echo "$GOOGLE_CLIENT_SECRET" >&2
      echo "$PF_ANALYTICS_IDENTITY_KEY" >&2
      echo "apiKey=another-value" >&2
      echo "WAL panic" >&2
      echo ready
      read -r command
    `,
      "graphql-server",
      database,
    ])
    child = {
      proc,
      name: "graphql-server",
      restart: async () => {
        await start(database)
        if (crashOnRestart) await crash()
      },
    }
    runtime.monitor(child)
    await once(proc.stdout, "data")
  }
  const crash = async () => {
    const exited = once(server().proc, "exit")
    server().proc.kill("SIGKILL")
    await exited
  }
  const before = (pickle: string) =>
    runtime.before(pickle, () => runtime.stop(server()), start)
  const originalSecret = process.env["GOOGLE_CLIENT_SECRET"]
  const originalKey = process.env["PF_ANALYTICS_IDENTITY_KEY"]
  process.env["GOOGLE_CLIENT_SECRET"] = "unlabeled-value"
  process.env["PF_ANALYTICS_IDENTITY_KEY"] = "analytics-value"
  try {
    await runtime.start(start)
    await before("scenario")
    const [original] = files
    if (!original) throw new Error("missing initial database")
    const first = await readFile(original, "utf8")
    await runtime.restart([server()])
    const restarted = await readFile(original, "utf8")
    expect(restarted.split("\n").filter(Boolean)).toHaveLength(2)
    expect(restarted).toStartWith(first)
    await crash()
    expect(() => runtime.check()).toThrow(
      /graphql-server.*SIGKILL[\s\S]*WAL panic/,
    )
    expect(cancellation.signal.reason.message).not.toMatch(
      /private-value|unlabeled-value|analytics-value|another-value|old noise/,
    )
    await before("scenario")
    runtime.check()
    expect([...files]).toHaveLength(2)
    expect(await readFile(original, "utf8")).toBe(restarted)
    await before("scenario")
    expect([...files]).toHaveLength(3)
    await before("another")
    expect([...files]).toHaveLength(3)
    crashOnRestart = true
    await expect(runtime.restart([server()])).rejects.toThrow(/SIGKILL/)
    await before("another")
    runtime.check()
    expect([...files]).toHaveLength(4)
  } finally {
    if (originalSecret === undefined) delete process.env["GOOGLE_CLIENT_SECRET"]
    else process.env["GOOGLE_CLIENT_SECRET"] = originalSecret
    if (originalKey === undefined)
      delete process.env["PF_ANALYTICS_IDENTITY_KEY"]
    else process.env["PF_ANALYTICS_IDENTITY_KEY"] = originalKey
    if (child) await runtime.stop(child)
    await Promise.all([...files].map((path) => cleanupTempPath(path)))
  }
})
