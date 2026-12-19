import { createHash } from "node:crypto"
import { Effect, Option, type Schema } from "effect"
import {
  AnonymousPagePrincipal,
  AuthorizationError,
  CurrentPrincipal,
  DatabaseTransferTargets,
  DeploymentExecutionAccess,
  ServiceAccountPrincipal,
  TriggerPrincipal,
  type UserPrincipal,
  WorkloadTarget,
  federatedEvidence,
} from "@pf/auth-policy"
import {
  ProcessQueries,
  type ProcessState,
  StepCompletionOperations,
  StepRoleQueries,
  UserDetails,
} from "@pf/graphql-db-operations"
import { InputValidationError, NotAuthorized } from "@pf/graphql-schema/errors"
import {
  OrganisationProvider,
  type ProcessTrigger,
  anonymousPages,
  isForm,
  normalizePath,
  processTriggers,
} from "@pf/process"
import {
  checkScheduleModeAuthorization,
  checkStepAuthorization,
  checkStepForPrincipal,
} from "./lib/authorization"
import { resolveOccurrence } from "./lib/cron-trigger"
import type { ExecutionIdentity } from "./lib/identity"
import {
  isProviderUserSession,
  isServiceAccountSession,
  processStartTriggerForSession,
} from "./lib/identity"
import {
  type TriggerAdmission,
  completeStep,
  startProcessExecution,
  startProcess as submitStartForm,
} from "./lib/process-operations"
import { type TodoActor, authorizeTodo } from "./lib/todo-admission"

export type { TodoActor } from "./lib/todo-admission"

export interface StartProcessCommand {
  readonly processPath: string
  /** Omit for a no-input start; supplying even {} submits a Form's callbacks.
   * Field-bearing Forms always validate. System starts retain initial state.
   */
  readonly input?: ProcessState
  readonly identity: ExecutionIdentity
  readonly executionId?: string
  readonly withoutWaiting?: boolean
}

const resolveStart = (processPath: string) =>
  Effect.gen(function* () {
    const { organisation } = yield* OrganisationProvider
    const queries = yield* ProcessQueries
    const path = normalizePath(processPath)
    const model = organisation
      .processes()
      .find((process) => normalizePath(process.node.path) === path)
    const starts = model?.startNodes() ?? []
    const step = starts[0]
    const rows = yield* queries.queryAllProcesses
    const process = rows.find((row) => row.path === path)
    if (!process || !step || starts.length !== 1)
      return yield* new NotAuthorized({
        action: "start",
        resource: path,
        message: "Process start is not available",
      })
    return {
      process,
      step,
      path,
      stepPath: normalizePath(step.node.path),
      cronStart: Boolean(model?.props.cron && step.isSystemStep),
    }
  })

/**
 * Check the live starting Step without submitting a form or starting work.
 * Only denials become false; lookup and policy evaluation errors propagate.
 */
export const canCompleteProcessStart = (
  principal: UserPrincipal | ServiceAccountPrincipal,
  processPath: string,
) =>
  Effect.gen(function* () {
    const { stepPath } = yield* resolveStart(processPath)
    const queries = yield* StepRoleQueries
    const info = yield* queries.queryRolePathsByStepPath(stepPath)
    if (!info.startsProcess) return false
    yield* checkStepForPrincipal(principal, stepPath, info, "complete")
    return true
  }).pipe(Effect.catchTag("NotAuthorized", () => Effect.succeed(false)))

export const startProcess = (command: StartProcessCommand) => runStart(command)

/** Trusted adapter boundary. Event data is only ever submitted as process input. */
export const startTriggeredProcess = <TInput extends object>(
  registration: ProcessTrigger<TInput>,
  input: NoInfer<TInput> & ProcessState,
  eventReference: string,
  admission?: TriggerAdmission,
) =>
  Effect.gen(function* () {
    const { organisation } = yield* OrganisationProvider
    const registrations = yield* Effect.try({
      try: () => processTriggers(organisation),
      catch: () =>
        new NotAuthorized({
          action: "start",
          resource: "Process Trigger",
          message: "Invalid Process Trigger configuration",
        }),
    })
    const trigger = registrations.find(
      (candidate) => candidate === registration,
    )
    if (!trigger)
      return yield* new NotAuthorized({
        action: "start",
        resource: "Process Trigger",
        message: "Process Trigger is not registered",
      })
    if (
      typeof eventReference !== "string" ||
      eventReference.length > 1024 ||
      !eventReference.trim()
    )
      return yield* new InputValidationError({
        errors: [
          {
            field: "eventReference",
            message:
              "Provide a non-blank event reference of at most 1024 UTF-16 code units",
          },
        ],
      })
    return yield* runTrigger(
      trigger.triggerId,
      trigger.start.process.node.path,
      input,
      eventReference,
      admission,
    )
  })

/** Re-resolve the accepted schedule on every delivery, including operator retries. */
export const startScheduledProcess = (admission: TriggerAdmission) =>
  Effect.gen(function* () {
    const { organisation } = yield* OrganisationProvider
    const { id, attemptDetails: details } = admission.attempt
    const occurrence = yield* resolveOccurrence(
      organisation,
      details.source["scheduleFingerprint"],
      details.eventReference,
    )
    if (
      id !== occurrence.id ||
      details.triggerId !== occurrence.triggerId ||
      details.processPath !== occurrence.processPath ||
      details.source["startStepPath"] !== occurrence.source.startStepPath
    )
      return yield* Effect.fail("binding")
    return yield* runTrigger(
      occurrence.triggerId,
      occurrence.processPath,
      {},
      occurrence.eventReference,
      admission,
    )
  })

const runTrigger = (
  triggerId: string,
  processPath: string,
  input: ProcessState,
  eventReference: string,
  admission?: TriggerAdmission,
) =>
  Effect.gen(function* () {
    const principal = new TriggerPrincipal(triggerId)
    const origin = { triggerId, eventReference }
    const result = yield* runStart(
      {
        processPath,
        identity: { session: undefined, userId: undefined },
        input,
      },
      principal,
      admission,
    ).pipe(
      Effect.provideService(UserDetails, {
        by: `pf:trigger:${JSON.stringify(origin)}`,
        id: null,
      }),
      Effect.provideService(CurrentPrincipal, null),
    )
    return { ...result, origin }
  })

const runStart = (
  command: StartProcessCommand,
  trigger?: TriggerPrincipal,
  admission?: TriggerAdmission,
) =>
  Effect.gen(function* () {
    const { process, step, path, stepPath, cronStart } = yield* resolveStart(
      command.processPath,
    )
    const session = command.identity.session
    const targets = yield* Effect.serviceOption(DatabaseTransferTargets)
    const transferTarget =
      isServiceAccountSession(session) && Option.isSome(targets)
        ? yield* targets.value.resolveStart(
            path,
            command.input ?? {},
            session.clientId,
          )
        : undefined
    const grants = isServiceAccountSession(session)
      ? federatedEvidence(ServiceAccountPrincipal.fromSession(session))?.grants
      : undefined
    const access = yield* Effect.serviceOption(DeploymentExecutionAccess)
    const target =
      transferTarget ??
      (grants && Option.isSome(access)
        ? yield* access.value.resolve(path, { input: command.input })
        : undefined)
    const rolePath = yield* checkStepAuthorization(
      command.identity,
      stepPath,
      "complete",
      cronStart && !trigger ? { cronStart: true } : undefined,
      trigger,
    ).pipe(Effect.provideService(WorkloadTarget, target))
    yield* checkScheduleModeAuthorization(
      command.identity,
      path,
      command.withoutWaiting ?? false,
    )
    const options = {
      ...(admission ? { admission, executionId: admission.attempt.id } : {}),
      ...(command.executionId === undefined
        ? {}
        : { executionId: command.executionId }),
      withoutWaiting: command.withoutWaiting ?? false,
      // For a Trigger the tested role describes the Step, not the actor.
      ...(trigger
        ? { triggerOrigin: trigger.triggerId }
        : rolePath
          ? { completingRolePath: rolePath }
          : {}),
      trigger: processStartTriggerForSession(command.identity.session),
    }
    // GraphQL no-input starts omit input; the runner explicitly submits even {}.
    // Omitting input never bypasses validation of a field-bearing Form.
    return yield* isForm(step) &&
    (command.input !== undefined || Object.keys(step.output ?? {}).length > 0)
      ? submitStartForm(
          process.id,
          path,
          stepPath,
          target
            ? {
                ...command.input,
                projectId: target.projectId,
                environmentId: target.environmentId,
              }
            : (command.input ?? {}),
          step.submissionEffectSchema,
          step,
          command.identity,
          options,
        )
      : startProcessExecution(process.id, path, stepPath, command.input ?? {}, {
          ...options,
          enqueueStartSystemStep: step.isSystemStep,
          validateActivation: step.process.props.validateActivation,
        })
  })

export const completeTodo = (command: {
  readonly todoId: string
  readonly input: ProcessState
  readonly actor: TodoActor
  readonly expectedStepPath?: string
  readonly completionFingerprint?: string
}): Effect.Effect<
  Effect.Success<ReturnType<typeof completeStep>>,
  Effect.Error<ReturnType<typeof completeStep>> | NotAuthorized,
  Effect.Services<ReturnType<typeof completeStep>> | OrganisationProvider
> =>
  Effect.gen(function* () {
    yield* authorizeTodo(command.todoId, command.actor)
    const operations = yield* StepCompletionOperations
    const todo = yield* operations.queryTodoForCompletionById(command.todoId)
    const { organisation } = yield* OrganisationProvider
    const form = todo ? organisation.formByPath(todo.targetStepPath) : undefined
    if (
      !form ||
      (command.expectedStepPath !== undefined &&
        normalizePath(command.expectedStepPath) !==
          normalizePath(form.node.path))
    )
      return yield* new NotAuthorized({
        action: "complete",
        resource: command.todoId,
        message: "Not authorized to complete step",
      })
    return yield* completeStep(
      command.todoId,
      command.input,
      form,
      form.submissionEffectSchema,
      command.actor.identity,
      {
        actor: command.actor,
        ...(command.completionFingerprint === undefined
          ? {}
          : { completionFingerprint: command.completionFingerprint }),
        ...(command.actor.kind === "public-completion"
          ? {
              source: "public" as const,
              ...(command.actor.capability.externalParticipantEmail
                ? {
                    externalParticipantEmail:
                      command.actor.capability.externalParticipantEmail,
                  }
                : {}),
            }
          : {}),
      },
    )
  })

const isJsonArray = (
  value: Schema.JsonObject | Schema.JsonArray,
): value is Schema.JsonArray => Array.isArray(value)

const orderJson = (value: Schema.Json): Schema.Json => {
  if (value === null || typeof value !== "object") return value
  if (isJsonArray(value)) return value.map(orderJson)
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => [key, orderJson(item)]),
  )
}

export const completeTodoFromChat = (command: {
  readonly todoId: string
  readonly input: Schema.JsonObject
  readonly identity: ExecutionIdentity
}): ReturnType<typeof completeTodo> =>
  Effect.gen(function* () {
    const { todoId, input, identity } = command
    if (!identity.subject || !isProviderUserSession(identity.session))
      return yield* new NotAuthorized({
        action: "complete",
        resource: todoId,
        message:
          "A Provider User or Delegation is required to complete this To-Do.",
      })
    // A human can recover across sign-ins; an app can recover only its own generation.
    const actor = identity.session.delegation
      ? [identity.session.userId, identity.session.delegation.generationId]
      : identity.session.userId
    const completionFingerprint = createHash("sha256")
      .update(JSON.stringify([actor, todoId, orderJson(input)]))
      .digest("hex")
    return yield* completeTodo({
      todoId,
      input,
      actor: { kind: "authenticated", identity },
      completionFingerprint,
    })
  })

const unavailablePage = () =>
  new NotAuthorized({
    action: "anonymousPage",
    resource: "Anonymous Page",
    message: "This page is not available.",
  })

/** Resolve current registration and live Step before any page data or form effects. */
export const resolveAnonymousPage = (address: string) =>
  Effect.gen(function* () {
    const { organisation } = yield* OrganisationProvider
    const matches = anonymousPages(organisation).filter(
      (page) => page.config.address === address,
    )
    const page = matches[0]
    if (!address || !page || matches.length !== 1)
      return yield* unavailablePage()
    const start = yield* resolveStart(page.form.process.node.path)
    if (start.step !== page.form) return yield* unavailablePage()
    const queries = yield* StepRoleQueries
    const info = yield* queries.queryRolePathsByStepPath(start.stepPath)
    if (!info.startsProcess) return yield* unavailablePage()
    yield* checkStepForPrincipal(
      new AnonymousPagePrincipal(start.stepPath),
      start.stepPath,
      info,
      "complete",
    )
    return { ...start, ...page }
  }).pipe(
    Effect.catchTags({
      NotAuthorized: () => Effect.fail(unavailablePage()),
      AuthorizationError: () =>
        Effect.fail(
          new AuthorizationError({ message: "Page authorization failed." }),
        ),
    }),
  )

export const submitAnonymousPage = (command: {
  readonly address: string
  readonly input: ProcessState
}) =>
  Effect.gen(function* () {
    const { process, path, stepPath, form } = yield* resolveAnonymousPage(
      command.address,
    )
    return yield* submitStartForm(
      process.id,
      path,
      stepPath,
      command.input,
      form.submissionEffectSchema,
      form,
      { session: undefined, userId: undefined },
      { trigger: "human" },
    ).pipe(
      Effect.provideService(UserDetails, { by: "Anonymous Page", id: null }),
      Effect.provideService(CurrentPrincipal, null),
    )
  })
