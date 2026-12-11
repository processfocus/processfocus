import { Effect } from "effect"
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

export const OWN_ADMINISTRATOR_ROLE_ERROR =
  "cannot revoke your own /Administrator role" as const
export const LAST_ADMINISTRATOR_ROLE_ERROR =
  "cannot revoke the last /Administrator role" as const

export type RevokeRoleError =
  | GrantRoleError
  | typeof OWN_ADMINISTRATOR_ROLE_ERROR
  | typeof LAST_ADMINISTRATOR_ROLE_ERROR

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

/** The caller must reserve the database writer for the check and removal. */
export const revokeRoleFromProviderUser = (
  queries: RevokeRolePersistence,
  input: {
    readonly email: string
    readonly rolePath: string
    readonly actorEmail: string
  },
): Effect.Effect<RevokeRoleOutcome, SqlError> =>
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
    const roleIds = yield* queries.queryProviderUserRoleIds(providerUserId)
    const didNotHaveRole = !roleIds.includes(roleId)
    if (!didNotHaveRole) {
      if (rolePath === "/Administrator") {
        if (email === normalizeEmail(input.actorEmail))
          return failure(OWN_ADMINISTRATOR_ROLE_ERROR)
        if (!(yield* queries.hasOtherRoleHolder(providerUserId, roleId)))
          return failure(LAST_ADMINISTRATOR_ROLE_ERROR)
      }
      yield* queries.removeProviderUserRole(
        providerUserId,
        roleId,
        input.actorEmail,
      )
    }

    return { success: true, email, rolePath, didNotHaveRole, error: null }
  })
