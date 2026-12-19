import { and, desc, eq, inArray, lte } from "drizzle-orm"
import { Effect, Layer } from "effect"
import * as schema from "@pf/drizzle-postgres"
import {
  ProcessExecutionOperations,
  StepNotFoundError,
  decodeTriggerAttempt,
  getUserDetails,
  returnedRow,
  stateWriterPatch,
} from "@pf/graphql-db-operations"
import { getRequestTime } from "@pf/request-time"
import { TypedPostgresDrizzle } from "@pf/service-drizzle-postgres"

/**
 * Live implementation of ProcessExecutionOperations service for Postgres.
 */
export const PostgresProcessExecutionOperationsLive = Layer.effect(
  ProcessExecutionOperations,
  Effect.gen(function* () {
    const db = yield* TypedPostgresDrizzle

    const attempts = schema.triggerStartAttempt
    const active = eq(attempts._deleted, false)
    return {
      insertAttempt: (row) =>
        db
          .insert(attempts)
          .values(row)
          .onConflictDoNothing()
          .returning({ id: attempts.id })
          .pipe(Effect.map((rows) => rows.length === 1)),
      updateAttempt: ({ id, attemptRevision, attemptDetails, nextAttemptAt }) =>
        db
          .update(attempts)
          .set({
            attemptRevision: attemptRevision + 1,
            attemptDetails,
            nextAttemptAt,
          })
          .where(
            and(
              active,
              eq(attempts.id, id),
              eq(attempts.attemptRevision, attemptRevision),
            ),
          )
          .returning({ id: attempts.id })
          .pipe(Effect.map((rows) => rows.length === 1)),
      getAttempt: (id) =>
        db
          .select()
          .from(attempts)
          .where(and(active, eq(attempts.id, id)))
          .pipe(Effect.map(([row]) => row && decodeTriggerAttempt(row))),
      dueAttempts: (now) =>
        db
          .select()
          .from(attempts)
          .where(and(active, lte(attempts.nextAttemptAt, now)))
          .orderBy(attempts.nextAttemptAt)
          .limit(100)
          .pipe(Effect.map((rows) => rows.map(decodeTriggerAttempt))),
      listAttempts: ({ offset, limit }) =>
        db
          .select()
          .from(attempts)
          .where(active)
          .orderBy(desc(attempts.createdAt), attempts.id)
          .limit(limit)
          .offset(offset)
          .pipe(Effect.map((rows) => rows.map(decodeTriggerAttempt))),
      insertProcessState: (
        processId: string,
        startStepPath: string,
        state: Record<string, unknown>,
        startedByExternalParticipantId?: string,
        startedByRoleId?: string,
      ) =>
        Effect.gen(function* () {
          const requestTime = yield* getRequestTime()
          const userDetails = yield* getUserDetails()

          // Look up the step by path to get its id
          const stepResult = yield* db
            .select({ id: schema.step.id, roleId: schema.step.roleId })
            .from(schema.step)
            .where(
              and(
                eq(schema.step.path, startStepPath),
                eq(schema.step._deleted, false),
              ),
            )
            .limit(1)

          const stepRow = stepResult[0]
          if (!stepRow) {
            return yield* new StepNotFoundError({
              path: startStepPath,
              message: `Step not found for path: ${startStepPath}`,
            })
          }

          const result = yield* db
            .insert(schema.processState)
            .values({
              processId,
              startStepId: stepRow.id,
              // Starting a System Step supplies input, not its output.
              stateWriters: stepRow.roleId
                ? stateWriterPatch(state, startStepPath)
                : null,
              state,
              startedByUserId:
                startedByExternalParticipantId === undefined
                  ? userDetails.id
                  : null,
              ...(startedByExternalParticipantId !== undefined
                ? { startedByExternalParticipantId }
                : {}),
              ...(startedByRoleId !== undefined ? { startedByRoleId } : {}),
              createdAt: requestTime,
              updatedAt: requestTime,
              createdBy: userDetails.by,
              updatedBy: userDetails.by,
            })
            .returning({ id: schema.processState.id })

          const row = yield* returnedRow(result)
          return { processStateId: row.id, stepId: stepRow.id }
        }),

      insertProcessExecution: (
        processStateId: string,
        executionId?: string,
        withoutWaiting = false,
      ) =>
        Effect.gen(function* () {
          const requestTime = yield* getRequestTime()
          const userDetails = yield* getUserDetails()

          // Serialize attachment with guarded draft updates/deletes.
          yield* db
            .select({ id: schema.processState.id })
            .from(schema.processState)
            .where(eq(schema.processState.id, processStateId))
            .for("update")

          const result = yield* db
            .insert(schema.processExecution)
            .values({
              ...(executionId !== undefined ? { id: executionId } : {}),
              processStateId,
              withoutWaiting,
              createdAt: requestTime,
              updatedAt: requestTime,
              createdBy: userDetails.by,
              updatedBy: userDetails.by,
            })
            .returning({ id: schema.processExecution.id })

          return (yield* returnedRow(result)).id
        }),

      attributeServiceAccountStart: (executionId, clientId) =>
        Effect.gen(function* () {
          const { by } = yield* getUserDetails()
          const execution = schema.processExecution
          const actors = db
            .select({ id: schema.user.id })
            .from(schema.user)
            .where(
              and(
                eq(schema.user.provider, "client_credentials"),
                eq(schema.user.sub, clientId),
              ),
            )
          const rows = yield* db
            .update(execution)
            .set({
              createdBy: by,
              updatedBy: by,
              updatedAt: yield* getRequestTime(),
            })
            .where(
              and(
                eq(execution.id, executionId),
                eq(execution._deleted, false),
                inArray(execution.createdBy, actors),
              ),
            )
            .returning({ id: execution.id })
          return rows.length === 1
        }),

      getProcessExecutionStartInfo: (executionId: string) =>
        Effect.gen(function* () {
          const result = yield* db
            .select({
              executionId: schema.processExecution.id,
              withoutWaiting: schema.processExecution.withoutWaiting,
              processId: schema.processState.processId,
              stepId: schema.step.id,
              startStepPath: schema.step.path,
              state: schema.processState.state,
            })
            .from(schema.processExecution)
            .innerJoin(
              schema.processState,
              and(
                eq(
                  schema.processExecution.processStateId,
                  schema.processState.id,
                ),
                eq(schema.processState._deleted, false),
              ),
            )
            .innerJoin(
              schema.step,
              and(
                eq(schema.processState.startStepId, schema.step.id),
                eq(schema.step._deleted, false),
              ),
            )
            .where(
              and(
                eq(schema.processExecution.id, executionId),
                eq(schema.processExecution._deleted, false),
              ),
            )
            .limit(1)

          const row = result[0]
          if (!row) {
            return null
          }

          return {
            executionId: row.executionId,
            withoutWaiting: row.withoutWaiting,
            processId: row.processId,
            stepId: row.stepId,
            startStepPath: row.startStepPath,
            state: row.state as Record<string, unknown>,
          }
        }),
    }
  }),
)
