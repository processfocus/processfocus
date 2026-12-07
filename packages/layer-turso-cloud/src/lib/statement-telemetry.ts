import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Metric from "effect/Metric"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as Tracer from "effect/Tracer"

export const TursoTelemetryServiceName = Context.Reference(
  "@pf/layer-turso-cloud/TursoTelemetryServiceName",
  { defaultValue: () => "unknown" },
)

const statementStats = Schema.Struct({
  rowsRead: Schema.optional(Schema.Number),
  rowsWritten: Schema.optional(Schema.Number),
  queryDurationMs: Schema.optional(Schema.Number),
})

export type TursoStatementStats = typeof statementStats.Type

const decodePartialBatchStats = Schema.decodeUnknownOption(
  Schema.Struct({
    batchResults: Schema.Array(Schema.NullOr(statementStats)),
  }),
)

const rowsReadCounter = Metric.counter("pf.turso.rows_read", {
  description: "Rows read by Turso statements",
  incremental: true,
})

const sqlTelemetryTokens = new RegExp(
  [
    // Keep simple quoted relation names in table positions for attribution.
    /((?<![\w$.])\b(?:FROM|JOIN|INTO|UPDATE)\s+"[a-z_]\w*"(?!"))/,
    // Consume comments and quoted tokens before looking inside them.
    /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))/,
    /'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|`(?:``|[^`])*(?:`|$)|\[[^\]]*(?:\]|$)/,
    /(?<![\w$])(?:0x[\da-f](?:_?[\da-f])*|(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?)(?![\w$])/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "giu",
)

export const sqlForTelemetry = (sql: string): string => {
  const firstStatement =
    sql
      .replace(
        sqlTelemetryTokens,
        (_token, relation?: string, comment?: string) =>
          relation ?? (comment ? " " : "?"),
      )
      .replace(/\s+/g, " ")
      .split(";", 1)[0]
      ?.trim() ?? ""
  if (/^(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(firstStatement)) {
    return firstStatement
  }
  // DDL defaults and PRAGMA values can contain bare strings.
  return (
    /^(?:CREATE|ALTER|DROP|PRAGMA|EXPLAIN|ATTACH|DETACH|VACUUM|ANALYZE)\b/i
      .exec(firstStatement)?.[0]
      ?.toUpperCase() ?? "SQL"
  )
}

export const recordTursoStatement = (
  stats: TursoStatementStats,
  sql: string,
  operation: "execute" | "read_batch" | "batch",
  span?: Tracer.Span,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { rowsRead, rowsWritten, queryDurationMs } = stats
    if (typeof rowsRead === "number")
      span?.attribute("db.turso.rows_read", rowsRead)
    if (typeof rowsWritten === "number")
      span?.attribute("db.turso.rows_written", rowsWritten)
    if (typeof queryDurationMs === "number")
      span?.attribute("db.turso.server_duration_ms", queryDurationMs)
    if (typeof rowsRead !== "number") return

    const service = yield* TursoTelemetryServiceName
    yield* Metric.update(
      Metric.withAttributes(rowsReadCounter, { service, operation }),
      rowsRead,
    )
    if (rowsRead > 1_000) {
      yield* Effect.logWarning(
        "Turso statement read more than 1,000 rows",
      ).pipe(Effect.annotateLogs({ rowsRead, service, sql: sql.slice(0, 240) }))
    }
  })

export const withTursoBatchTelemetry = (
  operation: "read_batch" | "batch",
  statements: ReadonlyArray<string>,
  offset = 0,
) => {
  const record = (results: ReadonlyArray<TursoStatementStats | null>) =>
    Effect.forEach(
      statements,
      (statement, index) => {
        const stats = results[index + offset]
        if (
          !stats ||
          (stats.rowsRead === undefined &&
            stats.rowsWritten === undefined &&
            stats.queryDurationMs === undefined)
        ) {
          return Effect.void
        }
        const sql = sqlForTelemetry(statement)
        // These spans describe results, not separate network requests.
        return Effect.useSpan(
          "sqlite",
          {
            kind: "client",
            attributes: {
              "db.system.name": "sqlite",
              "db.query.text": sql,
              "effect.sql.method": operation,
            },
          },
          (span) => recordTursoStatement(stats, sql, operation, span),
        )
      },
      { discard: true },
    )

  return <A extends ReadonlyArray<TursoStatementStats>, R>(
    request: Effect.Effect<A, unknown, R>,
  ): Effect.Effect<A, unknown, R> =>
    request.pipe(
      Effect.tap(record),
      Effect.tapError((cause) =>
        Option.match(decodePartialBatchStats(cause), {
          onSome: ({ batchResults }) => record(batchResults),
          onNone: () => Effect.void,
        }),
      ),
    )
}
