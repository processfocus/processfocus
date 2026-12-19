import "server-only"

import { Data, DateTime, Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { ClientError } from "graphql-request"
import { cacheLife, cacheTag } from "next/cache"
import { PHASE_PRODUCTION_BUILD } from "next/constants"
import { headers } from "next/headers"
import {
  LocalCedarAuthorizationLive,
  LocalCedarConfig,
} from "@pf/auth-local-cedar"
import {
  Application,
  AuthorizationService,
  DelegationPrincipal,
  type FeatureAction,
  ProviderUserPrincipal,
} from "@pf/auth-policy"
import { type ProviderUserSession, getFrontendJwt } from "@pf/auth-session"
import { RequestTime } from "@pf/request-time"
import type { FeaturePermissions } from "@/lib/feature-permissions"
import { fetchCedarPolicies } from "@/lib/graphql/queries"
import {
  isTransientReadError,
  retryGraphqlRead,
} from "@/lib/graphql/server-client"

export class CedarConfigError extends Data.TaggedError("@pf/CedarConfigError")<{
  readonly message: string
  readonly cause?: unknown
  readonly status?: number | null
}> {}

const FRONTEND_JWT_TOKEN = getFrontendJwt()

type CedarPolicies = { policiesText: readonly string[]; schemaText: string }
let lastGood: CedarPolicies | undefined

/**
 * Fetch Cedar policies. Hosted policy artifacts refresh with a new deployment;
 * the local runtime's policy watcher invalidates this tag via /api/revalidate.
 */
async function cachedCedarPolicies(): Promise<
  CedarPolicies | { reason: string; status: number | null }
> {
  "use cache"
  cacheLife("max")
  cacheTag("cedar-policies")

  if (!FRONTEND_JWT_TOKEN) {
    throw new CedarConfigError({
      message:
        "FRONTEND_JWT_TOKEN is not configured - authorization is disabled",
    })
  }

  console.log("[Cedar] Fetching policies from GraphQL cedarPolicies query")

  try {
    const data = await retryGraphqlRead(
      FRONTEND_JWT_TOKEN,
      "CedarPolicies",
      fetchCedarPolicies,
    )
    if (!data) throw new Error("GraphQL cedarPolicies query returned no data")
    return { policiesText: data.policies, schemaText: data.schema }
  } catch (error) {
    if (process.env["NEXT_PHASE"] === PHASE_PRODUCTION_BUILD) throw error
    // Don't let Next cache a failure or log an unhandled cache error before
    // the request boundary can attach identity. Retry on the next request.
    cacheLife({ revalidate: 0, expire: 0 })
    if (lastGood && isTransientReadError(error)) {
      console.warn({ message: "Using last good Cedar policies" })
      return lastGood
    }
    // Carry safe diagnostics across the cache boundary, never the request or response body.
    return {
      reason: error instanceof Error ? error.name : "UnknownError",
      status: error instanceof ClientError ? error.response.status : null,
    }
  }
}

async function getCedarPolicies(): Promise<CedarPolicies> {
  const policies = await cachedCedarPolicies()
  if ("reason" in policies)
    throw new CedarConfigError({
      message: `Failed to fetch Cedar policies: ${policies.reason}`,
      status: policies.status,
    })
  // Hosted artifacts are immutable per deployment. Never resurrect policies
  // invalidated by the local policy watcher.
  if (process.env["AWS_LAMBDA_FUNCTION_NAME"]) lastGood = policies
  return policies
}

/**
 * Fetches Cedar policies via the Next.js cache.
 */
const fetchCedarPoliciesWithCache = Effect.gen(function* () {
  return yield* Effect.tryPromise({
    try: () => getCedarPolicies(),
    catch: (error) =>
      error instanceof CedarConfigError
        ? error
        : new CedarConfigError({
            message:
              error instanceof Error
                ? error.message
                : "Failed to fetch Cedar policies",
            cause: error,
          }),
  })
})

/**
 * Creates a Cedar config layer that fetches policies from the GraphQL server.
 */
const CedarConfigLayer = Layer.effect(
  LocalCedarConfig,
  fetchCedarPoliciesWithCache,
).pipe(Layer.provide(FetchHttpClient.layer))

/**
 * RequestTime layer with current timestamp.
 */
const RequestTimeLayer = Layer.effect(RequestTime, DateTime.now)

/**
 * Complete Cedar authorization layer for SSR pages.
 * Combines Cedar policies, schema, and request time.
 * Provides both AuthorizationService and RequestTime to consumers.
 */
export const CedarAuthorizationLayer = Layer.merge(
  Layer.provide(
    LocalCedarAuthorizationLive,
    Layer.merge(CedarConfigLayer, RequestTimeLayer),
  ),
  RequestTimeLayer,
)

/** Default application ID for feature-based authorization checks */
const DEFAULT_APPLICATION_ID = "default"

/**
 * Check all feature permissions for a provider user session.
 * Returns an object with boolean flags for each feature.
 *
 * If authorization fails (Cedar error), all permissions are denied.
 */
export const checkFeaturePermissions = (
  session: ProviderUserSession,
): Effect.Effect<
  FeaturePermissions,
  never,
  AuthorizationService | RequestTime
> =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService

    const principal = session.delegation
      ? new DelegationPrincipal(session.delegation.id, {
          owner: session.email,
          name: session.delegation.name,
          viewOnly: session.delegation.viewOnly,
          roles: session.roles,
          orgUnitId: session.orgUnitPath,
        })
      : new ProviderUserPrincipal(session.email, {
          roles: session.roles,
          orgUnitId: session.orgUnitPath,
        })
    const app = new Application(DEFAULT_APPLICATION_ID)

    const checkFeature = (action: FeatureAction) =>
      auth.canAccessFeature(principal, app, action).pipe(
        Effect.catch((error) => {
          console.error(
            `[Cedar] Authorization check failed for action "${action}":`,
            error,
          )
          return Effect.succeed(false)
        }),
      )

    const [
      administerUsers,
      administerOAuthProviders,
      showProcessState,
      viewAuthorization,
    ] = yield* Effect.all([
      checkFeature("administerUsers"),
      checkFeature("administerOAuthProviders"),
      checkFeature("showProcessState"),
      checkFeature("viewAuthorization"),
    ])

    return {
      administerUsers,
      administerOAuthProviders,
      showProcessState,
      viewAuthorization,
    }
  })

/**
 * Check if provider user has any settings-related permissions.
 * Used to determine if the Settings link should be shown in the sidebar.
 */
export const hasAnySettingsPermission = (
  permissions: FeaturePermissions,
): boolean =>
  permissions.administerUsers || permissions.administerOAuthProviders

/**
 * Get feature permissions for a provider user session.
 * This is a convenience function that runs the Effect with the Cedar layer.
 *
 * A failed policy load is distinct from a successful denial.
 */
export const getFeaturePermissions = async (
  session: ProviderUserSession,
): Promise<FeaturePermissions | null> => {
  const effect = checkFeaturePermissions(session).pipe(
    Effect.provide(CedarAuthorizationLayer),
    Effect.catch((error) =>
      Effect.promise(async () => {
        console.error({
          message: "Unable to load Cedar permissions",
          reason: error.message,
          status: error instanceof CedarConfigError ? error.status : undefined,
          userId: session.userId,
          orgUnitId: session.orgUnitId,
          route: (await headers()).get("x-pathname"),
          project: process.env["PF_PROJECT"] ?? "local",
        })
        return null
      }),
    ),
  )

  return Effect.runPromise(effect)
}

/**
 * Ensure Cedar policies are fetched and cached.
 * Awaitable — safe to call during SSR/prerendering.
 */
export const ensureCedarPolicies = (): Promise<void> =>
  getCedarPolicies().then(() => undefined)
