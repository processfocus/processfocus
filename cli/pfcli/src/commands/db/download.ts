import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { Console, Duration, Effect, Schema } from "effect"
import { CliError } from "../../errors"
import { acquireAccessToken } from "../../utils/credentials"
import {
  graphqlRequest,
  graphqlRequestWithCredentials,
  readCredentialsOrFail,
  resolveGraphqlEndpoint,
} from "../../utils/graphql-client"
import { ensureKnownEnvironmentName } from "../../utils/remote-name-validation"
import { withTransferDeadline } from "./transfer-deadline"
import {
  materializeTursoDbDownload,
  validateTursoDbDownloadArtifact,
} from "./tursodb-download"

const CREATE_DATABASE_DOWNLOAD_SESSION_MUTATION = `
  mutation CreateDatabaseDownloadSession($projectId: String!, $environmentId: String!) {
    createDatabaseDownloadSession(projectId: $projectId, environmentId: $environmentId) {
      databaseUrl
      authToken
      expiresAt
      databaseName
      engine
      target {
        stageName
      }
    }
  }
`

const DOWNLOAD_WAIT_TIMEOUT_MS = 15 * 60 * 1000
interface CreateDatabaseDownloadSessionResponse {
  readonly createDatabaseDownloadSession: {
    readonly databaseUrl: string
    readonly authToken: string
    readonly expiresAt: string
    readonly databaseName: string
    readonly engine: "libsql" | "tursodb"
    readonly target: {
      readonly stageName: string
    }
  }
}

interface SyncDatabase {
  readonly checkpoint: () => Promise<void>
  readonly pull: () => Promise<boolean>
  readonly close: () => Promise<void>
}

export interface SyncDatabaseOpts {
  readonly path: string
  readonly url: string
  readonly authToken: string
  readonly clientName: string
  readonly fetch: typeof fetch
}

type ConnectSyncDatabase = (opts: SyncDatabaseOpts) => Promise<SyncDatabase>

interface RunDownloadDbDependencies {
  readonly connectSyncDatabase?: ConnectSyncDatabase
  readonly fetch?: typeof fetch
  readonly now?: () => Date
  readonly syncPullTimeoutMs?: number
  readonly tursoDbDownloadTimeoutMs?: number
  readonly materializeTursoDbDownload?: typeof materializeTursoDbDownload
}

const sanitizeFilenamePart = (value: string): string =>
  value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "target"

const formatTimestampForFilename = (date: Date): string =>
  date.toISOString().replace(/[:.]/g, "-")

const defaultDownloadOutputPath = (
  projectId: string,
  environmentId: string,
  now = new Date(),
): string =>
  `pfcli-db-${sanitizeFilenamePart(projectId)}-${sanitizeFilenamePart(
    environmentId,
  )}-${formatTimestampForFilename(now)}.sqlite`

// A stale journal can change the replacement on its first open.
const checkDestinationJournals = (output: string) =>
  Effect.gen(function* () {
    const journal = ["-wal", "-shm", "-journal"]
      .map((suffix) => output + suffix)
      .find((path) => existsSync(path))
    if (journal)
      return yield* new CliError({
        message: `Cannot replace the database while ${journal} exists. Close and checkpoint the database or choose another output path.`,
      })
  })

const ensureOutputDirectoryExists = (
  resolvedOutputPath: string,
): Effect.Effect<void, CliError> => {
  const outputDir = dirname(resolvedOutputPath)

  return Effect.try({
    try: () => mkdirSync(outputDir, { recursive: true }),
    catch: (cause) =>
      new CliError({
        message: `Failed to create output directory: ${outputDir}`,
        cause,
      }),
  })
}

const closeSyncDatabase = (database: SyncDatabase): Effect.Effect<void> =>
  Effect.tryPromise({
    try: () => database.close(),
    catch: (cause) =>
      new CliError({
        message: "Failed to close local database sync state",
        cause,
      }),
  }).pipe(
    Effect.catchTag("CliError", (error) =>
      Console.error(`Warning: ${error.message}`),
    ),
  )

const pullDatabaseWithTursoSync = (input: {
  readonly databaseUrl: string
  readonly authToken: string
  readonly resolvedOutputPath: string
  readonly fetchImpl: typeof fetch
  readonly connectSyncDatabase: ConnectSyncDatabase
  readonly syncPullTimeoutMs: number
}): Effect.Effect<boolean, CliError> =>
  Effect.gen(function* () {
    const database = yield* Effect.tryPromise({
      try: () =>
        input.connectSyncDatabase({
          path: input.resolvedOutputPath,
          url: input.databaseUrl,
          authToken: input.authToken,
          clientName: "pfcli-db-download",
          fetch: input.fetchImpl,
        }),
      catch: () =>
        new CliError({
          message: "Failed to open local database sync state",
        }),
    })

    return yield* Effect.tryPromise({
      try: async () => {
        const pulled = await database.pull()
        await database.checkpoint()
        return pulled
      },
      catch: () =>
        new CliError({
          message: "Database sync pull failed",
        }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(input.syncPullTimeoutMs),
        orElse: () =>
          Effect.fail(
            new CliError({
              message: "Database sync pull timed out",
            }),
          ),
      }),
      Effect.ensuring(closeSyncDatabase(database)),
    )
  })

const ensureDownloadedFileExists = (
  resolvedOutputPath: string,
): Effect.Effect<void, CliError> =>
  Effect.sync(() => existsSync(resolvedOutputPath)).pipe(
    Effect.flatMap((exists) =>
      exists
        ? Effect.void
        : Effect.fail(
            new CliError({
              message: "Database sync completed without creating output file",
            }),
          ),
    ),
  )

const loadDefaultConnectSyncDatabase = (): Effect.Effect<
  ConnectSyncDatabase,
  CliError
> =>
  Effect.tryPromise({
    try: async () => {
      const { connect } = await import("@tursodatabase/sync")
      return connect as ConnectSyncDatabase
    },
    catch: (cause) =>
      new CliError({
        message: "Failed to load database sync support",
        cause,
      }),
  })

const sha256Hex = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
const maskedResponse = Schema.Struct({
  requestMaskedDatabaseDownload: Schema.Struct({
    requestId: Schema.String.check(Schema.isUUID()),
    outcome: Schema.Literals([
      "PENDING",
      "UNAVAILABLE",
      "DENIED",
      "FAILED",
      "RELEASED",
      "WRITER_EVIDENCE_REQUIRED",
    ]),
    unsupported: Schema.Boolean,
    artifact: Schema.NullOr(
      Schema.Struct({
        projectNumber: Schema.String.check(
          Schema.isPattern(/^\d{4}-\d{4}-\d{4}$/),
        ),
        environmentName: Schema.String.check(
          Schema.isPattern(/^[a-z0-9]{1,5}$/),
        ),
        url: Schema.String,
        digest: sha256Hex,
        expiresAt: Schema.Int,
      }),
    ),
    source: Schema.NullOr(
      Schema.Struct({
        policyRevision: sha256Hex,
        sourceTime: Schema.String.check(
          Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
        ),
      }),
    ),
    target: Schema.NullOr(
      Schema.Struct({
        // Persisted project keys aren't always ULIDs. Keep the 41-character
        // Backend bound and restrict the displayed ID to terminal-safe text.
        projectId: Schema.String.check(
          Schema.isPattern(/^prj-[A-Za-z0-9_-]{1,37}$/),
        ),
        environmentId: Schema.String.check(
          Schema.isPattern(/^env-[0-9A-Z]{26}$/),
        ),
      }),
    ),
  }),
})

type MaskedResponse = typeof maskedResponse.Type.requestMaskedDatabaseDownload

const maskedArtifactUrl = (
  { target, artifact, requestId }: MaskedResponse,
  project: string,
  environment: string,
): URL | null => {
  if (!target || !artifact) return null
  const url = URL.parse(artifact.url)
  const owner = url?.pathname.split("/")[5]
  if (
    !url ||
    !Schema.is(sha256Hex)(owner) ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
    (project !== target.projectId && project !== artifact.projectNumber) ||
    (environment !== target.environmentId &&
      environment !== artifact.environmentName) ||
    url.pathname !==
      `/masked-downloads/verified/${artifact.projectNumber}/${artifact.environmentName}/${owner}/${requestId}.sqlite`
  )
    return null
  return url
}

const saveMaskedArtifact = (
  result: MaskedResponse,
  project: string,
  environment: string,
  outputPath?: string,
): Effect.Effect<string, CliError> =>
  Effect.gen(function* () {
    const failure = new CliError({
      message: `Masked transfer failed or expired (${result.requestId}). Request a new download.`,
    })
    const { artifact, source } = result
    const url = maskedArtifactUrl(result, project, environment)
    if (!url || !artifact || !source || artifact.expiresAt <= Date.now())
      return yield* failure

    const bytes = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(url, { signal, redirect: "error" })
        if (!response.ok) throw failure
        return Buffer.from(await response.arrayBuffer())
      },
      catch: () => failure,
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(Math.max(0, artifact.expiresAt - Date.now())),
        orElse: () => Effect.fail(failure),
      }),
    )
    if (
      bytes.toString("ascii", 0, 16) !== "SQLite format 3\0" ||
      createHash("sha256").update(bytes).digest("hex") !== artifact.digest
    )
      return yield* failure

    const output = resolve(
      outputPath ?? defaultDownloadOutputPath(project, environment),
    )
    yield* ensureOutputDirectoryExists(output)
    yield* Effect.acquireUseRelease(
      Effect.try({
        try: () => mkdtempSync(join(dirname(output), ".pf-masked-")),
        catch: () => failure,
      }),
      (dir) =>
        Effect.gen(function* () {
          const file = join(dir, "copy.sqlite")
          yield* Effect.try({
            try: () => writeFileSync(file, bytes, { mode: 0o600 }),
            catch: () => failure,
          })
          yield* validateTursoDbDownloadArtifact(file)
          yield* checkDestinationJournals(output)
          if (Date.now() >= artifact.expiresAt) return yield* failure
          yield* Effect.try({
            try: () => renameSync(file, output),
            catch: () => failure,
          })
        }),
      (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
    )
    yield* Console.log(
      `Masked request ${result.requestId}: snapshot ${source.sourceTime}, policy ${source.policyRevision}, SHA-256 ${artifact.digest}. Saved ${output}`,
    )
    return output
  })

// A masked-only developer need not be able to list environments. Send the
// identifiers directly to the scoped resolver, before touching any local path.
export const runMaskedDownloadDb = (
  projectId: string,
  environmentId: string,
  outputPath?: string,
): Effect.Effect<string, CliError> =>
  Effect.gen(function* () {
    const failure = new CliError({
      message:
        "Masked download request failed. Check your login and Backend support, then retry.",
    })
    const request = (pollRequestId?: string, pollEnvironmentId?: string) =>
      graphqlRequestWithCredentials<unknown>(
        `mutation RequestMaskedDatabaseDownload($projectId: String!, $environmentId: String!, $pollRequestId: String, $pollEnvironmentId: String) {
          requestMaskedDatabaseDownload(projectId: $projectId, environmentId: $environmentId, pollRequestId:$pollRequestId, pollEnvironmentId:$pollEnvironmentId) {
            requestId outcome unsupported artifact { projectNumber environmentName url digest expiresAt } source { sourceTime policyRevision } target { projectId environmentId }
          }
        }`,
        { projectId, environmentId, pollRequestId, pollEnvironmentId },
        {},
        "database-download",
        { project: projectId, environment: environmentId },
      ).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(maskedResponse)),
        Effect.mapError(() => failure),
      )
    const result = yield* Effect.gen(function* () {
      let { requestMaskedDatabaseDownload: current } = yield* request()
      const id = current.requestId
      const originalEnvironment = current.target?.environmentId
      let pollDelayMs = 2_000
      while (current.outcome === "PENDING") {
        if (!originalEnvironment) return yield* failure
        yield* Effect.sleep(Duration.millis(pollDelayMs))
        pollDelayMs = Math.min(8_000, pollDelayMs * 2)
        current = (yield* request(id, originalEnvironment))
          .requestMaskedDatabaseDownload
        if (current.requestId !== id) return yield* failure
      }
      return current
    }).pipe(
      Effect.timeoutOrElse({
        duration: "5 minutes",
        orElse: () =>
          Effect.fail(
            new CliError({
              message:
                "Masked preparation timed out. Request a new download; if this persists, ask the administrator to check the capture worker.",
            }),
          ),
      }),
    )
    if (result.outcome === "DENIED") {
      return yield* new CliError({
        message: `Masked download denied (${result.requestId}). Ask the project administrator for access to this environment.`,
      })
    }
    if (result.outcome === "WRITER_EVIDENCE_REQUIRED")
      return yield* new CliError({
        message: `Masked download unavailable (${result.requestId}): missing or conflicting System Step writer evidence in the execution history.`,
      })
    if (result.unsupported)
      return yield* new CliError({
        message:
          "Unsupported database for masked download. Live masked capture requires TursoDB.",
      })
    if (result.outcome === "RELEASED")
      return yield* saveMaskedArtifact(
        result,
        projectId,
        environmentId,
        outputPath,
      )
    if (result.outcome === "UNAVAILABLE" && result.target) {
      if (result.source)
        return yield* new CliError({
          message: `Masked request ${result.requestId} accepted for ${result.target.projectId}/${result.target.environmentId}. Verified source ${result.source.sourceTime}. Download unavailable.`,
        })
      return yield* new CliError({
        message: `Masked request ${result.requestId} accepted for ${result.target.projectId}/${result.target.environmentId}, but download unavailable. Ask the project administrator to check live capture and the deployed masking policy.`,
      })
    }
    return yield* new CliError({
      message: `${failure.message} Request: ${result.requestId}`,
    })
  })

export const runDownloadDb = (
  projectId: string,
  environmentId: string,
  outputPath?: string,
  dependencies: RunDownloadDbDependencies = {},
): Effect.Effect<string, CliError> => {
  const now = dependencies.now ?? (() => new Date())
  const fetchImpl = dependencies.fetch ?? fetch
  const syncPullTimeoutMs =
    dependencies.syncPullTimeoutMs ?? DOWNLOAD_WAIT_TIMEOUT_MS
  const resolvedOutputPath = resolve(
    outputPath ?? defaultDownloadOutputPath(projectId, environmentId, now()),
  )

  return Effect.gen(function* () {
    yield* ensureKnownEnvironmentName(
      projectId,
      environmentId,
      "database-download",
    )

    const credentials = yield* readCredentialsOrFail("database-download", {
      project: projectId,
      environment: environmentId,
    })
    const endpoint = resolveGraphqlEndpoint(credentials.baseUrl)

    yield* ensureOutputDirectoryExists(resolvedOutputPath)
    const replacingOutput = yield* Effect.sync(() =>
      existsSync(resolvedOutputPath),
    )

    const session =
      yield* graphqlRequest<CreateDatabaseDownloadSessionResponse>(
        endpoint,
        acquireAccessToken(credentials),
        CREATE_DATABASE_DOWNLOAD_SESSION_MUTATION,
        { projectId, environmentId },
      ).pipe(Effect.map((response) => response.createDatabaseDownloadSession))

    const action = replacingOutput ? "Replacing local snapshot" : "Downloading"
    yield* Console.log(
      `${action} ${session.databaseName} (${session.target.stageName})...`,
    )

    const transfer = Effect.gen(function* () {
      yield* checkDestinationJournals(resolvedOutputPath)
      if (session.engine === "libsql") {
        const connectSyncDatabase =
          dependencies.connectSyncDatabase ??
          (yield* loadDefaultConnectSyncDatabase())

        const failure = () =>
          new CliError({
            message:
              "Failed to publish database snapshot. Close any open database and retry.",
          })
        yield* Effect.acquireUseRelease(
          Effect.try({
            try: () =>
              mkdtempSync(join(dirname(resolvedOutputPath), ".pf-sync-")),
            catch: failure,
          }),
          (dir) =>
            Effect.gen(function* () {
              const path = join(dir, "copy.sqlite")
              yield* pullDatabaseWithTursoSync({
                databaseUrl: session.databaseUrl,
                authToken: session.authToken,
                resolvedOutputPath: path,
                fetchImpl,
                connectSyncDatabase,
                syncPullTimeoutMs,
              })
              yield* ensureDownloadedFileExists(path)
              yield* Effect.try({
                try: () => renameSync(path, resolvedOutputPath),
                catch: failure,
              })
            }),
          (dir) =>
            Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
        )
      } else {
        const materialize =
          dependencies.materializeTursoDbDownload ?? materializeTursoDbDownload
        yield* materialize({
          sourceUrl: session.databaseUrl,
          authToken: session.authToken,
          outputPath: resolvedOutputPath,
          fetch: fetchImpl,
          timeoutMs:
            dependencies.tursoDbDownloadTimeoutMs ?? DOWNLOAD_WAIT_TIMEOUT_MS,
        })
      }
      yield* ensureDownloadedFileExists(resolvedOutputPath)
    })
    yield* credentials.workload
      ? withTransferDeadline(transfer, session.expiresAt)
      : transfer

    yield* Console.log(`Saved to ${resolvedOutputPath}`)

    return resolvedOutputPath
  })
}
