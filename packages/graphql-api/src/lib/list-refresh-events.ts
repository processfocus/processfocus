import { Context, Effect, Option } from "effect"
import { isUserPrincipal } from "@pf/auth-policy"
import { OrganisationProvider, normalizePath } from "@pf/process"
import { RequestTime } from "@pf/request-time"
import { buildPrincipal } from "./authorization"
import { RealtimeEvent } from "./delegated-realtime"
import { acceptVerifiedGraphqlJwt } from "./delegation-boundary"
import { ResolverRuntime } from "./graphql-api"
import { canReadList } from "./list-field-authorization"
import { createResolverExecutor } from "./resolver-utils"
import { isProviderUserSession } from "./session-guards"
import type { UserContext } from "./types"

export class ListRefreshEvents extends Context.Service<
  ListRefreshEvents,
  {
    readonly emit: (path: string) => Effect.Effect<void>
    readonly subscribe: (
      path: string,
    ) => Effect.Effect<AsyncIterableIterator<string>>
  }
>()("@pf/graphql-api/ListRefreshEvents") {}

const canWatchList = (path: string, context: UserContext) =>
  Effect.gen(function* () {
    const { organisation } = yield* OrganisationProvider
    const list = organisation.listByPath(path)
    if (!list?.watchTableNames?.length) return false

    const props = context.jwt?.properties
    if (!isProviderUserSession(props)) return false
    // The realtime guard refreshes delegated, SSO and workload authority.
    // Ordinary Provider User sessions also need a live assignment check here.
    const jwt =
      props.delegation || props.sso || props.workload
        ? context.jwt
        : yield* acceptVerifiedGraphqlJwt(context.jwt)
    const principal = yield* buildPrincipal({ ...context, jwt })
    return (
      isUserPrincipal(principal) && (yield* canReadList(principal, path, list))
    )
  }).pipe(
    Effect.provideService(RequestTime, context._requestTime),
    Effect.orElseSucceed(() => false),
  )

export const makeListRefreshSubscription = Effect.gen(function* () {
  const { runPromise } = createResolverExecutor(yield* ResolverRuntime)
  return {
    subscribe: (
      _parent: unknown,
      { listPath }: { readonly listPath: string },
      context: UserContext,
    ) =>
      Effect.gen(function* () {
        const service = yield* Effect.serviceOption(ListRefreshEvents)
        const path = normalizePath(listPath)
        if (Option.isNone(service) || !(yield* canWatchList(path, context))) {
          return {
            async *[Symbol.asyncIterator]() {},
          }
        }
        const source = yield* service.value.subscribe(path)
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                const result = await source.next()
                if (result.done) return result
                return {
                  done: false as const,
                  value: new RealtimeEvent(async (current) => {
                    const allowed = await runPromise(
                      canWatchList(path, current),
                      current._realtimeAbortSignal
                        ? { signal: current._realtimeAbortSignal }
                        : undefined,
                    )
                    return allowed ? { listRefresh: true } : null
                  }),
                }
              },
              return: () =>
                source.return?.() ?? Promise.resolve({ done: true }),
            }
          },
        }
      }),
  }
})
