import "server-only"
import {
  type Session,
  hasVerifiedGoogleWorkspace,
  isConsoleWorkspaceSession,
  requiresGoogleWorkspace,
  subjects,
} from "@pf/auth-session"
import { retryAfterDelay } from "@pf/openauth/client"
import { decodeJwtPayload } from "./jwt"
import {
  SessionAuthorityThrottled,
  sessionAuthorityRetryMessage,
} from "./session-authority-throttled"
import { getGraphqlEndpoint } from "@/lib/graphql/endpoint"

const AUTHORITY_ATTEMPTS = 3
const AUTHORITY_BUDGET_MS = 10_000
const AUTHORITY_BACKOFF_MS = 125

async function fetchSessionAuthority(
  endpoint: string,
  accessToken: string,
  query:
    | "query SessionAuthority { __typename }"
    | "query DelegatedSessionAuthority { delegatedSession }",
): Promise<Response> {
  const deadline = performance.now() + AUTHORITY_BUDGET_MS
  const signal = AbortSignal.timeout(AUTHORITY_BUDGET_MS)
  const options = {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
    cache: "no-store",
    redirect: "error",
    signal,
  } satisfies RequestInit

  let response = await fetch(endpoint, options)
  for (let attempt = 1; response.status === 429; attempt += 1) {
    const retryAfter = response.headers.get("Retry-After")?.trim() ?? null
    const delay = retryAfterDelay(retryAfter)
    const backoff = AUTHORITY_BACKOFF_MS * 2 ** (attempt - 1)
    const throttled = new SessionAuthorityThrottled({
      message: sessionAuthorityRetryMessage,
      retryAfter:
        retryAfter !== null && delay !== undefined
          ? retryAfter
          : String(Math.ceil(backoff / 1000)),
    })
    void response.body?.cancel().catch(() => undefined)
    const wait = delay ?? backoff
    if (attempt >= AUTHORITY_ATTEMPTS || wait >= deadline - performance.now())
      throw throttled
    if (wait > 0)
      await new Promise<void>((resolve) => setTimeout(resolve, wait))
    if (signal.aborted || performance.now() >= deadline) throw throttled
    try {
      response = await fetch(endpoint, options)
    } catch {
      // No new authority response arrived; the last result is still retryable.
      throw throttled
    }
  }
  return response
}

/** Call only after signature, issuer, audience and expiry verification. No caching. */
export async function acceptVerifiedSession(
  session: Session,
  accessToken: string,
): Promise<Session | null> {
  if (isConsoleWorkspaceSession(session)) return null
  if (
    requiresGoogleWorkspace() &&
    !hasVerifiedGoogleWorkspace(session, Date.now())
  )
    return null

  const claims = decodeJwtPayload(accessToken)
  const properties = claims?.properties
  const tokenHasWorkload =
    typeof properties === "object" &&
    properties !== null &&
    "workload" in properties
  if (tokenHasWorkload !== "workload" in session) return null
  if (tokenHasWorkload) {
    if (
      !session.workload ||
      !claims?.exp ||
      Date.now() >= Math.min(claims.exp * 1000, session.workload.expiresAt) ||
      claims.exp * 1000 > session.workload.expiresAt ||
      ("email" in session &&
        (session.humanSession ||
          session.humanAuthentication ||
          session.delegation))
    )
      return null
    return "email" in session
      ? acceptCurrentProviderUser(session, accessToken)
      : session
  }
  const tokenHasDelegation =
    typeof properties === "object" &&
    properties !== null &&
    "delegation" in properties
  // A frontend-supplied marker cannot upgrade a human token, and schema
  // projection must not strip a signed marker into a human/service session.
  if (tokenHasDelegation !== "delegation" in session) return null
  if (!("delegation" in session)) {
    if ("delegationRoleSelection" in session) return null
    return "email" in session
      ? acceptCurrentProviderUser(session, accessToken)
      : session
  }
  if (
    !("email" in session) ||
    !session.delegation ||
    session.humanAuthentication !== undefined
  )
    return null
  try {
    const endpoint = getGraphqlEndpoint()
    const url = new URL(endpoint)
    if (
      url.protocol !== "https:" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      return null
    const response = await fetchSessionAuthority(
      endpoint,
      accessToken,
      "query DelegatedSessionAuthority { delegatedSession }",
    )
    if (!response.ok) return null
    const body: unknown = await response.json()
    if (
      typeof body !== "object" ||
      body === null ||
      "errors" in body ||
      !("data" in body) ||
      typeof body.data !== "object" ||
      body.data === null ||
      !("delegatedSession" in body.data)
    )
      return null
    const parsed = await subjects.providerUser["~standard"].validate(
      body.data.delegatedSession,
    )
    if (parsed.issues) return null
    const current = parsed.value
    const expiry = claims?.exp
    if (
      !current.delegation ||
      current.humanAuthentication !== undefined ||
      current.userId !== session.userId ||
      current.email !== session.email ||
      current.delegation.id !== session.delegation.id ||
      current.delegation.generationId !== session.delegation.generationId ||
      current.delegation.expiresAt !== session.delegation.expiresAt ||
      Date.now() >= current.delegation.expiresAt ||
      !expiry ||
      expiry * 1000 > current.delegation.expiresAt
    )
      return null
    return current
  } catch (error) {
    if (error instanceof SessionAuthorityThrottled) throw error
    // Never propagate credential-bearing transport/schema error objects.
    return null
  }
}

/** The existing protected API boundary owns live human/workload authority. */
async function acceptCurrentProviderUser(
  session: Session,
  accessToken: string,
): Promise<Session | null> {
  try {
    const response = await fetchSessionAuthority(
      getGraphqlEndpoint(),
      accessToken,
      "query SessionAuthority { __typename }",
    )
    if (!response.ok) return null
    const body: unknown = await response.json()
    if (
      typeof body !== "object" ||
      body === null ||
      "errors" in body ||
      !("data" in body) ||
      !body.data
    )
      return null
    return session
  } catch (error) {
    if (error instanceof SessionAuthorityThrottled) throw error
    return null
  }
}
