import { MapperKind, getDirective, mapSchema } from "@graphql-tools/utils"
import { Effect } from "effect"
import type {
  GraphQLFieldConfig,
  GraphQLFieldResolver,
  GraphQLSchema,
} from "graphql"
import {
  type FeatureAction,
  GraphQLField,
  GraphQLOperation,
  InspectingStep,
  Step,
} from "@pf/auth-policy"
import { StepRoleQueries } from "@pf/graphql-db-operations"
import { NotAuthorized } from "@pf/graphql-schema"
import { isProcessPermissionResolver } from "./dynamic-resolvers"
import {
  type ResolverExecutor,
  type ResolverExecutorContext,
  getProcessPathFromStepPath,
} from "./resolver-utils"
import {
  DEFAULT_APPLICATION_ID,
  checkRoot,
  operationActor,
} from "./root-authorization"
import {
  rejectUnsupportedDelegationHandoff,
  requireRealtimeTransport,
} from "./session-guards"
import type { UserContext } from "./types"

/**
 * Determine the GraphQL operation type for a field based on its parent type.
 */
const getOperationType = (
  typeName: string,
): "query" | "mutation" | "subscription" => {
  switch (typeName) {
    case "Query":
      return "query"
    case "Mutation":
      return "mutation"
    case "Subscription":
      return "subscription"
    default:
      // For non-root types, default to query (shouldn't happen for @auth)
      return "query"
  }
}

/**
 * Cache for directive metadata per schema (avoids repeated introspection).
 * Uses WeakMap so schemas can be garbage collected.
 */
const directiveCache = new WeakMap<
  GraphQLSchema,
  Map<string, { tag?: string; action?: FeatureAction } | undefined>
>()

/**
 * Get cached directive info for a field.
 * Returns null if not in cache (cache miss).
 * Returns undefined if cached as "no directive".
 * Returns { tag?, action? } if directive was found.
 */
const getCachedDirective = (
  schema: GraphQLSchema,
  fieldKey: string,
): { tag?: string; action?: FeatureAction } | undefined | null => {
  const cache = directiveCache.get(schema)
  if (!cache) return null // null means cache miss - no cache map yet
  if (!cache.has(fieldKey)) return null // null means cache miss - field not checked yet
  return cache.get(fieldKey) // undefined means no directive, { tag?, action? } means has directive
}

/**
 * Set cached directive info for a field.
 */
const setCachedDirective = (
  schema: GraphQLSchema,
  fieldKey: string,
  value: { tag?: string; action?: FeatureAction } | undefined,
): void => {
  let cache = directiveCache.get(schema)
  if (!cache) {
    cache = new Map()
    directiveCache.set(schema, cache)
  }
  cache.set(fieldKey, value)
}

/**
 * Lift a GraphQL resolver result into an Effect so it can be composed with
 * the authorization check in a single fiber.
 */
const liftResolverResult = (
  result: unknown,
): Effect.Effect<unknown, unknown, never> => {
  if (Effect.isEffect(result)) {
    return result as Effect.Effect<unknown, unknown, never>
  }
  if (
    result !== null &&
    result !== undefined &&
    typeof (result as { then?: unknown }).then === "function"
  ) {
    return Effect.tryPromise({
      try: () => result as Promise<unknown>,
      catch: (cause) => cause,
    })
  }
  return Effect.succeed(result)
}

/**
 * Transform schema to add authorization checks for fields with @auth directive.
 *
 * Auth and the original resolver are composed as one Effect and executed with a
 * single {@link ResolverExecutor.runWithFieldContext} call so scoping
 * and fiber lifecycle are not duplicated.
 *
 * The executor must be built at the ManagedRuntime boundary; this function does
 * not take a ManagedRuntime parameter.
 */
export const transformSchemaWithAuthDirective = <R>(
  schema: GraphQLSchema,
  executor: ResolverExecutor<R>,
): GraphQLSchema => {
  return mapSchema(schema, {
    [MapperKind.COMPOSITE_FIELD]: (
      fieldConfig: GraphQLFieldConfig<unknown, UserContext>,
      fieldName: string,
      typeName: string,
    ): GraphQLFieldConfig<unknown, UserContext> => {
      const fieldKey = `${typeName}.${fieldName}`
      const processPermission =
        (getDirective(schema, fieldConfig, "processPermission")?.length ?? 0) >
        0
      if (processPermission) {
        if (getDirective(schema, fieldConfig, "auth")?.length) {
          throw new Error(
            `@processPermission on ${fieldKey} cannot be combined with @auth`,
          )
        }
        if (
          typeName !== "Mutation" ||
          typeName !== schema.getMutationType()?.name ||
          !isProcessPermissionResolver(fieldName, fieldConfig.resolve)
        ) {
          throw new Error(
            `@processPermission on ${fieldKey} requires a generated process command resolver`,
          )
        }
      }

      // Only wrap root operation types
      if (
        typeName !== "Query" &&
        typeName !== "Mutation" &&
        typeName !== "Subscription"
      ) {
        return fieldConfig
      }

      const cachedResult = getCachedDirective(schema, fieldKey)

      let authDirective: { tag?: string; action?: FeatureAction } | undefined
      if (cachedResult === null) {
        // Cache miss - get directive and cache result
        const directives = getDirective(schema, fieldConfig, "auth")
        authDirective =
          directives && directives.length > 0
            ? (directives[0] as { tag?: string; action?: FeatureAction })
            : undefined
        setCachedDirective(schema, fieldKey, authDirective)
      } else {
        authDirective = cachedResult
      }

      // Validate @auth directive: must have exactly one of 'tag' or 'action'
      if (authDirective && !authDirective.tag && !authDirective.action) {
        throw new Error(
          `@auth directive on ${fieldKey} must specify either 'tag' or 'action'`,
        )
      }
      if (authDirective?.tag && authDirective?.action) {
        throw new Error(
          `@auth directive on ${fieldKey} cannot specify both 'tag' and 'action'`,
        )
      }

      // Unmarked root fields authorize here; marked mutations authorize inside
      // the process command using live execution facts.
      // tag is optional - only set if @auth(tag: "...") directive is present
      // action is optional - for feature-based authorization
      const tag = authDirective?.tag
      const featureAction = authDirective?.action
      // Generated SDL binds an operation to its actual Step, never to an
      // access category. Eligibility comes from persisted step attributes.
      const stepDirective = getDirective(schema, fieldConfig, "step")?.[0]
      const stepPath =
        typeof stepDirective?.["path"] === "string"
          ? stepDirective["path"]
          : undefined
      // Subscribe must be authorized before acquiring a source, as well as resolve.
      const wrapAuthorized =
        (
          originalResolver:
            | GraphQLFieldResolver<unknown, UserContext>
            | undefined,
        ): GraphQLFieldResolver<unknown, UserContext> =>
        (source, args, context, info) => {
          const operationType = getOperationType(typeName)
          const actor = operationActor(
            context.jwt?.properties,
            fieldKey,
            operationType,
          )
          const principal = actor?.principal ?? null
          const parentSpan = context._effectParentSpan

          const authCheck = Effect.gen(function* () {
            if (!actor || !principal)
              return yield* new NotAuthorized({
                action: operationType,
                resource: fieldKey,
                message: "Authentication is required",
              })
            if (operationType === "subscription") {
              yield* requireRealtimeTransport(
                context.jwt?.properties,
                fieldName,
              )
            } else if (
              [
                "subscriptionTransport",
                "requestDownloadUrl",
                "requestUploadUrl",
                "requestDatabaseUploadUrl",
                "exportListCsv",
              ].includes(fieldName)
            ) {
              yield* rejectUnsupportedDelegationHandoff(
                context.jwt?.properties,
                fieldName,
              )
            }
            if (processPermission) return

            let step: Step | undefined
            if (!featureAction && stepPath) {
              const queries = yield* StepRoleQueries
              const info = yield* queries.queryRolePathsByStepPath(stepPath)
              step = new Step({
                stepPath,
                processPath: getProcessPathFromStepPath(stepPath),
                rolePath: info.rolePath,
                startsProcess: info.startsProcess,
                embedded: info.embedded,
              })
            }
            const allowed = yield* checkRoot(
              actor,
              new GraphQLField(fieldKey, tag, step),
              featureAction,
            )

            if (!allowed) {
              yield* Effect.logWarning("Field authorization denied").pipe(
                Effect.annotateLogs({
                  field: fieldKey,
                  authMethod: featureAction ? "feature" : "tag",
                  authValue: featureAction ?? tag ?? "none",
                  operationType,
                  principalType: principal.uid.type,
                  principalId: principal.uid.id,
                }),
              )
              const deniedResource = featureAction
                ? `PF::Application::"${DEFAULT_APPLICATION_ID}"`
                : fieldKey
              const deniedMessage = featureAction
                ? `Not authorized: ${principal.uid.type}::${principal.uid.id} has no permission to use feature ${featureAction}`
                : `Not authorized: ${principal.uid.type}::${principal.uid.id} has no permission to use field ${fieldKey}`
              return yield* new NotAuthorized({
                action: featureAction ?? operationType,
                resource: deniedResource,
                message: deniedMessage,
              })
            }

            return allowed
          }).pipe(
            Effect.withSpan("cedar.authorize", {
              parent: parentSpan,
              attributes: {
                "cedar.field": fieldKey,
                "cedar.action": featureAction ?? operationType,
                "cedar.principal.type": principal?.uid.type ?? "none",
                "cedar.principal.id": principal?.uid.id ?? "none",
                "cedar.authMethod": featureAction ? "feature" : "tag",
                "cedar.authValue": featureAction ?? tag ?? "none",
              },
            }),
          )

          const resolverEffect = Effect.suspend(() => {
            if (originalResolver) {
              return liftResolverResult(
                originalResolver(source, args, context, info),
              )
            }
            if (source && typeof source === "object" && fieldName in source) {
              return Effect.succeed(
                (source as Record<string, unknown>)[fieldName],
              )
            }
            return Effect.succeed(undefined)
          })

          // Single fiber: authorize then resolve under one runWithFieldContext.
          // Auth needs AuthorizationService; the executor's closed-over R must
          // provide it (ResolverRuntime does). GraphQL's erase of field Effect
          // requirements means we assert coverage here rather than free-quantify R.
          const inspectStep =
            typeName === "Query" &&
            ["processes", "processStartForm", "todos", "todoChatForm"].includes(
              fieldName,
            )
          const composed = authCheck.pipe(
            Effect.andThen(
              inspectStep
                ? resolverEffect.pipe(
                    Effect.provideService(InspectingStep, true),
                  )
                : resolverEffect,
            ),
            Effect.provideService(GraphQLOperation, actor?.operation),
          )

          return executor.runWithFieldContext(
            composed as Effect.Effect<
              unknown,
              unknown,
              R | ResolverExecutorContext
            >,
            {
              // Outer span name matches wrapResolver field spans for nested fields
              spanName: fieldName,
              parentSpan,
              requestTime: context._requestTime,
              userDetails: context._userDetails,
              session: context.jwt?.properties,
              principal,
              signal: context._realtimeAbortSignal,
              // Neutral label: failures may be auth or post-auth resolver body.
              logLabel: "GraphQL field failure",
            },
          )
        }

      return {
        ...fieldConfig,
        resolve: wrapAuthorized(fieldConfig.resolve),
        ...(fieldConfig.subscribe
          ? { subscribe: wrapAuthorized(fieldConfig.subscribe) }
          : {}),
      }
    },
  })
}
