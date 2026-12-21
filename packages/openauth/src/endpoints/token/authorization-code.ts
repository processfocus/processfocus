/**
 * Authorization code grant handler for token endpoint.
 * @packageDocumentation
 */

import { Effect, Result, Schema } from "effect"
import type { HttpServerRequest, HttpServerResponse } from "effect/http"
import { validatePKCE } from "../../pkce"
import { tryNormalizeRedirectUri } from "../../redirect-uri"
import { errorJson, noStoreJson, sessionValidationError } from "../../response"
import { IssuerCallbacks } from "../../services/callbacks"
import type { ClientRegistryService } from "../../services/client-registry"
import type {
  KeyManagementService,
  NoSigningKeysError,
} from "../../services/key-management"
import {
  Storage,
  type StorageError,
  type StorageService,
} from "../../storage/storage"
import {
  authenticateClient,
  buildInvalidClientResponse,
} from "../_internal/client-authentication"
import { generateTokens } from "../_internal/token-generation"
import type { MissingHostError, OAuthEndpointError } from "../errors"
import { InvariantViolationError } from "../errors"
import type { AuthorizationState } from "../types"

const AuthorizationCode = Schema.Struct({
  grant_type: Schema.Literal("authorization_code"),
  code: Schema.NonEmptyString,
  redirect_uri: Schema.NonEmptyString,
  code_verifier: Schema.optional(Schema.String),
  resource: Schema.optional(Schema.String),
  client_id: Schema.optional(Schema.String),
})

/**
 * Handle grant_type=authorization_code
 * Exchanges an authorization code for tokens.
 */
export const handleAuthorizationCodeGrant = (
  form: Map<string, string>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  | StorageError
  | MissingHostError
  | OAuthEndpointError
  | NoSigningKeysError
  | InvariantViolationError,
  | IssuerCallbacks
  | ClientRegistryService
  | KeyManagementService
  | HttpServerRequest.HttpServerRequest
  | StorageService
> =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownResult(AuthorizationCode)(Object.fromEntries(form))
    if (Result.isFailure(decoded))
      return yield* errorJson("invalid_request", "Invalid authorization code request", 400)
    const { code, redirect_uri: redirectParam, resource: requestedResource,
      client_id: requestClientId, code_verifier: codeVerifier } = decoded.success

    const authResult = yield* authenticateClient(form).pipe(
      Effect.catchTag("@pf/openauth/ClientAuthError", (error) =>
        Effect.succeed({ error } as const),
      ),
    )

    if ("error" in authResult) {
      return yield* buildInvalidClientResponse(authResult.error.description)
    }

    const { client } = authResult

    const normalizeResult = tryNormalizeRedirectUri(redirectParam)
    if (!normalizeResult.ok) {
      return yield* errorJson(
        "invalid_redirect_uri",
        "Redirect URI mismatch",
        400,
      )
    }
    const normalizedRedirect = normalizeResult.value

    const key = ["oauth:code", code]
    const payload = yield* Storage.get<{
      type: string
      properties: Record<string, unknown>
      clientID: string
      redirectURI: string
      subject: string
      audience?: string
      resource?: string
      scope?: string
      ttl: {
        access: number
        refresh: number
      }
      pkce?: AuthorizationState["pkce"]
      expiresAt?: number
    }>(key)

    if (!payload) {
      return yield* errorJson(
        "invalid_grant",
        "Authorization code has been used or expired",
        400,
      )
    }

    const expectedRedirect = payload.resource ? redirectParam : normalizedRedirect
    if (payload.redirectURI !== expectedRedirect) {
      return yield* errorJson(
        "invalid_redirect_uri",
        "Redirect URI mismatch",
        400,
      )
    }

    if (payload.resource && requestedResource !== undefined && requestedResource !== payload.resource)
      return yield* errorJson("invalid_target", "Resource mismatch", 400)

    if (requestClientId && requestClientId !== client.id) {
      return yield* errorJson(
        "unauthorized_client",
        "Client is not authorized to use this authorization code",
        403,
      )
    }

    if (payload.clientID !== client.id) {
      return yield* errorJson(
        "unauthorized_client",
        "Client is not authorized to use this authorization code",
        403,
      )
    }

    if (client.isPublic && !payload.pkce) {
      return yield* errorJson(
        "invalid_grant",
        "PKCE is required for this client",
        400,
      )
    }

    if (payload.pkce) {
      if (!codeVerifier) {
        return yield* errorJson("invalid_grant", "Missing code_verifier", 400)
      }

      const pkceValid = yield* Effect.promise(() =>
        validatePKCE(codeVerifier, payload.pkce!.challenge, payload.pkce!.method),
      ).pipe(Effect.withSpan("auth.validatePKCE"))
      if (!pkceValid) {
        return yield* errorJson(
          "invalid_grant",
          "Code verifier does not match",
          400,
        )
      }
    }

    let properties = payload.properties
    if (payload.resource) {
      const callbacks = yield* IssuerCallbacks
      if (!callbacks.onRefresh)
        return yield* errorJson("invalid_grant", "Session validation unavailable", 400)
      const current = yield* callbacks.onRefresh({
        type: payload.type,
        clientId: client.id,
        properties,
        scope: undefined,
      }).pipe(Effect.result)
      if (Result.isFailure(current)) return yield* sessionValidationError(current.failure)
      properties = current.success.properties
    }
    if (!(yield* Storage.take(key))) {
      return yield* errorJson(
        "invalid_grant",
        "Authorization code has been used or expired",
        400,
      )
    }
    const tokens = yield* generateTokens({
      type: payload.type,
      properties,
      subject: payload.subject,
      clientID: payload.clientID,
      audience: payload.audience,
      resource: payload.resource,
      scope: payload.scope,
      ttl: payload.ttl,
      expiresAt: payload.expiresAt,
      timeUsed: undefined,
      nextToken: undefined,
    })

    const refreshToken = tokens.refresh
    const refreshExpiresIn = tokens.refreshExpiresIn
    if (!refreshToken || refreshExpiresIn === undefined) {
      return yield* new InvariantViolationError({
        message:
          "Invariant violation: authorization_code flow must issue a refresh token",
      })
    }

    return yield* noStoreJson({
      access_token: tokens.access,
      ...(payload.scope ? { scope: payload.scope, token_type: "Bearer" } : {}),
      expires_in: tokens.expiresIn,
      refresh_token: refreshToken,
      refresh_expires_in: refreshExpiresIn,
    })
  })
