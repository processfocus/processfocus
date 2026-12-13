import { mkdtemp } from "node:fs/promises"
import { join } from "node:path"
import { eq } from "drizzle-orm"
import { alias, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { ConfigProvider, Effect, Layer, Option, Result } from "effect"
import { SqlClient } from "effect/sql"
import { CommittedTables } from "@pf/db-info"
import { ListRefreshEvents } from "@pf/graphql-api"
import { makeTursoLive } from "@pf/layer-turso-local"
import { List, Organisation, Role, markRawSqlWrite } from "@pf/process"
import { makeSqliteDrizzle } from "@pf/service-drizzle-sqlite"
import { cleanupTempPath } from "../../../../scripts/test-temp.mjs"
import {
  ListRefreshEventsLive,
  localCommittedTables,
} from "../services/list-refresh-events"
import { expect, it } from "bun:test"

const keys = sqliteTable("keys", {
  id: text().primaryKey(),
  status: text().notNull(),
})
const owners = sqliteTable("owners", { id: text().primaryKey() })

async function withDatabase<A, E>(
  test: Effect.Effect<
    A,
    E,
    SqlClient.SqlClient | ListRefreshEvents | CommittedTables
  >,
  publisher?: Layer.Layer<CommittedTables, never, ListRefreshEvents>,
) {
  const directory = await mkdtemp("/tmp/opencode/list-refresh-")
  const org = new Organisation({ name: "Watch test" })
  const role = new Role(org, "Employee")
  const list = {
    roles: [role] as const,
    output: {},
    query: () => Effect.succeed({ items: [], totalCount: 0 }),
  }
  new List(org, "keys", { ...list, name: "Keys", watchTables: [keys, owners] })
  new List(org, "owners", {
    ...list,
    name: "Owners",
    watchTables: [alias(owners, "list_owners")],
  })
  new List(org, "unwatched", { ...list, name: "Unwatched" })
  const services = Layer.merge(
    makeTursoLive().pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            SQLITE_DATABASE_PATH: join(directory, "db"),
          }),
        ),
      ),
    ),
    (publisher ?? localCommittedTables(org)).pipe(
      Layer.provideMerge(ListRefreshEventsLive),
    ),
  )
  try {
    return await Effect.runPromise(test.pipe(Effect.provide(services)))
  } finally {
    await cleanupTempPath(directory)
  }
}

function observe(stream: AsyncIterableIterator<string>) {
  let next = stream.next()
  return {
    hint: (path: string) =>
      Effect.gen(function* () {
        expect(
          yield* Effect.promise(() => next).pipe(Effect.timeout("1 second")),
        ).toEqual({
          value: path,
          done: false,
        })
        next = stream.next()
      }),
    quiet: Effect.gen(function* () {
      const result = yield* Effect.promise(() => next).pipe(
        Effect.timeoutOption("20 millis"),
      )
      expect(Option.isNone(result)).toBe(true)
    }),
  }
}

it("publishes List hints for successful managed statements only after commit", async () => {
  await withDatabase(
    Effect.gen(function* () {
      const db = yield* makeSqliteDrizzle()
      const sql = yield* SqlClient.SqlClient
      const events = yield* ListRefreshEvents
      yield* sql`CREATE TABLE keys (id TEXT PRIMARY KEY, status TEXT NOT NULL)`
      yield* sql`CREATE TABLE owners (
        id TEXT PRIMARY KEY REFERENCES keys(id) DEFERRABLE INITIALLY DEFERRED
      )`
      const keyStream = yield* events.subscribe("/keys")
      const ownerStream = yield* events.subscribe("/owners")
      const unwatchedStream = yield* events.subscribe("/unwatched")
      const keyHints = observe(keyStream)
      const ownerHints = observe(ownerStream)
      const unwatchedHints = observe(unwatchedStream)
      const update = (id: string, status: string) =>
        db.update(keys).set({ status }).where(eq(keys.id, id)).returning()
      const rollback = Effect.fail("roll back")

      try {
        yield* db.insert(keys).values({ id: "K-1", status: "unassigned" })
        yield* keyHints.hint("/keys")
        const upserted = yield* db
          .insert(keys)
          .values({ id: "K-1", status: "unassigned" })
          .onConflictDoUpdate({
            target: keys.id,
            set: { status: "upserted" },
          })
          .returning()
        expect(upserted).toEqual([{ id: "K-1", status: "upserted" }])
        yield* keyHints.hint("/keys")
        expect(yield* update("missing", "assigned")).toEqual([])
        yield* keyHints.hint("/keys")
        yield* ownerHints.quiet

        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* update("K-1", "assigned")
            yield* sql.withTransaction(db.insert(owners).values({ id: "K-1" }))
            yield* update("K-1", "returned")
            yield* keyHints.quiet
            yield* ownerHints.quiet
          }),
        )
        yield* keyHints.hint("/keys")
        yield* ownerHints.hint("/owners")
        yield* keyHints.quiet
        yield* ownerHints.quiet

        yield* sql.withTransaction(
          Effect.gen(function* () {
            const failed = yield* Effect.result(
              db.insert(keys).values({ id: "K-1", status: "duplicate" }),
            )
            expect(Result.isFailure(failed)).toBe(true)
          }),
        )
        yield* keyHints.quiet
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* sql
              .withTransaction(
                update("K-1", "lost").pipe(Effect.andThen(rollback)),
              )
              .pipe(Effect.catch(() => Effect.void))
          }),
        )
        yield* keyHints.quiet
        yield* sql
          .withTransaction(db.delete(keys).pipe(Effect.andThen(rollback)))
          .pipe(Effect.catch(() => Effect.void))
        yield* keyHints.quiet
        yield* unwatchedHints.quiet

        const failedCommit = yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const inserted = yield* db
                .insert(owners)
                .values({ id: "no-matching-key" })
                .returning()
              expect(inserted).toEqual([{ id: "no-matching-key" }])
            }),
          )
          .pipe(Effect.result)
        expect(Result.isFailure(failedCommit)).toBe(true)
        yield* keyHints.quiet
        yield* ownerHints.quiet

        expect(
          yield* db.delete(owners).where(eq(owners.id, "K-1")).returning(),
        ).toEqual([{ id: "K-1" }])
        yield* keyHints.hint("/keys")
        yield* ownerHints.hint("/owners")

        expect(yield* db.select().from(keys)).toEqual([
          { id: "K-1", status: "returned" },
        ])
      } finally {
        yield* Effect.promise(async () => {
          await Promise.all([
            keyStream.return?.(),
            ownerStream.return?.(),
            unwatchedStream.return?.(),
          ])
        })
      }
    }),
  )
})

it("publishes only committed marked raw writes and coalesces them with managed writes", async () => {
  await withDatabase(
    Effect.gen(function* () {
      const db = yield* makeSqliteDrizzle()
      const sql = yield* SqlClient.SqlClient
      const events = yield* ListRefreshEvents
      yield* sql`CREATE TABLE keys (id TEXT PRIMARY KEY, status TEXT NOT NULL)`
      yield* sql`CREATE TABLE owners (id TEXT PRIMARY KEY)`
      const keyStream = yield* events.subscribe("/keys")
      const ownerStream = yield* events.subscribe("/owners")
      const keyHints = observe(keyStream)
      const ownerHints = observe(ownerStream)
      const update = (status: string) =>
        markRawSqlWrite(
          keys,
          (sql) => sql<{ status: string }>`
            UPDATE keys SET status = ${status} WHERE id = 'K-1' RETURNING status
          `,
        )
      const rollback = Effect.fail("roll back")

      try {
        yield* sql`INSERT INTO keys VALUES ('K-1', 'unassigned')`
        yield* keyHints.quiet

        expect(yield* update("assigned")).toEqual([{ status: "assigned" }])
        yield* keyHints.hint("/keys")

        yield* sql.withTransaction(
          Effect.gen(function* () {
            const failed = yield* Effect.result(
              markRawSqlWrite(
                keys,
                (sql) => sql`INSERT INTO keys VALUES ('K-1', 'duplicate')`,
              ),
            )
            expect(Result.isFailure(failed)).toBe(true)
          }),
        )
        yield* keyHints.quiet

        yield* sql.withTransaction(
          sql
            .withTransaction(update("lost").pipe(Effect.andThen(rollback)))
            .pipe(Effect.catch(() => Effect.void)),
        )
        yield* keyHints.quiet

        yield* sql
          .withTransaction(update("lost").pipe(Effect.andThen(rollback)))
          .pipe(Effect.catch(() => Effect.void))
        yield* keyHints.quiet
        expect(yield* db.select().from(keys)).toEqual([
          { id: "K-1", status: "assigned" },
        ])

        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* db.update(keys).set({ status: "returned" })
            yield* sql.withTransaction(
              markRawSqlWrite(
                owners,
                (sql) => sql`INSERT INTO owners VALUES ('K-1')`,
              ),
            )
            yield* keyHints.quiet
            yield* ownerHints.quiet
          }),
        )
        yield* keyHints.hint("/keys")
        yield* ownerHints.hint("/owners")
        yield* keyHints.quiet
        yield* ownerHints.quiet
      } finally {
        yield* Effect.promise(async () => {
          await Promise.all([keyStream.return?.(), ownerStream.return?.()])
        })
      }
    }),
  )
})

it("keeps an autocommit and an outer commit successful if hint publication fails", async () => {
  let failedPublications = 0
  await withDatabase(
    Effect.gen(function* () {
      const db = yield* makeSqliteDrizzle()
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE keys (id TEXT PRIMARY KEY, status TEXT NOT NULL)`
      const first = yield* db
        .insert(keys)
        .values({ id: "K-1", status: "assigned" })
        .returning()
      expect(first).toEqual([{ id: "K-1", status: "assigned" }])
      const second = yield* sql.withTransaction(
        db.insert(keys).values({ id: "K-2", status: "unassigned" }).returning(),
      )
      expect(second).toEqual([{ id: "K-2", status: "unassigned" }])
      expect(yield* db.select().from(keys).orderBy(keys.id)).toEqual([
        ...first,
        ...second,
      ])
    }),
    Layer.succeed(CommittedTables, () =>
      Effect.gen(function* () {
        failedPublications += 1
        return yield* Effect.fail("Publisher unavailable")
      }),
    ),
  )
  expect(failedPublications).toBe(2)
})
