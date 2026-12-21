import { Effect, Result, Schema } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import { getIssuerUrl } from "../../request"
import { errorJson } from "../../response"
import { IssuerCallbacks } from "../../services/callbacks"
import type { KeyManagementService } from "../../services/key-management"
import type { StorageService } from "../../storage/storage"
import { generateTokens } from "../_internal/token-generation"

const accessTokenType = "urn:ietf:params:oauth:token-type:access_token"

const TokenExchange = Schema.Struct({
  grant_type: Schema.Literal("urn:ietf:params:oauth:grant-type:token-exchange"),
  subject_token: Schema.NonEmptyString.check(Schema.isMaxLength(16_384)),
  subject_token_type: Schema.Literals(["urn:ietf:params:oauth:token-type:id_token", accessTokenType]),
  requested_token_type: Schema.optional(Schema.Literal(accessTokenType)),
  client_id: Schema.optional(Schema.String),
  audience: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
})

export const handleTokenExchangeGrant = (form: Map<string, string>): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  IssuerCallbacks | HttpServerRequest.HttpServerRequest | KeyManagementService | StorageService
> =>
  Effect.gen(function* () {
    const callbacks = yield* IssuerCallbacks
    const request = yield* HttpServerRequest.HttpServerRequest
    const decoded = Schema.decodeUnknownResult(TokenExchange, {
      onExcessProperty: "error",
    })(Object.fromEntries(form))
    if (Result.isFailure(decoded) || request.headers["authorization"]) {
      return yield* errorJson("invalid_request", "Invalid token exchange request", 400)
    }
    if (!callbacks.exchange) return yield* errorJson("unsupported_grant_type", "Token exchange unavailable", 400)
    const input = decoded.success
    const admitted = yield* callbacks.exchange({
      assertion: input.subject_token,
      assertionType: input.subject_token_type,
      project: input.project,
      environment: input.environment,
      scope: input.scope,
      clientId: input.client_id,
      audience: input.audience,
      issuer: yield* getIssuerUrl(request.headers),
    })
    const tokens = yield* generateTokens({
      type: admitted.type,
      properties: admitted.properties,
      subject: admitted.subject,
      clientID: admitted.clientId,
      audience: admitted.audience,
      // The admitted absolute deadline below caps this maximum to the binding's lifetime.
      ttl: { access: 5400, refresh: 0 },
      expiresAt: admitted.expiresAt,
      timeUsed: undefined,
      nextToken: undefined,
    }, { generateRefreshToken: false })
    if (admitted.commit) yield* admitted.commit
    return HttpServerResponse.jsonUnsafe({
      access_token: tokens.access,
      token_type: "Bearer",
      issued_token_type: accessTokenType,
      expires_in: tokens.expiresIn,
    }, { headers: { "cache-control": "no-store", pragma: "no-cache" } })
  }).pipe(Effect.catch(() => errorJson("invalid_grant", "Token exchange rejected", 400)))
