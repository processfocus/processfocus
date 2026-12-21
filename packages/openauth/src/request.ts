/**
 * Request helper utilities for working with HttpServerRequest.
 *
 * @packageDocumentation
 */

import { ByteSize, Effect, Schema } from "effect"
import { HttpServerRequest } from "effect/http"
import { MissingHostError, OAuthEndpointError } from "./endpoints/errors"
import { formValues } from "./util"

const MaxOAuthFormSize = ByteSize.bytes(65_536)
export const MaxPasskeyBodySize = ByteSize.bytes(262_144)

export const hasDuplicateParameters = (params: URLSearchParams): boolean =>
  new Set(params.keys()).size !== params.size

const Bearer = Schema.String.check(Schema.isPattern(/^Bearer +[A-Za-z0-9._~+/-]+=*$/i))

export const bearerToken = (header: string | undefined): string | undefined =>
  Schema.is(Bearer)(header) ? header.slice(7).trimStart() : undefined

// Form fields are single-valued. Reject duplicates before any grant or
// provider can interpret the collapsed map differently.
export const readOAuthForm = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<Map<string, string> | undefined> =>
  request.urlParamsBody.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, MaxOAuthFormSize),
    Effect.map((fields) => {
      const form = formValues(fields)
      return fields.params.length === form.size ? form : undefined
    }),
    Effect.catch(({ reason }) =>
      reason._tag === "RequestParseError" && reason.reason === "BodyTooLarge"
        ? Effect.logDebug("OAuth form exceeded the request size limit").pipe(Effect.as(undefined))
        : Effect.succeed(undefined),
    ),
  )

// Subjects may themselves contain colons; only the final segment is the secret.
export const refreshTokenParts = (
  value: string | undefined,
): { readonly subject: string; readonly secret: string } | undefined => {
  if (!value) return undefined
  const separator = value.lastIndexOf(":")
  if (separator < 1 || separator === value.length - 1) return undefined
  return { subject: value.slice(0, separator), secret: value.slice(separator + 1) }
}

/**
 * Headers object type for request header extraction.
 */
type Headers = Readonly<Record<string, string | undefined>>

/**
 * Extract host from request headers.
 *
 * Priority order (for reverse proxy / Lambda / CloudFront scenarios):
 * 1. x-forwarded-host (set by reverse proxy with original client-facing host)
 * 2. host (direct request host)
 *
 * @param headers - Request headers object
 * @returns The host, or undefined if neither header is present
 */
export const getHost = (headers: Headers): string | undefined =>
  headers["x-forwarded-host"] ?? headers["host"]

/**
 * Extract protocol from request headers.
 *
 * @param headers - Request headers object
 * Trust CloudFront's viewer protocol before the proxy hop's protocol:
 * Lambda Web Adapter preserves headers but forwards to the app over HTTP.
 * Proxies must overwrite these headers; direct callers are not trusted proxies.
 * Missing headers mean local HTTP. Invalid values must not downgrade to HTTP.
 */
export const getProtocol = (headers: Headers): "http" | "https" | undefined => {
  const protocol =
    headers["cloudfront-forwarded-proto"] ??
    headers["x-forwarded-proto"] ??
    "http"
  return protocol === "http" || protocol === "https" ? protocol : undefined
}

/**
 * Extract issuer URL from request headers.
 *
 * Priority order (for reverse proxy / Lambda / CloudFront scenarios):
 * 1. x-forwarded-host (set by reverse proxy with original client-facing host)
 * 2. host (direct request host)
 *
 * Protocol is determined by getProtocol (defaults to local HTTP).
 * Fails with MissingHostError if neither host nor x-forwarded-host header is present.
 *
 * @param headers - Request headers object
 * @returns Effect with the issuer URL (e.g., "https://example.com")
 */
export const getIssuerUrl = (
  headers: Headers,
): Effect.Effect<string, MissingHostError | OAuthEndpointError> => {
  const host = getHost(headers)
  if (!host) {
    return Effect.fail(new MissingHostError())
  }
  const protocol = getProtocol(headers)
  if (!protocol) {
    return Effect.fail(new OAuthEndpointError({
      error: "invalid_request",
      description: "Invalid forwarded protocol header",
      statusCode: 400,
    }))
  }
  return Effect.succeed(`${protocol}://${host}`)
}

/**
 * Get relative URL from current request.
 * Uses x-original-path header if set (for lazy-loaded providers where URL was rewritten).
 *
 * Fails with MissingHostError if neither host nor x-forwarded-host header is present.
 */
export const getRelativeUrl = (
  request: HttpServerRequest.HttpServerRequest,
  path: string,
): Effect.Effect<string, MissingHostError | OAuthEndpointError> =>
  Effect.gen(function* () {
    const url = new URL(request.url, "http://localhost")
    const origin = yield* getIssuerUrl(request.headers)
    // Use x-original-path if set (for lazy-loaded providers where URL was rewritten)
    const originalPath = request.headers["x-original-path"]
    const pathname =
      typeof originalPath === "string" ? originalPath : url.pathname
    const base = origin + pathname.replace(/\/[^/]*$/, "")
    return `${base}/${path.replace(/^\.\//, "")}`
  })
