import "server-only"
import { setTimeout } from "node:timers/promises"
import { HttpClientError } from "effect/http"
import { ClientError, GraphQLClient } from "graphql-request"
import { PHASE_PRODUCTION_BUILD } from "next/constants"
import { requestBackend } from "../backend-http"
import { getGraphqlEndpoint } from "./endpoint"

/**
 * Creates a GraphQL client for server-side use with Bearer token auth.
 * Use this in Server Components and Server Actions.
 */
export function createServerGraphqlClient(
  accessToken: string,
  signal?: AbortSignal,
): GraphQLClient {
  return new GraphQLClient(getGraphqlEndpoint(), {
    fetch: requestBackend,
    signal: signal ?? null,
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  })
}

export function isTransientReadError(error: unknown): boolean {
  if (error instanceof ClientError) {
    const { status } = error.response
    return status === 429 || (status >= 500 && status < 600)
  }
  return (
    (HttpClientError.isHttpClientError(error) &&
      error.reason._tag === "TransportError") ||
    (error instanceof Error &&
      (error.name === "AbortError" || error.name === "TimeoutError"))
  )
}

/** Only opt in idempotent reads. Prerender must fail fast on bad build inputs. */
export async function retryGraphqlRead<T>(
  accessToken: string,
  operation: "CedarPolicies" | "OrgIdentity",
  read: (client: GraphQLClient) => Promise<T>,
): Promise<T> {
  if (process.env["NEXT_PHASE"] === PHASE_PRODUCTION_BUILD) {
    const client = createServerGraphqlClient(accessToken)
    try {
      return await read(client)
    } catch {
      await setTimeout(300)
      return read(client)
    }
  }

  const signal = AbortSignal.timeout(2800)
  const client = createServerGraphqlClient(accessToken, signal)
  let lastFailure: Error | undefined
  for (let delay = 150; ; delay *= 2) {
    try {
      const result = await read(client)
      if (lastFailure)
        console.warn({
          message: "GraphQL read recovered",
          operation,
          project: process.env["PF_PROJECT"] ?? "local",
          reason: lastFailure.name,
          status:
            lastFailure instanceof ClientError
              ? lastFailure.response.status
              : undefined,
        })
      return result
    } catch (error) {
      if (signal.aborted) throw lastFailure ?? signal.reason
      if (
        !(error instanceof Error) ||
        !isTransientReadError(error) ||
        delay > 1200
      )
        throw error
      lastFailure = error
      // If the deadline interrupts backoff, preserve the upstream failure.
      await setTimeout(delay * (0.75 + Math.random() * 0.5), undefined, {
        signal,
      }).catch(() => {
        throw error
      })
    }
  }
}
