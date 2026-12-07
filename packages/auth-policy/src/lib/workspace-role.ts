import { Effect } from "effect"
import type { AuthorizationService } from "./auth-policy"
import { RoleRef, type UserPrincipal } from "./types"

export const canUseRoleWithoutWorkspaceSignIn = (
  auth: AuthorizationService["Service"],
  principal: UserPrincipal,
  rolePath: string,
): ReturnType<AuthorizationService["Service"]["canPerformAction"]> =>
  auth.canPerformAction(principal, new RoleRef(rolePath), {
    type: "PF::Action",
    id: "useRoleWithoutWorkspaceSignIn",
  })

export const rolesWithoutWorkspaceSignIn = (
  auth: AuthorizationService["Service"],
  principal: UserPrincipal,
) =>
  Effect.filter(
    principal.roles.map(({ id }) => id),
    (rolePath) => canUseRoleWithoutWorkspaceSignIn(auth, principal, rolePath),
  )
