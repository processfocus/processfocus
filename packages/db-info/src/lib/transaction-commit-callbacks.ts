import { Context, Effect, Option, Ref } from "effect"
import type { SqlClient } from "effect/sql/SqlClient"
import { concurrentTransactionCommitError } from "./concurrent-transaction"

/** Best-effort notification of successful managed writes. */
export class CommittedTables extends Context.Service<
  CommittedTables,
  (tables: ReadonlySet<string>) => Effect.Effect<void, unknown>
>()("@pf/db-info/CommittedTables") {}

/** Callbacks must not perform business work or compensation. */
export class TransactionCommitCallbacks extends Context.Service<
  TransactionCommitCallbacks,
  {
    readonly transactionKey: string
    readonly callbacks: Array<Effect.Effect<void>>
    readonly tables: Map<CommittedTables["Service"], Set<string>>
  }
>()("@pf/db-info/TransactionCommitCallbacks") {}

function collectTables(
  batches: Map<CommittedTables["Service"], Set<string>>,
  publish: CommittedTables["Service"],
  tables: Iterable<string>,
): void {
  const batch = batches.get(publish) ?? new Set<string>()
  for (const table of tables) batch.add(table)
  batches.set(publish, batch)
}

const publishTables = (
  publish: CommittedTables["Service"],
  tables: ReadonlySet<string>,
): Effect.Effect<void> =>
  Effect.suspend(() => publish(tables)).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not publish committed table changes", cause),
    ),
  )

export const recordWrittenTables = (
  client: SqlClient,
  publish: CommittedTables["Service"],
  tables: readonly string[],
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const transaction = yield* Effect.serviceOption(TransactionCommitCallbacks)
    if (
      Option.isSome(transaction) &&
      transaction.value.transactionKey === client.transactionService.key
    ) {
      collectTables(transaction.value.tables, publish, tables)
    } else if (
      Option.isNone(yield* Effect.serviceOption(client.transactionService))
    ) {
      yield* publishTables(publish, new Set(tables))
    }
  })

/** Keep successful savepoint work provisional until the outer commit. */
export const withTransactionCommitCallbacks =
  (
    transactionKey: string,
    withTransaction: SqlClient["withTransaction"],
  ): SqlClient["withTransaction"] =>
  (effect) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const parent = yield* Effect.serviceOption(TransactionCommitCallbacks)
        const callbacks: Array<Effect.Effect<void>> = []
        const tables = new Map<CommittedTables["Service"], Set<string>>()
        const result = yield* withTransaction(
          restore(effect).pipe(
            Effect.provideService(TransactionCommitCallbacks, {
              transactionKey,
              callbacks,
              tables,
            }),
          ),
        )
        // This point is unreachable on body, savepoint or COMMIT failure.
        if (
          Option.isSome(parent) &&
          parent.value.transactionKey === transactionKey
        ) {
          parent.value.callbacks.push(...callbacks)
          for (const [publish, batch] of tables)
            collectTables(parent.value.tables, publish, batch)
        } else if (callbacks.length > 0 || tables.size > 0) {
          // Turso Cloud can report a concurrent COMMIT failure through this
          // reference rather than failing its inner transaction Effect.
          const commitError = yield* concurrentTransactionCommitError
          if (!commitError || !(yield* Ref.get(commitError))) {
            for (const callback of callbacks) yield* callback
            for (const [publish, batch] of tables)
              yield* publishTables(publish, batch)
          }
        }
        return result
      }),
    )
