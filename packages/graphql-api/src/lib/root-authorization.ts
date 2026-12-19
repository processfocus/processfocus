import { Effect } from "effect"
import {
  Application,
  AuthorizationService,
  type FeatureAction,
  type GraphQLField,
  GraphQLOperation,
  type GraphQLOperationFacts,
  federatedEvidence,
} from "@pf/auth-policy"
import type { Session } from "@pf/auth-session"
import { principalFromSession } from "@pf/process-execution/authorization"

/** Default application ID for feature-based authorization checks */
export const DEFAULT_APPLICATION_ID = "default"

// Only accepted sessions may reach this boundary. A copied workload loses
// protected acceptance evidence and must not fall back to an ordinary client.
export const operationActor = (
  session: Session | undefined,
  field: string,
  kind: GraphQLOperationFacts["kind"],
) => {
  const principal = principalFromSession(session)
  if (
    !session ||
    !principal ||
    ("workload" in session && !federatedEvidence(principal))
  )
    return null
  const operation: GraphQLOperationFacts = {
    field,
    kind,
    // AWS and workload sessions also carry clientId. Check their provenance
    // before the ordinary client case, and Delegations before the human fallback.
    caller:
      "awsRole" in session
        ? "aws"
        : session.workload
          ? "workload"
          : "clientId" in session
            ? "client"
            : session.delegation
              ? "delegation"
              : "human",
    ...("clientId" in session && { clientUserId: session.userId }),
  }
  return { principal, operation }
}

export const checkRoot = (
  actor: NonNullable<ReturnType<typeof operationActor>>,
  field: GraphQLField,
  feature?: FeatureAction,
) =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    return yield* feature
      ? auth.canAccessFeature(
          actor.principal,
          new Application(DEFAULT_APPLICATION_ID),
          feature,
        )
      : auth.canAccessField(actor.principal, field, actor.operation.kind)
  })

/** Shared Cedar decision for hosted admission. The transport supplies the
 * accepted session and canonical schema field (including its tag, if any). */
export const canSubscribeToGraphQLField = (
  session: Session,
  field: GraphQLField,
  feature?: FeatureAction,
): ReturnType<typeof checkRoot> => {
  const actor = operationActor(session, field.uid.id, "subscription")
  return actor && field.uid.id.startsWith("Subscription.")
    ? checkRoot(actor, field, feature).pipe(
        Effect.provideService(GraphQLOperation, actor.operation),
      )
    : Effect.succeed(false)
}
