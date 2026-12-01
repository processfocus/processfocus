import { AsyncLocalStorage } from "node:async_hooks"
import { DrizzleQueryError, type SQL, getTableName } from "drizzle-orm"
import type { BatchItem, BatchResponse } from "drizzle-orm/batch"
import { is } from "drizzle-orm/entity"
import type { AnyRelations, EmptyRelations } from "drizzle-orm/relations"
import {
  type DrizzleSQLiteConfig,
  SQLiteAsyncCountBuilder,
  SQLiteAsyncDeleteBase,
  SQLiteAsyncInsertBase,
  SQLiteAsyncRaw,
  SQLiteAsyncRelationalQuery,
  SQLiteAsyncSelectBase,
  SQLiteAsyncUpdateBase,
  type SQLiteSelect,
  SQLiteSelectBase,
  bigintFromBlob,
  booleanFromInteger,
  bufferFromBinaryIfAvailable,
  dateFromStoredMilliseconds,
  dateFromStoredSeconds,
  jsonFromBlob,
  refineSqliteCodecs,
} from "drizzle-orm/sqlite-core"
import {
  type PreparedQueryConfig,
  SQLiteRemoteSession,
  type SqliteRemoteDatabase,
  drizzle,
} from "drizzle-orm/sqlite-proxy"
import { type Context, Effect, Effectable, Option } from "effect"
import { SqlClient } from "effect/sql"
import { SqlError, UnknownError, isSqlError } from "effect/sql/SqlError"
import { CommittedTables, SqlReadBatch, recordWrittenTables } from "@pf/db-info"

declare module "drizzle-orm" {
  interface QueryPromise<T> extends Effect.Effect<T, SqlError> {}
}

type Query = Effect.Effect<unknown, SqlError> & {
  execute(): Promise<unknown>
}

const execution = new AsyncLocalStorage<{
  readonly context: Context.Context<never>
  readonly signal: AbortSignal
}>()

const statementTable = new AsyncLocalStorage<string>()
const drizzleBaseTableName = Symbol.for("drizzle:BaseName")

// The proxy receives SQLite storage values from Effect's SQL clients.
const proxyCodecs = refineSqliteCodecs({
  integer: { normalize: Number },
  "integer:boolean": { normalize: booleanFromInteger },
  "integer:timestamp": { normalize: dateFromStoredSeconds },
  "integer:timestamp_ms": { normalize: dateFromStoredMilliseconds },
  real: { normalize: Number },
  "text:json": { normalize: JSON.parse },
  blob: { normalize: bufferFromBinaryIfAvailable },
  "blob:json": { normalize: jsonFromBlob },
  "blob:bigint": { normalize: bigintFromBlob },
  numeric: { normalize: String },
  "numeric:number": { normalize: Number },
  "numeric:bigint": { normalize: BigInt },
})

function observeWrites(db: SqliteRemoteDatabase<unknown, AnyRelations>): void {
  const session = db._.session
  if (!(session instanceof SQLiteRemoteSession))
    throw new Error("Expected a Drizzle SQLite proxy session")

  // RC6 no longer passes write metadata to prepareQuery. Carry the target
  // table from the dialect's mutation builder to the prepared statement.
  const { dialect } = session
  const mutationTables = new WeakMap<SQL, string>()
  const track =
    <Config extends { table: Parameters<typeof getTableName>[0] }>(
      buildQuery: (config: Config) => SQL,
    ) =>
    (config: Config) => {
      const query = buildQuery(config)
      // Match the table keys used by List watches and marked raw writes.
      const baseName: unknown = Reflect.get(config.table, drizzleBaseTableName)
      mutationTables.set(
        query,
        typeof baseName === "string" ? baseName : getTableName(config.table),
      )
      return query
    }
  dialect.buildInsertQuery = track(dialect.buildInsertQuery.bind(dialect))
  dialect.buildUpdateQuery = track(dialect.buildUpdateQuery.bind(dialect))
  dialect.buildDeleteQuery = track(dialect.buildDeleteQuery.bind(dialect))
  const compile = dialect.sqlToQuery.bind(dialect)
  const compiledTables = new WeakMap<ReturnType<typeof compile>, string>()
  dialect.sqlToQuery = (sql, source) => {
    const query = compile(sql, source)
    const table = mutationTables.get(sql)
    if (table !== undefined) compiledTables.set(query, table)
    return query
  }

  const prepare = session.prepareQuery.bind(session)
  session.prepareQuery = <T extends PreparedQueryConfig>(
    ...args: Parameters<typeof prepare>
  ) => {
    const prepared = prepare<T>(...args)
    const table = compiledTables.get(args[0])
    if (table !== undefined) {
      const withTables =
        <Args extends unknown[], A>(execute: (...args: Args) => A) =>
        (...args: Args): A =>
          statementTable.run(table, () => execute(...args))
      prepared.run = withTables(prepared.run.bind(prepared))
      prepared.all = withTables(prepared.all.bind(prepared))
      prepared.get = withTables(prepared.get.bind(prepared))
      const values = prepared.values.bind(prepared)
      prepared.values = (...args) =>
        statementTable.run(table, () => values(...args))
    }
    return prepared
  }
}

const queryPrototype = Effectable.Prototype<Query>({
  label: "ProcessFocusSqliteQuery",
  evaluate() {
    return Effect.context<never>().pipe(
      Effect.flatMap((context) =>
        Effect.tryPromise({
          try: (signal) =>
            execution.run({ context, signal }, () => this.execute()),
          catch: (cause) => {
            const driverError = is(cause, DrizzleQueryError)
              ? cause.cause
              : cause
            return isSqlError(driverError)
              ? driverError
              : new SqlError({
                  reason: new UnknownError({
                    cause,
                    message: "Failed to execute Drizzle query",
                  }),
                })
          },
        }),
      ),
    )
  },
})

// Pick public members so Drizzle's Omit-based .where/.limit builders fit too.
type SqliteReadQuery = Pick<SQLiteSelect, "getSQL" | "toSQL"> & {
  readonly _: Pick<SQLiteSelect["_"], "dialect" | "selection"> & {
    readonly result: unknown
  }
  execute(): Promise<unknown>
}

/** Explicit independent SELECT group; Drizzle retains its typed row decoding. */
export const batchSqliteReads = <
  TRelations extends AnyRelations,
  T extends readonly [SqliteReadQuery, ...SqliteReadQuery[]],
>(
  db: SqliteRemoteDatabase<unknown, TRelations>,
  queries: T,
): Effect.Effect<BatchResponse<T>, SqlError> =>
  Effect.context<never>().pipe(
    Effect.flatMap((context) =>
      Effect.tryPromise({
        try: (signal) =>
          execution.run({ context, signal }, () => db.batch(queries)),
        catch: (cause) =>
          isSqlError(cause)
            ? cause
            : new SqlError({
                reason: new UnknownError({
                  cause,
                  message: "Failed to execute Drizzle read batch",
                }),
              }),
      }),
    ),
  )

/** Retain the caller's transaction and cancellation across Drizzle's Promise boundary. */
export const makeSqliteDrizzle = <
  TRelations extends AnyRelations = EmptyRelations,
>(
  config?: Omit<DrizzleSQLiteConfig<TRelations>, "logger">,
): Effect.Effect<
  SqliteRemoteDatabase<unknown, TRelations>,
  never,
  SqlClient.SqlClient
> =>
  Effect.gen(function* () {
    const client = yield* SqlClient.SqlClient
    const readBatch = yield* Effect.serviceOption(SqlReadBatch)
    const publisher = yield* Effect.serviceOption(CommittedTables)
    const constructionContext = yield* Effect.context<never>()
    for (const prototype of [
      SQLiteAsyncSelectBase.prototype,
      SQLiteAsyncInsertBase.prototype,
      SQLiteAsyncUpdateBase.prototype,
      SQLiteAsyncDeleteBase.prototype,
      SQLiteAsyncRelationalQuery.prototype,
      SQLiteAsyncCountBuilder.prototype,
      SQLiteAsyncRaw.prototype,
    ]) {
      if (!Object.hasOwn(prototype, Effect.TypeId)) {
        Object.defineProperties(
          prototype,
          Object.getOwnPropertyDescriptors(queryPrototype),
        )
      }
    }
    const runInCaller = <A>(effect: Effect.Effect<A, SqlError>) => {
      // Yielded builders inherit their caller's transaction and cancellation.
      // Promise callers use the context in which the adapter was created.
      const active = execution.getStore()
      return Effect.runPromiseWith(active?.context ?? constructionContext)(
        effect,
        { signal: active?.signal },
      )
    }
    const runStatement = <A>(effect: Effect.Effect<A, SqlError>) => {
      const table = statementTable.getStore()
      return runInCaller(
        table !== undefined && Option.isSome(publisher)
          ? Effect.tap(effect, () =>
              recordWrittenTables(client, publisher.value, [table]),
            )
          : effect,
      )
    }
    type Row = Record<string, unknown>

    function all(
      query: string,
      params: unknown[],
      mode?: "array",
    ): Promise<unknown[][]>
    function all(
      query: string,
      params: unknown[],
      mode?: "array" | "object",
    ): Promise<Row[]>
    function all(query: string, params: unknown[], mode?: "array" | "object") {
      const statement = client.unsafe(query, params)
      return mode === "object"
        ? runStatement(
            Effect.map(statement.withoutTransform, (rows) => [...rows]),
          )
        : runStatement(
            Effect.map(statement.values, (rows) => rows.map((row) => [...row])),
          )
    }
    function get(
      query: string,
      params: unknown[],
      mode?: "array",
    ): Promise<unknown[] | undefined>
    function get(
      query: string,
      params: unknown[],
      mode?: "array" | "object",
    ): Promise<Row | undefined>
    function get(query: string, params: unknown[], mode?: "array" | "object") {
      const statement = client.unsafe(query, params)
      return mode === "object"
        ? runStatement(
            Effect.map(statement.withoutTransform, (rows) => rows[0]),
          )
        : runStatement(Effect.map(statement.values, ([row]) => row && [...row]))
    }

    const db = drizzle<TRelations>(
      {
        all,
        get,
        run: (query, params) =>
          runStatement(
            Effect.map(
              client.unsafe(query, params).withoutTransform,
              (rows) => ({
                rows: [...rows],
              }),
            ),
          ),
        batch: (batch) => {
          const statements = batch.map(({ sql, params }) => ({ sql, params }))
          const effect = Option.isSome(readBatch)
            ? readBatch.value.execute(statements)
            : Effect.forEach(
                statements,
                ({ sql, params }) => client.unsafe(sql, params).values,
                { concurrency: 1 },
              )
          return runInCaller(Effect.map(effect, (results) => [...results]))
        },
      },
      { ...config, codecs: config?.codecs ?? proxyCodecs },
    )
    const batch = db.batch.bind(db)
    db.batch = async <
      U extends BatchItem<"sqlite">,
      T extends readonly [U, ...U[]],
    >(
      queries: T,
    ): Promise<BatchResponse<T>> => {
      // A mutation with RETURNING also uses the proxy's "all" executor.
      if (!queries.every((query) => is(query, SQLiteSelectBase))) {
        throw new SqlError({
          reason: new UnknownError({
            cause: undefined,
            message: "Only SELECT queries are supported in read batches",
          }),
        })
      }
      return batch<U, T>(queries)
    }
    if (Option.isSome(publisher)) observeWrites(db)
    return db
  })
