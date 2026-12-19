import { Effect } from "effect"
import type {
  ProviderUserSession,
  ServiceAccountSession,
  Session,
} from "@pf/auth-session"
import { NotAuthorized } from "@pf/graphql-schema"
import { delegatedRealtimeEnabled } from "./delegated-realtime"

/** Presence is enough to prohibit fallback, including malformed delegation facts. */
export const hasDelegation = (props: Session | undefined): boolean =>
  props !== undefined && "delegation" in props

/** Only the local GraphQL stream refreshes bounded sessions on delivery.
 * Hosted channels have their own admission and renewal protocol. */
export const requireRealtimeTransport = (
  props: Session | undefined,
  operation: string,
): Effect.Effect<void, NotAuthorized> =>
  Effect.gen(function* () {
    if (yield* delegatedRealtimeEnabled) return
    if (props?.workload || hasDelegation(props))
      return yield* new NotAuthorized({
        action: operation,
        resource: "Subscription transport",
        message: "Bounded subscriptions are unavailable on this transport",
      })
  })

export const rejectUnsupportedDelegationHandoff = (
  props: Session | undefined,
  operation: string,
): Effect.Effect<void, NotAuthorized> =>
  Effect.gen(function* () {
    if (!hasDelegation(props)) return
    if (
      operation === "subscriptionTransport" &&
      (yield* delegatedRealtimeEnabled)
    )
      return
    return yield* new NotAuthorized({
      action: operation,
      resource: "Delegation handoff readiness",
      message: `Delegated ${operation} is not available until its bounded handoff is implemented`,
    })
  })

export const isProviderUserSession = (
  props: Session | undefined,
): props is ProviderUserSession => {
  return props !== undefined && "email" in props
}

export const isServiceAccountSession = (
  props: Session | undefined,
): props is ServiceAccountSession => {
  return props !== undefined && "clientId" in props
}
