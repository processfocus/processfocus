import { Clock, Effect, Option } from "effect"
import {
  type ActivePolicyRevision,
  type AuthorizationError,
  AuthorizationService,
  ProviderUserPrincipal,
  RoleRef,
  rolesWithoutWorkspaceSignIn,
} from "@pf/auth-policy"
import {
  type ProviderUserSession,
  hasVerifiedGoogleWorkspace,
  requiresGoogleWorkspace,
} from "@pf/auth-session"
import type { RequestTime } from "@pf/request-time"
import {
  AuthenticationDatabase,
  type DatabaseQueryError,
} from "./authentication-database"
import {
  type InvalidRolePreparation,
  checkProviderUserAssignments,
} from "./role-switch"

export const requiresWorkspaceRoleCheck = (
  session: ProviderUserSession,
): Effect.Effect<boolean> =>
  requiresGoogleWorkspace()
    ? Effect.map(
        Clock.currentTimeMillis,
        (now) => !hasVerifiedGoogleWorkspace(session, now),
      )
    : Effect.succeed(false)

/** After verification, retain only selected roles that the session may exercise. */
export const resolveProviderUserAuthority = (
  session: ProviderUserSession,
): Effect.Effect<
  ProviderUserSession | null,
  AuthorizationError | DatabaseQueryError | InvalidRolePreparation,
  | ActivePolicyRevision
  | AuthenticationDatabase
  | AuthorizationService
  | RequestTime
> =>
  Effect.gen(function* () {
    if (!(yield* checkProviderUserAssignments(session))) return null
    const auth = yield* AuthorizationService
    const db = yield* AuthenticationDatabase
    const restrictRoles = yield* requiresWorkspaceRoleCheck(session)
    const roles = restrictRoles
      ? yield* rolesWithoutWorkspaceSignIn(
          auth,
          new ProviderUserPrincipal(session.email, {
            roles: session.roles,
            orgUnitId: session.orgUnitPath,
          }),
        )
      : session.roles
    const switchedRole =
      session.switchedRole ?? session.temporaryRoleAuthority?.role
    if (switchedRole) {
      if (restrictRoles && !roles.includes(switchedRole)) return null
      const owner = yield* db.findProviderUserByUserId(session.userId)
      if (Option.isNone(owner)) return null
      const assigned = yield* db.findProviderUserRoles(session.userId)
      const principal = new ProviderUserPrincipal(session.email, {
        roles: assigned,
        orgUnitId: owner.value.orgUnitPath,
      })
      const eligible = restrictRoles
        ? yield* rolesWithoutWorkspaceSignIn(auth, principal)
        : assigned
      if (
        !(yield* auth.canRequestRole(
          new ProviderUserPrincipal(session.email, {
            roles: eligible,
            orgUnitId: principal.orgUnit.id,
          }),
          new RoleRef(switchedRole),
        ))
      )
        return null
    }
    const allowed = yield* auth.canLogin(
      new ProviderUserPrincipal(session.email, {
        roles,
        orgUnitId: session.orgUnitPath,
      }),
      { uid: { type: "PF::Application", id: "frontend" } },
    )
    return allowed ? { ...session, roles } : null
  })

/** For consumers that use the original roles (including stored subscribers). */
export const checkProviderUserAuthority = (session: ProviderUserSession) =>
  resolveProviderUserAuthority(session).pipe(
    Effect.map((eligible) => eligible?.roles.length === session.roles.length),
  )
