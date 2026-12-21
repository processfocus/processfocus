import { createHash } from "node:crypto"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"
import {
  type SyncDatabaseOpts,
  runDownloadDb,
} from "../src/commands/db/download"
import {
  getFailureMessage,
  runPfcliInProcess,
  useSerializedTestState,
} from "./test-helpers"
import { Database } from "bun:sqlite"
import { afterEach, describe, expect, it } from "bun:test"

useSerializedTestState()

const createCredentialsFile = (baseDir: string, baseUrl: string) => {
  const credentialsPath = join(baseDir, "credentials.json")
  writeFileSync(
    credentialsPath,
    JSON.stringify(
      {
        version: 1,
        baseUrl,
        accessToken: "test-token",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        loginAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  )
  return credentialsPath
}

const graphqlResponse = (data: unknown) =>
  new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })

const SQLITE_ENGINE: "libsql" = "libsql"
const databaseDownloadSession = {
  databaseUrl: "libsql://download-db.example.turso.io?authToken=url-secret",
  authToken: "session-secret-token",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  databaseName: "download-db",
  engine: SQLITE_ENGINE,
  target: {
    projectNumber: "0000-0000-0001",
    environmentName: "dev",
    stageName: "dev",
    databaseName: "download-db",
    tursoOrganization: "pf-test",
  },
}

const unexpectedGraphqlOperation = (query: string): never => {
  throw new Error(`Unexpected GraphQL operation: ${query}`)
}

interface GraphqlBody {
  readonly query: string
  readonly variables: Record<string, unknown>
}

const createGraphqlFetch = (
  handler: (body: GraphqlBody) => Response,
): typeof fetch =>
  (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as GraphqlBody

    if (body.query.includes("listProjectEnvironments")) {
      return graphqlResponse({
        listProjectEnvironments: { items: [{ environmentName: "dev" }] },
      })
    }

    return handler(body)
  }) as typeof fetch

describe("pfcli db download", () => {
  const tempPaths: string[] = []
  const originalCredPath = process.env["PFCLI_CREDENTIALS_PATH"]
  const originalCwd = process.cwd()
  const originalLog = console.log
  const originalError = console.error
  const originalFetch = globalThis.fetch

  afterEach(() => {
    process.chdir(originalCwd)
    console.log = originalLog
    console.error = originalError
    globalThis.fetch = originalFetch

    for (const p of tempPaths) {
      cleanupTempPathSync(p)
    }
    tempPaths.length = 0

    if (originalCredPath === undefined) {
      delete process.env["PFCLI_CREDENTIALS_PATH"]
    } else {
      process.env["PFCLI_CREDENTIALS_PATH"] = originalCredPath
    }
  })

  it("shows a clear error when required download options are missing", async () => {
    const result = await runPfcliInProcess(["db", "download"])

    expect(result.status).not.toBe(0)
    const output = result.output
    expect(output).toContain("Missing required download option(s)")
    expect(output).toContain("--project")
    expect(output).toContain("--env")
  })

  it("does not echo Backend errors or fall back to raw transfer when a masked request fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfcli-masked-"))
    tempPaths.push(dir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      dir,
      "https://console.example.test",
    )
    const requests: string[] = []
    globalThis.fetch = createGraphqlFetch(({ query }) => {
      requests.push(query)
      return Response.json({
        errors: [
          {
            message:
              "source-value https://store.example.test/?signature=secret",
          },
        ],
      })
    })
    const result = await runPfcliInProcess([
      "db",
      "download",
      "--masked",
      "--project",
      "1234-5678-9001",
      "--env",
      "prd",
      "--output",
      join(dir, "absent", "backup.sqlite"),
    ])
    expect(result.status).not.toBe(0)
    expect(result.output).toContain("Masked download request failed")
    expect(result.output).not.toMatch(/source-value|store.example.test|secret/)
    expect(requests.join(" ")).toContain("requestMaskedDatabaseDownload")
    expect(requests.join(" ")).not.toContain("createDatabaseDownloadSession")
    expect(existsSync(join(dir, "absent"))).toBe(false)
  })

  const persistedProjectId = "prj-manual-0000-0000-0002"

  it("reports an unavailable masked download for a persisted project ID", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pfcli-masked-"))
    tempPaths.push(dir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      dir,
      "https://console.example.test",
    )
    const requestId = crypto.randomUUID()
    globalThis.fetch = createGraphqlFetch(() =>
      graphqlResponse({
        requestMaskedDatabaseDownload: {
          requestId,
          outcome: "UNAVAILABLE",
          unsupported: false,
          target: {
            projectId: persistedProjectId,
            environmentId: `env-${"B".repeat(26)}`,
          },
          source: null,
          artifact: null,
        },
      }),
    )
    const result = await runPfcliInProcess([
      "db",
      "download",
      "--masked",
      "--project",
      "0000-0000-0002",
      "--env",
      "dev",
    ])
    expect(result.status).not.toBe(0)
    expect(result.output).toContain(requestId)
    expect(result.output).toContain("download unavailable")
    expect(result.output).not.toContain("login")
  })

  it.each([
    "persisted project",
    "persisted project mismatch",
    "interrupted",
    "digest",
    "validation",
    "expired",
    "environment",
    "environment by ID",
    "wrong prefix",
  ])(
    "verifies masked transfers before replacing output: %s",
    async (reason) => {
      const dir = mkdtempSync(join(tmpdir(), "pfcli-masked-"))
      tempPaths.push(dir)
      process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
        dir,
        "https://console.example.test",
      )
      const output = join(dir, "original.sqlite")
      writeFileSync(output, "original")
      using db = new Database()
      db.exec(
        "CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(parent_id REFERENCES parent(id))",
      )
      if (reason === "validation")
        db.exec("PRAGMA foreign_keys=OFF; INSERT INTO child VALUES(1)")
      const bytes = db.serialize()
      const digest =
        reason === "digest"
          ? "0".repeat(64)
          : createHash("sha256").update(bytes).digest("hex")
      const requestId = crypto.randomUUID()
      const persisted = reason.startsWith("persisted")
      const projectNumber =
        reason === "persisted project mismatch"
          ? "0000-0000-0003"
          : "0000-0000-0002"
      const env = reason.startsWith("environment") ? "dev" : "prd"
      const url = `https://store.example.test/${reason === "wrong prefix" ? "other" : "masked-downloads"}/verified/${projectNumber}/${env}/${"c".repeat(64)}/${requestId}.sqlite?signature=secret`
      let retrieved = false
      const backend = createGraphqlFetch(() =>
        graphqlResponse({
          requestMaskedDatabaseDownload: {
            requestId,
            outcome: "RELEASED",
            unsupported: false,
            target: {
              projectId: persisted
                ? persistedProjectId
                : `prj-${"A".repeat(26)}`,
              environmentId: `env-${"B".repeat(26)}`,
            },
            source: {
              policyRevision: "a".repeat(64),
              sourceTime: "2026-01-01T00:00:00.000Z",
            },
            artifact: {
              projectNumber,
              environmentName: "prd",
              url,
              digest,
              expiresAt: Date.now() + (reason === "expired" ? -1 : 60000),
            },
          },
        }),
      )
      globalThis.fetch = Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
          if (String(input) !== url) return backend(input, init)
          retrieved = true
          if (reason === "interrupted")
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(bytes.subarray(0, 64))
                },
                pull(controller) {
                  controller.error(new Error(url))
                },
              }),
            )
          return new Response(bytes)
        },
        { preconnect: originalFetch.preconnect },
      )
      const result = await runPfcliInProcess([
        "db",
        "download",
        "--masked",
        "--project",
        "0000-0000-0002",
        "--env",
        reason === "environment by ID" ? `env-${"B".repeat(26)}` : "prd",
        "--output",
        output,
      ])
      expect(result.output).not.toMatch(/store.example.test|secret|test-token/)
      if (reason === "persisted project") {
        expect(result.status).toBe(0)
        expect(result.output).toContain(requestId)
        expect(readFileSync(output).equals(bytes)).toBe(true)
        return
      }
      if (reason === "persisted project mismatch")
        expect(result.output).toContain("Masked transfer failed")
      expect(result.status).not.toBe(0)
      expect(retrieved).toBe(
        !persisted &&
          reason !== "wrong prefix" &&
          reason !== "expired" &&
          !reason.startsWith("environment"),
      )
      if (reason === "validation")
        expect(result.output).toContain("foreign_key_check")
      expect(readFileSync(output, "utf8")).toBe("original")
      expect(readdirSync(dir).sort()).toEqual([
        "credentials.json",
        "original.sqlite",
      ])
    },
  )

  it("pulls a database download session into the requested Turso Sync path", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-"))
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")
    const logs: string[] = []
    const syncEvents: string[] = []
    let syncOptions: SyncDatabaseOpts | undefined
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "))
    }

    const fetchImpl = createGraphqlFetch((body) => {
      expect(body.query).not.toContain("startOperationsDownloadDb")
      expect(body.query).not.toContain("databaseDownloadFileId")
      expect(body.query).not.toContain("requestDatabaseDownloadUrl")
      expect(body.query).not.toContain("deleteFile")

      if (body.query.includes("createDatabaseDownloadSession")) {
        expect(body.variables).toEqual({
          projectId: "0000-0000-0001",
          environmentId: "dev",
        })
        return graphqlResponse({
          createDatabaseDownloadSession: databaseDownloadSession,
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const connectSyncDatabase = async (opts: SyncDatabaseOpts) => {
      syncOptions = opts
      return {
        checkpoint: async () => undefined,
        pull: async () => {
          syncEvents.push("pull")
          writeFileSync(opts.path, "synced-bytes")
          return true
        },
        close: async () => {
          syncEvents.push("close")
        },
      }
    }

    const result = await Effect.runPromise(
      runDownloadDb("0000-0000-0001", "dev", outputPath, {
        connectSyncDatabase,
        fetch: fetchImpl,
      }),
    )

    expect(result).toBe(outputPath)
    expect(readFileSync(outputPath, "utf8")).toBe("synced-bytes")
    expect(syncOptions?.path).not.toBe(outputPath)
    expect(syncOptions?.url).toBe(databaseDownloadSession.databaseUrl)
    expect(syncOptions?.authToken).toBe(databaseDownloadSession.authToken)
    expect(syncOptions?.fetch).toBe(fetchImpl)
    expect(syncEvents).toEqual(["pull", "close"])
    const logOutput = logs.join("\n")
    expect(logs).toEqual([
      `Downloading download-db (dev)...`,
      `Saved to ${outputPath}`,
    ])
    expect(logOutput).not.toContain('{"message"')
    expect(logOutput).not.toContain("session-secret-token")
    expect(logOutput).not.toContain("authToken=url-secret")
    expect(logOutput).not.toContain("url-secret")
    expect(logOutput).not.toContain(databaseDownloadSession.databaseUrl)
  })

  it("uses the TursoDB materializer selected by authoritative session metadata", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-mvcc-"))
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")
    let connectCalls = 0
    let materializeCalls = 0

    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        expect(body.query).toContain("engine")
        return graphqlResponse({
          createDatabaseDownloadSession: {
            ...databaseDownloadSession,
            databaseUrl: "libsql://download-db.example.turso.io/",
            engine: "tursodb",
          },
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const result = await Effect.runPromise(
      runDownloadDb("0000-0000-0001", "dev", outputPath, {
        connectSyncDatabase: async () => {
          connectCalls += 1
          throw new Error("sync state must not be opened")
        },
        fetch: fetchImpl,
        materializeTursoDbDownload: (input) =>
          Effect.sync(() => {
            materializeCalls += 1
            expect(input.sourceUrl).toBe(
              "libsql://download-db.example.turso.io/",
            )
            expect(input.authToken).toBe("session-secret-token")
            expect(input.outputPath).toBe(outputPath)
            expect(input.fetch).toBe(fetchImpl)
            writeFileSync(input.outputPath, "materialized-sqlite")
          }),
      }),
    )

    expect(result).toBe(outputPath)
    expect(readFileSync(outputPath, "utf8")).toBe("materialized-sqlite")
    expect(connectCalls).toBe(0)
    expect(materializeCalls).toBe(1)
  })

  it("uses a default filename with project, environment, and timestamp", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-default-"))
    tempPaths.push(testDir)
    process.chdir(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    let syncPath: string | undefined

    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        return graphqlResponse({
          createDatabaseDownloadSession: {
            ...databaseDownloadSession,
            target: {
              ...databaseDownloadSession.target,
              projectNumber: "project 123",
            },
          },
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const outputPath = await Effect.runPromise(
      runDownloadDb("project 123", "dev", undefined, {
        connectSyncDatabase: async (opts) => {
          syncPath = opts.path
          return {
            checkpoint: async () => undefined,
            pull: async () => {
              writeFileSync(opts.path, "synced-bytes")
              return true
            },
            close: async () => undefined,
          }
        },
        fetch: fetchImpl,
        now: () => new Date("2026-05-18T12:34:56.000Z"),
      }),
    )

    expect(outputPath).toBe(
      join(testDir, "pfcli-db-project-123-dev-2026-05-18T12-34-56-000Z.sqlite"),
    )
    expect(syncPath).not.toBe(outputPath)
    expect(readFileSync(outputPath, "utf8")).toBe("synced-bytes")
  })

  it("surfaces Turso Sync pull failures without leaking credentials", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-fail-"))
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")

    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        return graphqlResponse({
          createDatabaseDownloadSession: databaseDownloadSession,
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const result = await Effect.runPromiseExit(
      runDownloadDb("0000-0000-0001", "dev", outputPath, {
        connectSyncDatabase: async () => ({
          checkpoint: async () => undefined,
          pull: async () => {
            throw new Error(
              "remote rejected local sync state for libsql://download-db.example.turso.io?authToken=url-secret",
            )
          },
          close: async () => undefined,
        }),
        fetch: fetchImpl,
      }),
    )

    expect(result._tag).toBe("Failure")
    expect(getFailureMessage(result)).toBe("Database sync pull failed")
    expect(getFailureMessage(result)).not.toContain("session-secret-token")
    expect(getFailureMessage(result)).not.toContain("authToken=url-secret")
    expect(existsSync(outputPath)).toBe(false)
  })

  it("times out stalled Turso Sync pulls and closes sync state", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-timeout-"))
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")
    const syncEvents: string[] = []

    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        return graphqlResponse({
          createDatabaseDownloadSession: databaseDownloadSession,
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const result = await Effect.runPromiseExit(
      runDownloadDb("0000-0000-0001", "dev", outputPath, {
        connectSyncDatabase: async () => ({
          checkpoint: async () => undefined,
          pull: async () => {
            syncEvents.push("pull")
            return await new Promise<boolean>(() => undefined)
          },
          close: async () => {
            syncEvents.push("close")
          },
        }),
        fetch: fetchImpl,
        syncPullTimeoutMs: 1,
      }),
    )

    expect(result._tag).toBe("Failure")
    expect(getFailureMessage(result)).toBe("Database sync pull timed out")
    expect(syncEvents).toEqual(["pull", "close"])
  })

  it("surfaces sync state open failures", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-open-fail-"))
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")

    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        return graphqlResponse({
          createDatabaseDownloadSession: databaseDownloadSession,
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const result = await Effect.runPromiseExit(
      runDownloadDb("0000-0000-0001", "dev", outputPath, {
        connectSyncDatabase: async () => {
          throw new Error("open failed")
        },
        fetch: fetchImpl,
      }),
    )

    expect(result._tag).toBe("Failure")
    expect(getFailureMessage(result)).toBe(
      "Failed to open local database sync state",
    )
  })

  it("fails when sync completes without creating the output file", async () => {
    const testDir = mkdtempSync(
      join(tmpdir(), "pfcli-db-download-missing-file-"),
    )
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")

    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        return graphqlResponse({
          createDatabaseDownloadSession: databaseDownloadSession,
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const result = await Effect.runPromiseExit(
      runDownloadDb("0000-0000-0001", "dev", outputPath, {
        connectSyncDatabase: async () => ({
          checkpoint: async () => undefined,
          pull: async () => false,
          close: async () => undefined,
        }),
        fetch: fetchImpl,
      }),
    )

    expect(result._tag).toBe("Failure")
    expect(getFailureMessage(result)).toBe(
      "Database sync completed without creating output file",
    )
  })

  it("warns without failing when closing sync state fails", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-close-fail-"))
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")
    const warnings: string[] = []
    console.error = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "))
    }

    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        return graphqlResponse({
          createDatabaseDownloadSession: databaseDownloadSession,
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    const result = await Effect.runPromise(
      runDownloadDb("0000-0000-0001", "dev", outputPath, {
        connectSyncDatabase: async (opts) => ({
          checkpoint: async () => undefined,
          pull: async () => {
            writeFileSync(opts.path, "synced-bytes")
            return true
          },
          close: async () => {
            throw new Error("close failed")
          },
        }),
        fetch: fetchImpl,
      }),
    )

    expect(result).toBe(outputPath)
    expect(readFileSync(outputPath, "utf8")).toBe("synced-bytes")
    expect(warnings.join("\n")).toContain(
      "Warning: Failed to close local database sync state",
    )
  })

  it("takes a fresh sync snapshot on every invocation and preserves it on failure", async () => {
    const testDir = mkdtempSync(join(tmpdir(), "pfcli-db-download-exists-"))
    tempPaths.push(testDir)
    process.env["PFCLI_CREDENTIALS_PATH"] = createCredentialsFile(
      testDir,
      "https://console.example.test",
    )
    const outputPath = join(testDir, "backup.sqlite")
    writeFileSync(outputPath, "existing-sync-state")
    const fetchImpl = createGraphqlFetch((body) => {
      if (body.query.includes("createDatabaseDownloadSession")) {
        return graphqlResponse({
          createDatabaseDownloadSession: {
            ...databaseDownloadSession,
            databaseUrl: "https://download-db.example.turso.io",
          },
        })
      }

      return unexpectedGraphqlOperation(body.query)
    })
    globalThis.fetch = fetchImpl

    using remote = new Database()
    remote.exec(
      "CREATE TABLE records (value TEXT); INSERT INTO records VALUES ('first')",
    )
    const bootstrap = remote.serialize()
    let failPull = false
    // Turso Sync v1 /pull-updates: length-delimited PullUpdatesRespProtoBody
    // (one-byte revision, two raw pages) followed by zero-based PageData
    // messages. Bootstrap at revision 1 and deliver later commits via pull.
    const servePages: typeof fetch = Object.assign(
      async (_url: string | URL | Request, init?: RequestInit) => {
        const initial =
          init?.body instanceof Uint8Array && init.body.length === 0
        if (!initial && failPull) return new Response(null, { status: 503 })
        const pages = initial ? bootstrap : remote.serialize()
        expect(pages.length).toBe(8192)
        const header = Buffer.from([7, 10, 1, initial ? 49 : 50, 16, 2, 26, 0])
        const frames: Uint8Array[] = [header]
        for (let id = 0; id < 2; id++) {
          // Varints 4101 (message length) and 4096 (page length).
          frames.push(
            Buffer.from([0x85, 0x20, 8, id, 18, 0x80, 0x20]),
            pages.subarray(id * 4096, (id + 1) * 4096),
          )
        }
        return new Response(Buffer.concat(frames))
      },
      { preconnect: originalFetch.preconnect },
    )
    const download = () =>
      Effect.runPromise(
        runDownloadDb("0000-0000-0001", "dev", outputPath, {
          fetch: servePages,
        }),
      )
    const records = () => {
      using copy = new Database(outputPath, { readonly: true })
      return copy.query("SELECT value FROM records ORDER BY rowid").values()
    }
    await download()
    expect(records()).toEqual([["first"]])
    remote.exec("BEGIN; INSERT INTO records VALUES ('second'); COMMIT")
    await download()
    expect(records()).toEqual([["first"], ["second"]])
    failPull = true
    await expect(download()).rejects.toThrow("Database sync pull failed")
    expect(records()).toEqual([["first"], ["second"]])
    const journal = `${outputPath}-journal`
    writeFileSync(journal, "pending recovery")
    await expect(download()).rejects.toThrow(journal)
    expect(readFileSync(journal, "utf8")).toBe("pending recovery")
  })
})
