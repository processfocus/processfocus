import { and, desc, eq, gte, inArray, isNotNull, lte, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { Effect, Layer } from "effect"
import * as schema from "@pf/drizzle-sqlite"
import {
  ExecutionDurationQueries,
  type ExecutionTimestampPair,
} from "@pf/graphql-db-operations"
import { TypedSqliteDrizzle } from "@pf/service-drizzle-sqlite"

/**
 * Live implementation of ExecutionDurationQueries for SQLite.
 * Uses window functions to efficiently sample N most recent executions per process.
 */
export const SqliteExecutionDurationQueriesLive = Layer.effect(
  ExecutionDurationQueries,
  Effect.gen(function* () {
    const db = yield* TypedSqliteDrizzle

    return {
      getExecutionTimestamps: (processIds, sampleSize) =>
        Effect.gen(function* () {
          if (processIds.length === 0) {
            return []
          }

          // A process's newest N must be among each state's newest N.
          // Include ties at the cutoff, then rank across states to cap the sample.
          const candidate = alias(schema.processExecution, "candidate")
          const cutoff = db
            .select({ finishedAt: candidate.finishedAt })
            .from(candidate)
            .where(
              and(
                eq(candidate.processStateId, schema.processState.id),
                eq(candidate._deleted, sql`0`),
                isNotNull(candidate.finishedAt),
              ),
            )
            .orderBy(desc(candidate.finishedAt))
            .limit(1)
            .offset(sampleSize - 1)
            // Turso 0.8.4 reuses a consumed bound OFFSET across correlated
            // states. Inline the cutoff's numeric LIMIT/OFFSET so each resets.
            .getSQL()
            .inlineParams()
          const rankedExecutions = db.$with("ranked_executions").as(
            db
              .select({
                processId: schema.processState.processId,
                orgUnitId: schema.process.orgUnitId,
                // SQLite stores effectDateTime as Julian Day, convert to epoch ms
                createdAt:
                  sql<number>`(${schema.processExecution.createdAt} - 2440587.5) * 86400000`.as(
                    "created_at_ms",
                  ),
                finishedAt:
                  sql<number>`(${schema.processExecution.finishedAt} - 2440587.5) * 86400000`.as(
                    "finished_at_ms",
                  ),
                rowNum:
                  sql<number>`ROW_NUMBER() OVER (PARTITION BY ${schema.processState.processId} ORDER BY ${schema.processExecution.finishedAt} DESC)`.as(
                    "row_num",
                  ),
              })
              .from(schema.processExecution)
              .innerJoin(
                schema.processState,
                eq(
                  schema.processExecution.processStateId,
                  schema.processState.id,
                ),
              )
              .innerJoin(
                schema.process,
                eq(schema.processState.processId, schema.process.id),
              )
              .where(
                and(
                  isNotNull(schema.processExecution.finishedAt),
                  gte(
                    schema.processExecution.finishedAt,
                    sql`coalesce((${cutoff}), 0)`,
                  ),
                  // Literal SQL 0 lets Turso use the process-state partial index.
                  // A parameter containing zero does not: https://github.com/tursodatabase/turso/issues/9345
                  eq(schema.processExecution._deleted, sql`0`),
                  eq(schema.processState._deleted, sql`0`),
                  eq(schema.process._deleted, sql`0`),
                  inArray(schema.processState.processId, processIds),
                ),
              ),
          )

          const rows = yield* db
            .with(rankedExecutions)
            .select({
              processId: rankedExecutions.processId,
              orgUnitId: rankedExecutions.orgUnitId,
              createdAt: rankedExecutions.createdAt,
              finishedAt: rankedExecutions.finishedAt,
            })
            .from(rankedExecutions)
            .where(lte(rankedExecutions.rowNum, sampleSize))

          return rows.map(
            (row): ExecutionTimestampPair => ({
              processId: row.processId,
              orgUnitId: row.orgUnitId,
              createdAt: row.createdAt,
              finishedAt: row.finishedAt,
            }),
          )
        }),
    }
  }),
)
