import { createHash } from "node:crypto"
import { QueueService } from "@processfocus/runtime"
import { DateTime, Effect } from "effect"
import { AuthorizationService, Execution } from "@pf/auth-policy"
import {
  FlowExecutionOperations,
  ProcessExecutionOperations,
  type TriggerAttempt,
  type TriggerDetails,
} from "@pf/graphql-db-operations"
import { InputValidationError, NotAuthorized } from "@pf/graphql-schema/errors"
import {
  OrganisationProvider,
  type TriggerEvent,
  isCronTriggerId,
  normalizePath,
  processTriggers,
} from "@pf/process"
import { startScheduledProcess, startTriggeredProcess } from "../commands"
import { buildPrincipal } from "./authorization"
import { resolveOccurrence } from "./cron-trigger"
import type { ExecutionIdentity } from "./identity"
import { recoverTriggerDispatch } from "./process-operations"

export const TRIGGER_START_QUEUE = "trigger-start"

// The row is the outbox. A lost send or interrupted worker becomes eligible
// again after the lease. Keep the queued revision stable across resends;
// the row revision fences concurrent claims and commits.
const leaseSeconds = 120
const providerTimeoutSeconds = 90
// Each delay is a minimum: the first recovery sweep after it expires republishes the job.
const backoffSeconds = [10, 60, 300]
const lease = (now: DateTime.Utc) =>
  DateTime.add(now, { seconds: leaseSeconds })
const publish = (id: string, revision: number) =>
  Effect.gen(function* () {
    const queue = yield* QueueService
    yield* queue
      .enqueue(TRIGGER_START_QUEUE, { id, revision })
      .pipe(
        Effect.catch(() =>
          Effect.logWarning("Trigger start queued for recovery", { id }),
        ),
      )
  })

/** Trusted, verified provider intake. The database belongs to one Organisation. */
export const acceptTriggerEvent = (
  registration: { readonly triggerId: string },
  event: TriggerEvent,
) =>
  Effect.gen(function* () {
    const { organisation } = yield* OrganisationProvider
    const trigger = processTriggers(organisation).find(
      (candidate) => candidate === registration,
    )
    if (!trigger?.resolve)
      return yield* new NotAuthorized({
        action: "start",
        resource: "Process Trigger",
        message: "No active Process Trigger binding",
      })
    const triggerId = registration.triggerId
    const id =
      "pex-" +
      createHash("sha256")
        .update(JSON.stringify([triggerId, event.eventReference]))
        .digest("hex")
        .slice(0, 36)
    yield* admitTriggerEvent({
      id,
      triggerId,
      processPath: normalizePath(trigger.start.process.node.path),
      eventReference: event.eventReference,
      source: event.source,
    })
    return id
  })

/** Trusted clock adapter. Supply getCronBindingFingerprint(entry, organisationTimeZone). */
export const acceptScheduledEvent = (event: {
  readonly scheduleFingerprint: string
  readonly scheduledFor: string
}) =>
  Effect.gen(function* () {
    const { organisation } = yield* OrganisationProvider
    if (
      Object.keys(event).some(
        (key) => key !== "scheduleFingerprint" && key !== "scheduledFor",
      )
    )
      return yield* Effect.fail("binding")
    const occurrence = yield* resolveOccurrence(
      organisation,
      event.scheduleFingerprint,
      event.scheduledFor,
    )
    if (!(yield* admitTriggerEvent(occurrence))) {
      // The legacy ID omits the inherited zone and starting Step. Only
      // acknowledge a replay if the original binding is still the same.
      const db = yield* ProcessExecutionOperations
      const stored = (yield* db.getAttempt(occurrence.id))?.attemptDetails
      if (
        !stored ||
        stored.triggerId !== occurrence.triggerId ||
        stored.processPath !== occurrence.processPath ||
        stored.eventReference !== occurrence.eventReference ||
        stored.source["scheduleFingerprint"] !==
          occurrence.source.scheduleFingerprint ||
        stored.source["startStepPath"] !== occurrence.source.startStepPath
      )
        return yield* Effect.fail("binding")
    }
    return occurrence.id
  })

const admitTriggerEvent = ({
  id,
  triggerId,
  processPath,
  eventReference,
  source,
}: TriggerEvent & { id: string; triggerId: string; processPath: string }) =>
  Effect.gen(function* () {
    if (
      !eventReference.trim() ||
      eventReference.length > 1024 ||
      Object.keys(source).length > 16 ||
      Object.entries(source).some(
        ([key, value]) =>
          key.length > 64 || typeof value !== "string" || value.length > 1024,
      )
    )
      return yield* new InputValidationError({
        errors: [
          {
            field: "source",
            message: "Provide a valid event ID and short provider references",
          },
        ],
      })
    const db = yield* ProcessExecutionOperations
    const now = yield* DateTime.now
    const inserted = yield* db.insertAttempt({
      id,
      attemptRevision: 0,
      nextAttemptAt: lease(now),
      attemptDetails: {
        triggerId,
        eventReference,
        source,
        processPath,
        status: "Pending",
        queuedRevision: 0,
        acceptedAt: DateTime.formatIso(now),
        lastAttemptAt: null,
        retryCount: 0,
        transientFailures: 0,
        error: null,
        history: [],
      },
    })
    if (inserted) yield* publish(id, 0)
    return inserted
  })

const schedule = (row: TriggerAttempt) =>
  Effect.gen(function* () {
    const db = yield* ProcessExecutionOperations
    const queuedRevision =
      row.attemptDetails.queuedRevision ?? row.attemptRevision + 1
    if (
      !(yield* db.updateAttempt({
        ...row,
        attemptDetails: { ...row.attemptDetails, queuedRevision },
        nextAttemptAt: lease(yield* DateTime.now),
      }))
    )
      return false
    yield* publish(row.id, queuedRevision)
    return true
  })

export const recoverTriggerStarts = (onSelected?: (count: number) => void) =>
  Effect.gen(function* () {
    const db = yield* ProcessExecutionOperations
    const due = yield* db.dueAttempts(yield* DateTime.now)
    onSelected?.(due.length)
    yield* Effect.forEach(due, schedule, { discard: true })
    return due.length
  })

export const attemptResource = (row: TriggerAttempt) =>
  new Execution(row.id, null, row.attemptDetails.processPath, [])

export const retryFailedTrigger = (id: string, identity: ExecutionIdentity) =>
  Effect.gen(function* () {
    const principal = yield* buildPrincipal(identity)
    const auth = yield* AuthorizationService
    const db = yield* ProcessExecutionOperations
    const row = yield* db.getAttempt(id)
    if (row?.attemptDetails.status !== "Failed") return false
    const resource = attemptResource(row)
    if (
      !(yield* auth.canViewExecution(principal, resource)) ||
      !(yield* auth.canRestartExecution(principal, resource))
    )
      return false
    return yield* schedule({
      ...row,
      attemptDetails: {
        ...row.attemptDetails,
        status: "Retrying",
        transientFailures: 0,
        error: null,
      },
    })
  })

const failure = (error: unknown) => {
  if (error instanceof NotAuthorized)
    return "Check the trigger's Cedar start permission and target."
  if (error instanceof InputValidationError || error === "mapping")
    return "Check the mapping against the starting Step's required input."
  if (error === "submission")
    return "Check the starting Step's submission logic, then retry."
  if (error === "binding")
    return "Restore the original trigger binding and process target."
  if (error === "unavailable")
    return "Check the provider configuration and original event references."
  return "Check provider availability and runtime connectivity, then retry."
}

export const processTriggerStart = ({
  id,
  revision,
}: {
  id: string
  revision: number
}) =>
  Effect.gen(function* () {
    const db = yield* ProcessExecutionOperations
    const row = yield* db.getAttempt(id)
    if (
      !row ||
      row.attemptDetails.queuedRevision !== revision ||
      row.nextAttemptAt === null
    )
      return
    const now = yield* DateTime.now
    const details = row.attemptDetails
    const current = {
      ...details,
      queuedRevision: null,
      lastAttemptAt: DateTime.formatIso(now),
      retryCount: details.retryCount + (details.lastAttemptAt ? 1 : 0),
    }
    if (
      !(yield* db.updateAttempt({
        ...row,
        attemptDetails: current,
        nextAttemptAt: lease(now),
      }))
    )
      return

    const outcome = (
      status: TriggerDetails["status"],
      error: string | null = null,
      nextAttemptAt: DateTime.Utc | null = null,
    ): TriggerAttempt => ({
      id,
      attemptRevision: row.attemptRevision + 1,
      nextAttemptAt,
      attemptDetails: {
        ...current,
        status,
        error,
        transientFailures: current.transientFailures + (nextAttemptAt ? 1 : 0),
        history: [
          ...current.history,
          { at: current.lastAttemptAt, status, error },
        ],
      },
    })
    const resolveProvider = Effect.gen(function* () {
      const { organisation } = yield* OrganisationProvider
      const registrations = yield* Effect.try({
        try: () => processTriggers(organisation),
        catch: () => "binding",
      })
      const trigger = registrations.find(
        (t) => t.triggerId === current.triggerId,
      )
      if (
        !trigger?.resolve ||
        normalizePath(trigger.start.process.node.path) !== current.processPath
      )
        return yield* Effect.fail("binding")
      // Provider work is deliberately outside the replayable start transaction.
      const resolve = trigger.resolve
      const input = yield* Effect.suspend(() =>
        resolve({
          source: { ...current.source },
          eventReference: current.eventReference,
        }),
      ).pipe(
        // Leave time to persist the retry before recovery can reclaim this revision.
        Effect.timeoutOrElse({
          duration: { seconds: providerTimeoutSeconds },
          orElse: () => Effect.fail("transient" as const),
        }),
        Effect.catchDefect(() => Effect.fail("mapping")),
      )
      return input === null ? null : { trigger, input }
    })
    const run = Effect.gen(function* () {
      const provider = isCronTriggerId(current.triggerId)
        ? undefined
        : yield* resolveProvider
      if (provider === null) {
        yield* db.updateAttempt(outcome("Filtered"))
        return
      }
      const dispatch = yield* FlowExecutionOperations
      const admission = { attempt: outcome("Started"), dispatch }
      const start = provider
        ? startTriggeredProcess(
            provider.trigger,
            { ...provider.input },
            current.eventReference,
            admission,
          )
        : startScheduledProcess(admission)
      yield* start.pipe(Effect.catchDefect(() => Effect.fail("submission")))
      yield* recoverTriggerDispatch(id).pipe(
        Effect.catch(() =>
          Effect.logWarning("Trigger dispatch deferred to outbox recovery", {
            id,
          }),
        ),
      )
    })
    yield* run.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          const delay = backoffSeconds[current.transientFailures]
          const transient =
            error === "transient" ||
            (typeof error === "object" &&
              error !== null &&
              "_tag" in error &&
              ["SqlError", "EnqueueError"].includes(String(error._tag)))
          const next =
            transient && delay
              ? DateTime.add(yield* DateTime.now, { seconds: delay })
              : null
          yield* db.updateAttempt(
            outcome(next ? "Retrying" : "Failed", failure(error), next),
          )
        }),
      ),
    )
  })
