import { AsyncLocalStorage } from "node:async_hooks"
import { setTimeout as sleep } from "node:timers/promises"
import {
  type JwtPluginOptions,
  createRemoteJwksSigningKeyProvider,
  useJWT,
} from "@graphql-yoga/plugin-jwt"
import { Data, Effect, Predicate } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { GraphQLError, getOperationAST, parse } from "graphql"
import type { Plugin } from "graphql-yoga"
import { type JWTVerifyGetKey, createRemoteJWKSet, customFetch } from "jose"

const cacheMaxAge = 60 * 60_000
const retryDelays = [100, 200]

class JwksThrottled extends Data.TaggedError("JwksThrottled") {}

export const isJwksThrottled = (cause: unknown): boolean =>
  cause instanceof JwksThrottled

const fetchJwks = async (
  http: HttpClient.HttpClient,
  url: string,
  headers?: Headers,
): Promise<Response> => {
  for (let attempt = 0; ; attempt++) {
    const response = await Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* HttpClient.withScope(http).execute(
          HttpClientRequest.get(url, headers ? { headers } : undefined),
        )
        return new Response(
          result.status === 200 ? yield* result.arrayBuffer : null,
          {
            status: result.status,
            headers: result.headers,
          },
        )
      }).pipe(Effect.scoped),
    )
    if (response.status !== 429) return response
    const backoff = retryDelays[attempt]
    if (backoff === undefined) throw new JwksThrottled()
    await sleep(backoff * (1 + Math.random()))
  }
}

export const createDelegationJwks = (
  uri: string,
  http: HttpClient.HttpClient,
): JWTVerifyGetKey =>
  createRemoteJWKSet(new URL(uri), {
    cacheMaxAge,
    // The supplied transport bounds connection setup; do not forward JOSE's
    // total request deadline to it.
    [customFetch]: (url, init) =>
      fetchJwks(http, url, new Headers(init.headers)),
  })

const operationName = (params: unknown): string => {
  if (!Predicate.isObject(params)) return "unknown"
  const { operationName, query } = params
  if (typeof operationName === "string") return operationName
  if (typeof query !== "string") return "unknown"
  try {
    return getOperationAST(parse(query))?.name?.value ?? "anonymous"
  } catch {
    return "unknown"
  }
}

const authenticationUnavailable = (): GraphQLError =>
  new GraphQLError("Authentication is temporarily unavailable", {
    extensions: {
      code: "AUTHENTICATION_UNAVAILABLE",
      http: { status: 503, headers: { "retry-after": "1" } },
    },
  })

export const useRemoteJwt = (
  jwksUri: string,
  http: HttpClient.HttpClient,
  options: Omit<
    JwtPluginOptions,
    "signingKeyProviders" | "singingKeyProviders"
  >,
): Plugin => {
  const signingKey = createRemoteJwksSigningKeyProvider({
    jwksUri,
    cacheMaxAge,
    fetcher: async (url) => {
      const response = await fetchJwks(http, url)
      if (!response.ok) throw new Error(`JWKS HTTP ${response.status}`)
      const jwks: unknown = await response.json()
      if (
        typeof jwks !== "object" ||
        jwks === null ||
        !("keys" in jwks) ||
        !Array.isArray(jwks.keys)
      )
        throw new Error("Invalid JWKS response")
      return jwks
    },
  })

  // Yoga swallows signing-key provider errors. Track only exhausted HTTP 429s
  // within the current verification so other requests and errors are unaffected.
  const verification = new AsyncLocalStorage<{ throttled: boolean }>()
  const plugin = useJWT({
    ...options,
    signingKeyProviders: [
      async (kid) => {
        try {
          return await signingKey(kid)
        } catch (error) {
          const attempt = verification.getStore()
          if (attempt && isJwksThrottled(error)) attempt.throttled = true
          throw error
        }
      },
    ],
  })
  const wasThrottled = async (verify: () => unknown): Promise<boolean> => {
    const attempt = { throttled: false }
    try {
      await verification.run(attempt, verify)
      return false
    } catch (error) {
      if (!attempt.throttled) throw error
      return true
    }
  }
  return {
    ...plugin,
    async onRequestParse(payload) {
      if (!(await wasThrottled(() => plugin.onRequestParse?.(payload)))) return
      return {
        onRequestParseDone({ requestParserResult }) {
          payload.serverContext.log.error(
            {
              operation: Array.isArray(requestParserResult)
                ? requestParserResult.map(operationName)
                : operationName(requestParserResult),
              origin: payload.request.headers.get("origin"),
              upstreamStatus: 429,
            },
            "Authentication JWKS throttled",
          )
          throw authenticationUnavailable()
        },
      }
    },
    async onContextBuilding(payload) {
      if (await wasThrottled(() => plugin.onContextBuilding?.(payload)))
        throw authenticationUnavailable()
    },
  }
}
