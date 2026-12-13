import type { OAuthUnavailableError } from "@pf/openauth/error"
import { decodeJwtPayload } from "./jwt"
import { sessionAuthorityRetryMessage } from "./session-authority-throttled"

export function oauthUnavailableResponse(
  request: Request,
  error: OAuthUnavailableError,
  accessToken?: string,
): ResponseInit {
  const properties = accessToken
    ? decodeJwtPayload(accessToken)?.properties
    : undefined
  const userId =
    properties && typeof properties === "object" && "userId" in properties
      ? properties.userId
      : undefined
  const failure = error.failure
  const upstreamStatus =
    failure.category === "http" ? failure.status : undefined
  const retryAfter =
    failure.category === "http" || failure.category === "cooldown"
      ? failure.retryAfter
      : undefined
  const requestId =
    request.headers.get("x-request-id") ?? request.headers.get("x-amz-cf-id")

  console.error("[auth] OAuth session verification unavailable", {
    requestId:
      requestId && /^[\w-]{1,128}={0,2}$/.test(requestId)
        ? requestId
        : crypto.randomUUID(),
    pathname: new URL(request.url).pathname,
    operation: error.name,
    category: failure.category,
    upstreamStatus,
    ...(typeof userId === "string" &&
      /^[\w:-]{1,128}$/.test(userId) && { unverifiedUserId: userId }),
  })

  return {
    status: upstreamStatus === 429 ? 429 : 503,
    headers: {
      "Cache-Control": "no-store",
      "Retry-After": retryAfter || "1",
    },
  }
}

export { sessionAuthorityRetryMessage as oauthRetryMessage }
