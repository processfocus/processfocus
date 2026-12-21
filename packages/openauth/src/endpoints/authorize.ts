/**
 * Authorization endpoint handler.
 * GET /oauth/authorize
 * @packageDocumentation
 */

import { Effect, Result, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { serializeCookie } from "../http-middleware/cookies"
import { googleConfigurationRoute } from "../provider/google"
import { isValidRedirectUri, normalizeRedirectUri } from "../redirect-uri"
import { getProtocol, hasDuplicateParameters } from "../request"
import { errorJson } from "../response"
import { IssuerCallbacks } from "../services/callbacks"
import { ClientRegistryService } from "../services/client-registry"
import {
  EncryptionService,
  type NoEncryptionKeysError,
} from "../services/encryption"
import { ProviderRegistryService } from "../services/provider-registry"
import type { StorageError } from "../storage/storage"
import type { AuthorizationState, NormalizedClient } from "./types"

const AuthorizationQuery = Schema.Struct({
  client_id: Schema.NonEmptyString,
  redirect_uri: Schema.NonEmptyString,
  response_type: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  state: Schema.optional(Schema.String),
  google_revalidation_sub: Schema.optional(Schema.String),
  google_revalidation_config: Schema.optional(Schema.String),
  audience: Schema.optional(Schema.String),
  code_challenge: Schema.optional(Schema.String),
  code_challenge_method: Schema.optional(Schema.String),
})

/**
 * Validate redirect URI and return normalized form.
 */
function validateRedirectUri(
  client: NormalizedClient,
  redirectURI: string,
): { ok: true; value: string } | { ok: false } {
  if (!isValidRedirectUri(redirectURI, client.redirectUris)) {
    return { ok: false }
  }
  return { ok: true, value: normalizeRedirectUri(redirectURI) }
}

/**
 * Helper to create error redirect response.
 */
const errorRedirect = (
  redirectUri: string,
  error: string,
  description: string,
  state: string | undefined,
) => {
  const target = new URL(redirectUri)
  target.searchParams.set("error", error)
  target.searchParams.set("error_description", description)
  if (state) {
    target.searchParams.set("state", state)
  }
  return Effect.succeed(
    HttpServerResponse.redirect(target.toString(), { status: 302 }),
  )
}

/**
 * Handle GET /oauth/authorize
 * Validates authorization request, sets authorization cookie, and redirects to provider.
 *
 * This endpoint is fully self-contained - it handles cookie setting and returns
 * the final redirect response.
 *
 * Per OAuth 2.0 spec, errors after redirect_uri validation must redirect back
 * to the client with error params, not return JSON errors.
 */
export const handleAuthorize: Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  StorageError | NoEncryptionKeysError,
  | ClientRegistryService
  | EncryptionService
  | ProviderRegistryService
  | IssuerCallbacks
  | HttpServerRequest.HttpServerRequest
> = Effect.gen(function* () {
  const clientRegistry = yield* ClientRegistryService
  const encryption = yield* EncryptionService
  const providerRegistry = yield* ProviderRegistryService
  const callbacks = yield* IssuerCallbacks
  const request = yield* HttpServerRequest.HttpServerRequest

  // Parse query parameters from the URL
  // request.url may be a path with query string or a full URL
  const urlPath = request.url
  const queryStart = urlPath.indexOf("?")
  const searchParams =
    queryStart >= 0
      ? new URLSearchParams(urlPath.slice(queryStart + 1))
      : new URLSearchParams()

  const decoded = Schema.decodeUnknownResult(AuthorizationQuery)(Object.fromEntries(searchParams))
  // Never choose a callback destination from ambiguous routing parameters.
  if (Result.isFailure(decoded) ||
      searchParams.getAll("client_id").length !== 1 ||
      searchParams.getAll("redirect_uri").length !== 1)
    return yield* errorJson("invalid_request", "Invalid authorization parameters", 400)
  const {
    client_id: clientId, redirect_uri: redirectUri, response_type: responseType,
    provider, state, audience,
    google_revalidation_sub: googleRevalidationSubject,
    google_revalidation_config: googleRevalidationConfiguration,
    code_challenge: codeChallenge, code_challenge_method: codeChallengeMethod,
  } = decoded.success

  // Validate client exists (use static registry for authorize endpoint)
  const client = clientRegistry.staticClients.get(clientId)
  if (!client) {
    return yield* errorJson(
      "unauthorized_client",
      `Unknown client: ${clientId}`,
      400,
    )
  }

  const redirectResult = validateRedirectUri(client, redirectUri)
  if (!redirectResult.ok) {
    return yield* errorJson(
      "unauthorized_client",
      `Invalid redirect_uri for client: ${clientId}`,
      400,
    )
  }
  const normalizedRedirect = redirectResult.value

  // After redirect_uri validation, errors redirect back to client (OAuth spec)
  if (hasDuplicateParameters(searchParams)) {
    return yield* errorRedirect(
      normalizedRedirect,
      "invalid_request",
      "Duplicate authorization parameters",
      searchParams.getAll("state").length === 1 ? state : undefined,
    )
  }

  if (responseType !== "code") {
    return yield* errorRedirect(
      normalizedRedirect,
      "invalid_request",
      "Only response_type=code is supported",
      state,
    )
  }

  if (codeChallenge && codeChallengeMethod !== "S256") {
    return yield* errorRedirect(
      normalizedRedirect,
      "invalid_request",
      "code_challenge_method must be S256",
      state,
    )
  }

  if (client.isPublic && (!codeChallenge || codeChallengeMethod !== "S256")) {
    return yield* errorRedirect(
      normalizedRedirect,
      "invalid_request",
      "Public clients must use PKCE with code_challenge_method=S256",
      state,
    )
  }

  if (callbacks.start) {
    yield* callbacks.start(request)
  }

  const input = { clientID: clientId, redirectURI: normalizedRedirect, audience }
  const allowed = yield* callbacks.allow(input, request)

  if (!allowed) {
    return yield* errorJson(
      "unauthorized_client",
      `Client not allowed: ${clientId}`,
      400,
    )
  }

  const staticProviderNames = [...providerRegistry.staticProviders.keys()]
  const hasDummyProvider = staticProviderNames.includes("dummy")
  const allProviders = yield* providerRegistry.listProviders
  const selectedProvider =
    provider ?? (staticProviderNames.length === 1 ? staticProviderNames[0] : undefined)
  const usesGoogle = selectedProvider === "google" && allProviders.includes("google")
  const selectGoogleConfiguration = usesGoogle ? callbacks.selectGoogleConfiguration : undefined
  const googleConfiguration = selectGoogleConfiguration
    ? yield* selectGoogleConfiguration(input)
    : undefined

  if (googleRevalidationSubject !== undefined || googleRevalidationConfiguration !== undefined) {
    if (!googleRevalidationSubject || !state || !usesGoogle ||
      (googleConfiguration ?? null) !== (googleRevalidationConfiguration ?? null)) {
      return yield* errorRedirect(
        normalizedRedirect,
        "invalid_request",
        "Invalid Google revalidation context",
        state,
      )
    }
  }

  if (selectGoogleConfiguration && !googleConfiguration) {
    return yield* errorRedirect(
      normalizedRedirect,
      "unauthorized_client",
      "Google sign-in is not configured for this callback",
      state,
    )
  }

  const authorization: AuthorizationState = {
    response_type: "code",
    redirect_uri: normalizedRedirect,
    state,
    client_id: clientId,
    audience,
    ...(googleRevalidationSubject ? { googleRevalidationSubject } : {}),
    ...(googleConfiguration
      ? { google: { configuration: googleConfiguration, transactionId: crypto.randomUUID() } }
      : {}),
    pkce:
      codeChallenge && codeChallengeMethod
        ? {
            challenge: codeChallenge,
            method: "S256",
          }
        : undefined,
  }

  let redirectUrl: string

  if (selectedProvider && allProviders.includes(selectedProvider)) {
    const route = googleConfiguration
      ? googleConfigurationRoute(googleConfiguration)
      : selectedProvider
    redirectUrl = `/oauth/${route}/authorize`
  } else if (provider) {
    if (hasDummyProvider) {
      yield* Effect.logWarning(
        `Provider '${provider}' not found, falling back to dummy provider`,
      )
      redirectUrl = `/oauth/dummy/authorize`
    } else {
      return yield* errorRedirect(
        normalizedRedirect,
        "invalid_request",
        `Provider '${provider}' is not configured`,
        state,
      )
    }
  } else {
    return yield* errorRedirect(
      normalizedRedirect,
      "invalid_request",
      "Missing parameter: provider",
      state,
    )
  }

  // Encrypt authorization state and set cookie
  const encryptedAuth = yield* encryption.encrypt(authorization)

  const isSecure = getProtocol(request.headers) === "https"
  const cookieValue = serializeCookie("authorization", encryptedAuth, {
    maxAge: 60 * 60 * 24,
    httpOnly: true,
    secure: isSecure,
    sameSite: isSecure ? "none" : "lax",
  })

  return HttpServerResponse.redirect(redirectUrl, { status: 302 }).pipe(
    HttpServerResponse.setHeader("Set-Cookie", cookieValue),
  )
})
