import { type DateTime, Effect } from "effect"
import type { SqlError } from "effect/sql/SqlError"
import type {
  RevokeRolePersistence,
  RoleManagementPersistence,
} from "./persistence"

export const PROVIDER_USER_NOT_FOUND_ERROR = "provider user not found" as const
export const ROLE_NOT_FOUND_ERROR = "role not found" as const

export type GrantRoleError =
  | typeof PROVIDER_USER_NOT_FOUND_ERROR
  | typeof ROLE_NOT_FOUND_ERROR

export interface GrantRoleOutcome {
  readonly success: boolean
  readonly email: string
  readonly rolePath: string
  readonly alreadyHadRole: boolean
  readonly error: GrantRoleError | null
}

export const ROLE_REMOVAL_DENIED = "No permission to revoke this role"
export const LAST_ROLE_HOLDER = "Cannot revoke the last assignment of this role"

export type RevokeRoleError =
  | GrantRoleError
  | typeof ROLE_REMOVAL_DENIED
  | typeof LAST_ROLE_HOLDER

export interface RevokeRoleOutcome {
  readonly success: boolean
  readonly email: string
  readonly rolePath: string
  readonly didNotHaveRole: boolean
  readonly error: RevokeRoleError | null
}

const normalizeRolePath = (input: string): string =>
  input.startsWith("/") ? input : `/${input}`

const normalizeEmail = (input: string): string => input.trim().toLowerCase()

const resolveRoleAssignment = (
  queries: Pick<
    RoleManagementPersistence,
    "queryProviderUserByEmail" | "queryRoleByPath"
  >,
  input: { readonly email: string; readonly rolePath: string },
) =>
  Effect.gen(function* () {
    const email = normalizeEmail(input.email)
    const rolePath = normalizeRolePath(input.rolePath)
    const providerUser = yield* queries.queryProviderUserByEmail(email)
    if (!providerUser)
      return { email, rolePath, error: PROVIDER_USER_NOT_FOUND_ERROR }

    const role = yield* queries.queryRoleByPath(rolePath)
    if (!role) return { email, rolePath, error: ROLE_NOT_FOUND_ERROR }

    return { email, rolePath, error: null, providerUser, role }
  })

export const grantRoleToProviderUser = (
  queries: RoleManagementPersistence,
  input: {
    readonly rolePath: string
    readonly email: string
    readonly grantedBy: string
  },
): Effect.Effect<GrantRoleOutcome, SqlError> =>
  Effect.gen(function* () {
    const assignment = yield* resolveRoleAssignment(queries, input)
    const { email, rolePath, error } = assignment
    if (assignment.error !== null) {
      return {
        success: false,
        email,
        rolePath,
        alreadyHadRole: false,
        error,
      } satisfies GrantRoleOutcome
    }

    const grantResult = yield* queries.grantProviderUserRole(
      assignment.providerUser.id,
      assignment.role.id,
      input.grantedBy,
    )

    return {
      success: true,
      email,
      rolePath,
      alreadyHadRole: grantResult.alreadyHadRole,
      error: null,
    } satisfies GrantRoleOutcome
  })

interface RemovalPolicy<E, R> {
  readonly requiredRolePaths: readonly string[]
  readonly canRevokeRole: (
    email: string,
    rolePath: string,
    holderRolePaths: readonly string[],
  ) => Effect.Effect<boolean, E, R>
}

/** Check a persisted assignment under the same writer lock as its removal. */
export const checkRoleRemoval = <E, R>(
  queries: Pick<RevokeRolePersistence, "hasOtherRoleHolder">,
  policy: RemovalPolicy<E, R>,
  user: { readonly id: string; readonly email: string },
  role: { readonly id: string; readonly path: string },
  holderRolePaths: readonly string[],
): Effect.Effect<
  typeof ROLE_REMOVAL_DENIED | typeof LAST_ROLE_HOLDER | null,
  E | SqlError,
  R
> =>
  Effect.gen(function* () {
    if (!(yield* policy.canRevokeRole(user.email, role.path, holderRolePaths)))
      return ROLE_REMOVAL_DENIED
    if (
      policy.requiredRolePaths.includes(role.path) &&
      !(yield* queries.hasOtherRoleHolder(user.id, role.id))
    )
      return LAST_ROLE_HOLDER
    return null
  })

/** The caller must reserve the database writer for the check and removal. */
export const revokeRoleFromProviderUser = <E, R>(
  queries: RevokeRolePersistence,
  input: RemovalPolicy<E, R> & {
    readonly email: string
    readonly rolePath: string
    readonly actor: string
    readonly now: DateTime.Utc
  },
): Effect.Effect<RevokeRoleOutcome, SqlError | E, R> =>
  Effect.gen(function* () {
    const assignment = yield* resolveRoleAssignment(queries, input)
    const { email, rolePath } = assignment
    const failure = (error: RevokeRoleError): RevokeRoleOutcome => ({
      success: false,
      email,
      rolePath,
      didNotHaveRole: false,
      error,
    })
    if (assignment.error !== null) return failure(assignment.error)

    const providerUserId = assignment.providerUser.id
    const roleId = assignment.role.id
    yield* queries.lockRoleAssignments(providerUserId, input.requiredRolePaths)
    const roleIds = yield* queries.queryProviderUserRoleIds(providerUserId)
    const didNotHaveRole = !roleIds.includes(roleId)
    if (!didNotHaveRole) {
      const roles = yield* queries.queryRolesByIds(roleIds)
      const denial = yield* checkRoleRemoval(
        queries,
        input,
        assignment.providerUser,
        assignment.role,
        roles.map((role) => role.path),
      )
      if (denial) return failure(denial)
      yield* queries.removeProviderUserRole(
        providerUserId,
        roleId,
        input.actor,
        input.now,
      )
    }

    return { success: true, email, rolePath, didNotHaveRole, error: null }
  })
