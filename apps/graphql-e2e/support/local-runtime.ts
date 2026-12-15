import { type ChildProcess, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface Server {
  proc: ChildProcess
  name: string
  port?: number
  restart: () => Promise<void>
}

export const databaseSuffixes = ["", "-wal", "-shm", "-tshm", "-twal"]

const diskUsage = (org: string | null, database: string) => {
  const df = spawnSync("df", ["-h", "/tmp"], { encoding: "utf8" })
  const du = spawnSync(
    "du",
    [
      "-sh",
      ...(org ? [org] : []),
      ...databaseSuffixes.map((s) => database + s),
    ],
    { encoding: "utf8" },
  )
  return [df.stdout || df.stderr, du.stdout || du.stderr].join("")
}

const credential =
  /authorization|bearer|cookie|password|secret|token|(?:api|private|access|identity)[_-]?key|basic_auth/i

// A child can print a credential without its label. Capture the values when
// it starts, before a replacement runtime changes the worker environment.
const credentialValues = () => {
  const values = new Set<string>()
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || !credential.test(name)) continue
    values.add(JSON.stringify(value).slice(1, -1))
    for (const line of value.split(/\r?\n/)) {
      if (line.trim()) values.add(line.trim())
    }
  }
  return [...values]
}

// One per Cucumber worker. A retry gets a new World but retains this supervisor.
export class LocalRuntime {
  private crash?: Error
  private retryPickle?: string
  private readonly stopping = new WeakSet<ChildProcess>()
  private database = ""
  private currentPickle = ""

  constructor(
    private readonly onCrash: (error: Error) => void,
    private readonly org: () => string | null,
  ) {}

  check() {
    if (this.crash) throw this.crash
  }

  async start(setup: (database: string) => Promise<void>) {
    this.database = join(tmpdir(), `test-e2e-${randomUUID()}.db`)
    await setup(this.database)
    this.check()
  }

  async before(
    pickle: string,
    dispose: () => Promise<void>,
    setup: (database: string) => Promise<void>,
  ) {
    const fresh = this.crash || this.retryPickle === pickle
    this.currentPickle = pickle
    if (this.retryPickle !== pickle) delete this.retryPickle
    if (!fresh) return
    console.warn("[e2e] Recreating local runtime after crash")
    await dispose()
    delete this.crash
    try {
      await this.start(setup)
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown): never {
    this.crash ??= error instanceof Error ? error : new Error(String(error))
    this.retryPickle = this.currentPickle
    throw this.crash
  }

  monitor({ proc, name }: Server) {
    const secrets = credentialValues()
    let tail = ""
    proc.stderr?.setEncoding("utf8").on("data", (text: string) => {
      tail = (tail + text).slice(-16385)
    })
    proc.once("exit", (code, signal) => {
      // Next handles SIGTERM and exits with 128 + SIGTERM instead of a signal.
      if (
        this.stopping.has(proc) &&
        (signal === "SIGTERM" ||
          signal === "SIGKILL" ||
          code === 0 ||
          code === 143)
      )
        return
      // Drop a truncated first line: its credential label may have been lost.
      const lines = tail.trimEnd().split("\n")
      if (tail.length > 16384) lines.shift()
      const redacted = lines
        .slice(-40)
        .map((line) =>
          credential.test(line) ||
          /https?:\/\/\S*[?#]|eyJ[\w-]+\./i.test(line) ||
          secrets.some((value) => line.includes(value))
            ? "[redacted]"
            : line,
        )
        .join("\n")
      const error = new Error(
        `[e2e] ${name} exited unexpectedly (code=${code}, signal=${signal ?? "none"})\n${redacted}`,
      )
      this.crash ??= error
      this.retryPickle = this.currentPickle
      this.onCrash(this.crash)
      console.warn(error.message, "\n", diskUsage(this.org(), this.database))
    })
  }

  async stop({ proc }: Server) {
    if (!proc.pid || proc.exitCode !== null || proc.signalCode !== null) return
    this.stopping.add(proc)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => proc.kill("SIGKILL"), 10_000)
      proc.once("exit", () => {
        clearTimeout(timer)
        resolve()
      })
      proc.kill("SIGTERM")
    })
  }

  async restart(servers: Server[]) {
    this.check()
    try {
      for (const server of servers) await this.stop(server)
      for (const server of [...servers].reverse()) {
        this.check()
        await server.restart()
      }
      this.check()
    } catch (error) {
      this.fail(error)
    }
  }
}
