import { Context, Data, type DateTime, type Effect, Schema } from "effect"
import type { SqlError } from "effect/sql/SqlError"
import type { RequestTime } from "@pf/request-time"
import type { UserDetails } from "./user-details"

/**
 * Error thrown when a step lookup by path fails to find a matching record.
 *
 * This occurs when inserting a process state with a start step path
 * that does not exist in the database.
 */
export class StepNotFoundError extends Data.TaggedError("StepNotFoundError")<{
  readonly path: string
  readonly message: string
}> {}

export const TriggerDetails = Schema.Struct({
  triggerId: Schema.String,
  processPath: Schema.String,
  eventReference: Schema.String,
  source: Schema.Record(Schema.String, Schema.String),
  status: Schema.Literals([
    "Pending",
    "Retrying",
    "Failed",
    "Filtered",
    "Started",
  ]),
  acceptedAt: Schema.String,
  lastAttemptAt: Schema.NullOr(Schema.String),
  retryCount: Schema.Number,
  transientFailures: Schema.Number,
  queuedRevision: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  history: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      status: Schema.String,
      error: Schema.NullOr(Schema.String),
    }),
  ),
})
export type TriggerDetails = typeof TriggerDetails.Type
export interface TriggerAttempt {
  readonly id: string
  readonly attemptRevision: number
  readonly nextAttemptAt: DateTime.Utc | null
  readonly attemptDetails: TriggerDetails
}
export const decodeTriggerAttempt = (
  row: Omit<TriggerAttempt, "attemptDetails"> & { attemptDetails: unknown },
): TriggerAttempt => ({
  ...row,
  attemptDetails: Schema.decodeUnknownSync(TriggerDetails)(row.attemptDetails),
})

export type ProcessState = Record<string, unknown>

export interface ProcessExecutionStartInfo {
  readonly executionId: string
  readonly withoutWaiting?: boolean
  readonly processId: string
  readonly stepId: string
  readonly startStepPath: string
  readonly state: ProcessState
}

/**
 * Service providing process execution operations.
 */
export class ProcessExecutionOperations extends Context.Service<
  ProcessExecutionOperations,
  {
    readonly insertAttempt: (
      row: TriggerAttempt,
    ) => Effect.Effect<boolean, SqlError>
    readonly updateAttempt: (
      row: TriggerAttempt,
    ) => Effect.Effect<boolean, SqlError>
    readonly getAttempt: (
      id: string,
    ) => Effect.Effect<TriggerAttempt | undefined, SqlError>
    readonly dueAttempts: (
      now: DateTime.Utc,
    ) => Effect.Effect<readonly TriggerAttempt[], SqlError>
    readonly listAttempts: (window: {
      offset: number
      limit: number
    }) => Effect.Effect<readonly TriggerAttempt[], SqlError>
    /**
     * Insert a new process execution state record.
     * Returns the generated processStateId and the step ID.
     */
    readonly insertProcessState: (
      processId: string,
      startStepPath: string,
      state: ProcessState,
      startedByExternalParticipantId?: string,
      startedByRoleId?: string,
    ) => Effect.Effect<
      { processStateId: string; stepId: string },
      SqlError | StepNotFoundError,
      RequestTime | UserDetails
    >

    /**
     * Insert a new process execution record.
     * Returns the persisted executionId.
     */
    readonly insertProcessExecution: (
      processStateId: string,
      executionId?: string,
      withoutWaiting?: boolean,
    ) => Effect.Effect<string, SqlError, RequestTime | UserDetails>

    /** Record the trigger origin only if the named Service Account created this run. */
    readonly attributeServiceAccountStart: (
      executionId: string,
      clientId: string,
    ) => Effect.Effect<boolean, SqlError, RequestTime | UserDetails>

    /**
     * Load the persisted start details for an execution.
     * Returns null when the execution does not exist.
     */
    readonly getProcessExecutionStartInfo: (
      executionId: string,
    ) => Effect.Effect<ProcessExecutionStartInfo | null, SqlError>
  }
>()("@pf/graphql-db-operations/ProcessExecutionOperations") {}
