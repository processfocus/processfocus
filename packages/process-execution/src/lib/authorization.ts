import { Effect, Option } from "effect"
import {
  type AnonymousPagePrincipal,
  Step as AuthStep,
  type AuthorizationError,
  AuthorizationService,
  type CronStartContext,
  DelegationPrincipal,
  FormField,
  ProcessRef,
  ProviderUserPrincipal,
  PublicLinkPrincipal,
  ServiceAccountPrincipal,
  type TriggerPrincipal,
  type UserPrincipal,
  isGeneratedStartPrincipal,
  isUserPrincipal,
} from "@pf/auth-policy"
import {
  ProviderUserQueries,
  type ProviderUserRow,
  StepCompletionOperations,
  type StepRoleInfo,
  StepRoleQueries,
  type TodoRow,
  type TodoWithStepInfo,
  collectRolePathsToTry,
} from "@pf/graphql-db-operations"
import { NoProviderUserID, NotAuthorized } from "@pf/graphql-schema/errors"
import { OrganisationProvider, normalizePath } from "@pf/process"
import type { RequestTime } from "@pf/request-time"
import {
  type ExecutionIdentity,
  hasDelegation,
  isProviderUserSession,
  isServiceAccountSession,
} from "./identity"

const getProcessPathFromStepPath = (path: string) =>
  path.slice(0, path.lastIndexOf("/"))

/** Keep the exact accepted session: workload evidence is bound to its object identity. */
export const principalFromSession = (
  session: ExecutionIdentity["session"],
):
  | ProviderUserPrincipal
  | DelegationPrincipal
  | ServiceAccountPrincipal
  | null => {
  if (hasDelegation(session)) {
    if (!isProviderUserSession(session) || !session.delegation) return null
    return new DelegationPrincipal(session.delegation.id, {
      owner: session.email,
      name: session.delegation.name,
      viewOnly: session.delegation.viewOnly,
      roles: session.roles,
      orgUnitId: session.orgUnitPath,
    })
  }
  if (isServiceAccountSession(session))
    return ServiceAccountPrincipal.fromSession(session)
  if (!isProviderUserSession(session) || !session.email) return null
  return new ProviderUserPrincipal(session.email, {
    roles: session.roles,
    orgUnitId: session.orgUnitPath ?? session.orgUnitId ?? "",
  })
}

export const buildPrincipal = (
  context: ExecutionIdentity,
): Effect.Effect<
  ProviderUserPrincipal | DelegationPrincipal | ServiceAccountPrincipal,
  NoProviderUserID
> => {
  const principal = principalFromSession(context.session)
  return principal
    ? Effect.succeed(principal)
    : Effect.fail(
        new NoProviderUserID({
          message: hasDelegation(context.session)
            ? "Delegation principal validation is required"
            : "User ID not found in context",
        }),
      )
}

/** Resolve the represented identity once per lookup or submission, never from a field value. */
export const providerUserSelection = (context: ExecutionIdentity) =>
  Effect.gen(function* () {
    const queries = yield* ProviderUserQueries
    const auth = yield* AuthorizationService
    const principal = yield* buildPrincipal(context)
    const represented =
      isUserPrincipal(principal) && context.userId
        ? Option.getOrUndefined(
            yield* queries.queryProviderUserByUserId(context.userId),
          )
        : undefined

    const representedEmail =
      "owner" in principal ? principal.owner.id : principal.uid.id

    const allows = (target: ProviderUserRow, roles: readonly string[]) => {
      if (roles.length === 0) return Effect.succeed(false)
      return auth.canActOnBehalfOf(
        principal,
        new ProviderUserPrincipal(target.email, {
          roles,
          orgUnitId: target.orgUnitPath,
        }),
        represented?.id === target.id && representedEmail === target.email
          ? "selectSelf"
          : "actOnBehalfOf",
      )
    }

    const resolve = (value: string) =>
      Effect.gen(function* () {
        if (!value) return undefined
        const target =
          Option.getOrUndefined(
            yield* queries.queryProviderUserByEmail(value),
          ) ??
          Option.getOrUndefined(
            yield* queries.queryProviderUserByUserId(value),
          ) ??
          Option.getOrUndefined(
            yield* queries.queryProviderUserByProviderUserId(value),
          )
        if (!target) return undefined
        const roles = yield* queries.queryProviderUserRolePaths(target.id)
        return (yield* allows(target, roles)) ? target : undefined
      })

    return { allows, resolve }
  })

export const checkStepAuthorization = (
  context: ExecutionIdentity,
  stepPath: string,
  operation: "complete" | "viewEmbeddedForm" = "complete",
  cronStart?: CronStartContext,
  trigger?: TriggerPrincipal,
) =>
  Effect.gen(function* () {
    const stepRoleQueries = yield* StepRoleQueries
    const info = yield* stepRoleQueries.queryRolePathsByStepPath(stepPath)
    const principal = trigger ?? (yield* buildPrincipal(context))
    return yield* checkStepForPrincipal(
      principal,
      stepPath,
      info,
      operation,
      cronStart,
    )
  })

export const checkStepForPrincipal = (
  principal:
    | UserPrincipal
    | ServiceAccountPrincipal
    | AnonymousPagePrincipal
    | TriggerPrincipal,
  stepPath: string,
  stepRoleInfo: StepRoleInfo,
  operation: "complete" | "viewEmbeddedForm",
  cronStart?: CronStartContext,
) =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    const processPath = getProcessPathFromStepPath(stepPath)
    const authorize = (step: AuthStep) =>
      operation === "complete"
        ? auth.canCompleteStep(principal, step, cronStart)
        : isGeneratedStartPrincipal(principal)
          ? Effect.succeed(false)
          : auth.canViewEmbeddedForm(principal, step)

    const rolePathsToTry = collectRolePathsToTry(stepRoleInfo)

    if (rolePathsToTry.length === 0) {
      const resource = new AuthStep({
        stepPath,
        rolePath: null,
        processPath,
        startsProcess: stepRoleInfo.startsProcess,
        embedded: stepRoleInfo.embedded,
      })
      const canComplete = yield* authorize(resource)
      if (!canComplete) {
        const action =
          operation === "viewEmbeddedForm"
            ? operation
            : stepRoleInfo.startsProcess
              ? "start"
              : "complete"
        return yield* new NotAuthorized({
          action,
          resource: stepPath,
          message: `User ${principal.uid.id} is not authorized to ${action} step ${stepPath}`,
        })
      }
      return null
    }

    for (const rolePath of rolePathsToTry) {
      const resource = new AuthStep({
        stepPath,
        rolePath,
        processPath,
        startsProcess: stepRoleInfo.startsProcess,
        embedded: stepRoleInfo.embedded,
      })
      const canComplete = yield* authorize(resource)
      if (canComplete) {
        return rolePath
      }
    }

    // None passed
    const action =
      operation === "viewEmbeddedForm"
        ? operation
        : stepRoleInfo.startsProcess
          ? "start"
          : "complete"
    yield* Effect.logWarning(`Authorization denied for ${action} step`).pipe(
      Effect.annotateLogs({
        principal,
        primaryRole: stepRoleInfo.rolePath,
        supportingRoles: stepRoleInfo.supportingRolePaths,
        stepPath,
        startsProcess: stepRoleInfo.startsProcess,
      }),
    )

    return yield* new NotAuthorized({
      action,
      resource: stepPath,
      message: `User ${principal.uid.id} is not authorized to ${action} step ${stepPath}`,
    })
  })

type TodoAuthorizationInfo = Pick<
  TodoRow,
  | "id"
  | "stepPath"
  | "processPath"
  | "processOrgUnitPath"
  | "assignedToProviderUserEmail"
>

type TodoCompletionInfo = Pick<
  TodoWithStepInfo,
  | "id"
  | "targetStepPath"
  | "processPath"
  | "orgUnitPath"
  | "assignedToProviderUserEmail"
>

const isExecutionFailureNotifications = (
  construct: unknown,
): construct is {
  readonly isExecutionFailureNotifications: true
  readonly roles: ReadonlyArray<{ readonly node: { readonly path: string } }>
} =>
  typeof construct === "object" &&
  construct !== null &&
  "isExecutionFailureNotifications" in construct &&
  construct.isExecutionFailureNotifications === true &&
  "roles" in construct &&
  Array.isArray(construct.roles)

const resolveExecutionFailureRolePaths = () =>
  Effect.gen(function* () {
    const organisationProvider =
      yield* Effect.serviceOption(OrganisationProvider)
    if (Option.isNone(organisationProvider)) return []

    let construct: unknown
    try {
      construct = organisationProvider.value.organisation.node.findChild(
        "ExecutionFailureNotifications",
      )
    } catch (error) {
      // The notification construct is optional; findChild throws when absent.
      yield* Effect.logDebug("ExecutionFailureNotifications lookup skipped", {
        error: String(error),
      })
      return []
    }

    if (!isExecutionFailureNotifications(construct)) return []
    return construct.roles.map((role) => normalizePath(role.node.path))
  })

const todoStepPath = (todo: TodoAuthorizationInfo | TodoCompletionInfo) =>
  "stepPath" in todo ? todo.stepPath : todo.targetStepPath

const todoOrgUnitPath = (todo: TodoAuthorizationInfo | TodoCompletionInfo) =>
  "processOrgUnitPath" in todo ? todo.processOrgUnitPath : todo.orgUnitPath

const todoStep = (
  todo: TodoAuthorizationInfo | TodoCompletionInfo,
  rolePath: string | null,
  stepRoleInfo: StepRoleInfo,
) =>
  new AuthStep({
    stepPath: todoStepPath(todo),
    rolePath,
    processPath: todo.processPath,
    orgUnitId: todoOrgUnitPath(todo) ?? "",
    startsProcess: stepRoleInfo.startsProcess,
    embedded: stepRoleInfo.embedded,
  })

export const tryPublicCompletionCorrectionAuthorization = (
  principal: ProviderUserPrincipal,
  todo: TodoAuthorizationInfo,
  prefetchedStepRoleInfo?: StepRoleInfo,
) =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    const stepRoleQueries = yield* StepRoleQueries
    const stepRoleInfo =
      prefetchedStepRoleInfo ??
      (yield* stepRoleQueries.queryRolePathsByStepPath(todo.stepPath))
    const responsibleRolePaths = collectRolePathsToTry(stepRoleInfo)
    const failureRolePaths = yield* resolveExecutionFailureRolePaths()

    for (const rolePath of responsibleRolePaths) {
      // Responsible-role checks preserve direct-assignee narrowing in Cedar.
      const canCorrect = yield* auth.canCorrectPublicCompletionTodo(
        principal,
        todoStep(todo, rolePath, stepRoleInfo),
        {
          todoId: todo.id,
          assignedToProviderUserEmail: todo.assignedToProviderUserEmail,
        },
      )
      if (canCorrect) return { authorized: true, rolePath } as const
    }

    for (const rolePath of failureRolePaths) {
      // Failure-notification roles are oversight responders and intentionally
      // bypass direct-assignee narrowing for correction-required Todos.
      const canCorrect = yield* auth.canCorrectPublicCompletionTodo(
        principal,
        todoStep(todo, rolePath, stepRoleInfo),
        { todoId: todo.id },
      )
      if (canCorrect) return { authorized: true, rolePath } as const
    }

    return { authorized: false } as const
  })

export const checkPublicCompletionCorrectionAuthorization = (
  context: ExecutionIdentity,
  todo: TodoAuthorizationInfo,
  prefetchedStepRoleInfo?: StepRoleInfo,
) =>
  Effect.gen(function* () {
    const principal = yield* buildPrincipal(context)
    if (isUserPrincipal(principal)) {
      const result = yield* tryPublicCompletionCorrectionAuthorization(
        principal,
        todo,
        prefetchedStepRoleInfo,
      )

      if (result.authorized) return result.rolePath
    }

    return yield* new NotAuthorized({
      action: "publicCompletionCorrection",
      resource: todo.id,
      message: `User ${principal.uid.id} is not authorized to correct public completion todo ${todo.id}`,
    })
  })

export const checkTodoAuthorization = (
  context: ExecutionIdentity,
  todo: TodoAuthorizationInfo | TodoCompletionInfo,
  prefetchedStepRoleInfo?: StepRoleInfo,
) =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    const stepRoleQueries = yield* StepRoleQueries
    const principal = yield* buildPrincipal(context)
    const stepPath = todoStepPath(todo)
    const stepRoleInfo =
      prefetchedStepRoleInfo ??
      (yield* stepRoleQueries.queryRolePathsByStepPath(stepPath))
    const rolePathsToTry = collectRolePathsToTry(stepRoleInfo)

    if (rolePathsToTry.length === 0) {
      // Role-less todos can still be allowed by direct assignment policies.
      const canComplete = yield* auth.canCompleteStep(
        principal,
        todoStep(todo, null, stepRoleInfo),
        {
          todoId: todo.id,
          assignedToProviderUserEmail: todo.assignedToProviderUserEmail,
        },
      )
      if (canComplete) return null
    }

    for (const rolePath of rolePathsToTry) {
      const canComplete = yield* auth.canCompleteStep(
        principal,
        todoStep(todo, rolePath, stepRoleInfo),
        {
          todoId: todo.id,
          assignedToProviderUserEmail: todo.assignedToProviderUserEmail,
        },
      )
      if (canComplete) return rolePath
    }

    return yield* new NotAuthorized({
      action: "complete",
      resource: todo.id,
      message: `User ${principal.uid.id} is not authorized to complete todo ${todo.id}`,
    })
  })

export const canModifyField = (
  context: ExecutionIdentity,
  props: {
    readonly stepPath: string
    readonly fieldName: string
    readonly rolePath?: string | null | undefined
    readonly stepRolePath?: string | null | undefined
    readonly processPath: string
    readonly orgUnitId?: string
    readonly stepStartsProcess?: boolean
    readonly stepEmbedded?: boolean
  },
) =>
  Effect.gen(function* () {
    if (!isProviderUserSession(context.session)) {
      return false
    }

    const auth = yield* AuthorizationService
    const principal = yield* buildPrincipal(context)
    return (
      isUserPrincipal(principal) &&
      (yield* auth.canModifyField(principal, new FormField(props)))
    )
  })

export const checkPublicTodoAuthorization = (
  capabilityTodoId: string,
  todoId: string,
) =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    const operations = yield* StepCompletionOperations
    const todo = yield* operations.queryTodoForCompletionById(todoId)
    if (!todo)
      return yield* new NotAuthorized({
        action: "complete",
        resource: todoId,
        message: "This public link has no available step",
      })
    const stepRoleQueries = yield* StepRoleQueries
    const info = yield* stepRoleQueries.queryRolePathsByStepPath(
      todo.targetStepPath,
    )
    const principal = new PublicLinkPrincipal(capabilityTodoId)
    const resource = todoStep(todo, info.rolePath, info)
    const canComplete = yield* auth.canCompleteStep(principal, resource, {
      todoId,
      assignedToProviderUserEmail: todo.assignedToProviderUserEmail,
    })

    if (!canComplete) {
      yield* Effect.logWarning("Authorization denied for public todo", {
        todoId,
      })
      return yield* new NotAuthorized({
        action: "complete",
        resource: todoId,
        message: "This public link is not authorized to complete this todo",
      })
    }
  })

/** Shared process permission for start requests, pull queries and stream delivery. */
export const canPrincipalSkipScheduleWaits = (
  principal:
    | ProviderUserPrincipal
    | DelegationPrincipal
    | ServiceAccountPrincipal,
  processPath: string,
): Effect.Effect<
  boolean,
  AuthorizationError,
  AuthorizationService | RequestTime
> =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    return yield* auth.canPerformAction(
      principal,
      new ProcessRef(processPath),
      {
        type: "PF::Action",
        id: "skipScheduleWaits",
      },
    )
  })

/** Additional, process-targeted permission; ordinary start permission is separate. */
export const canSkipScheduleWaits = (
  context: ExecutionIdentity,
  processPath: string,
) =>
  Effect.gen(function* () {
    const principal = yield* buildPrincipal(context)
    return yield* canPrincipalSkipScheduleWaits(principal, processPath)
  })

export const checkScheduleModeAuthorization = (
  context: ExecutionIdentity,
  processPath: string,
  withoutWaiting: boolean,
) =>
  Effect.gen(function* () {
    if (
      withoutWaiting &&
      !(yield* canSkipScheduleWaits(context, processPath))
    ) {
      return yield* new NotAuthorized({
        action: "skipScheduleWaits",
        resource: processPath,
        message: "Not authorized to skip scheduled waits for this process",
      })
    }
  })
