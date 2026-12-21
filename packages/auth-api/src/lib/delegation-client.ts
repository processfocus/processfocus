import { randomUUID } from "node:crypto"
import { ByteSize, Clock, Effect, Option, Result, Schema } from "effect"
import {
  HttpIncomingMessage,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import { DelegationCredentialService } from "@pf/delegation"
import {
  ClientRegistryService,
  type Issuer,
  type KeyManagementService,
  Storage,
  type StorageService,
  authenticateClient,
  hasDuplicateParameters,
} from "@pf/openauth"

const UNAPPROVED_REGISTRATION_TTL_SECONDS = 30 * 86_400

const registration = Schema.Struct({
  client_name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
  redirect_uris: Schema.NonEmptyArray(
    Schema.NonEmptyString.check(Schema.isMaxLength(2048)),
  ).check(Schema.isMaxLength(5)),
  token_endpoint_auth_method: Schema.optional(Schema.Literal("none")),
})
const ClientId = Schema.String.check(
  Schema.isPattern(/^mcp-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
)
const approval = Schema.Struct({
  resource: Schema.String,
  client_id: ClientId,
  redirect_uri: Schema.String,
  code_challenge: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
  secret: Schema.String.check(Schema.isMaxLength(48)),
})
const validRedirect = (uri: string) => {
  if (!URL.canParse(uri)) return false
  const url = new URL(uri)
  return (
    !url.username &&
    !url.password &&
    !uri.includes("#") &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        !!url.port &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
  )
}
type Registration = typeof registration.Type
export const isDelegationClientId: (id: string | null) => boolean =
  Schema.is(ClientId)
export const lookupDelegationClient = (id: string) =>
  isDelegationClientId(id)
    ? Storage.get<Registration>(["delegation:client", id])
    : Effect.succeed(undefined)

const json = (data: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(data, {
    status,
    headers: { "cache-control": "no-store" },
  })

const authorizeErrors = {
  client_unknown: {
    error: "invalid_client",
    message:
      "This app's registration has expired or is unknown. Close this tab and reconnect the app so it can register again.",
    status: 400,
  },
  redirect_uri_unregistered: {
    error: "invalid_request",
    message:
      "This app's redirect address is not registered. Reconnect the app.",
    status: 400,
  },
  client_lookup_503: {
    error: "temporarily_unavailable",
    message:
      "The app registration could not be checked. Try again, or reconnect the app.",
    status: 503,
  },
}

const rejectAuthorize = (
  request: HttpServerRequest.HttpServerRequest,
  clientId: string | null,
  reason: keyof typeof authorizeErrors,
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function* () {
    const requestId = randomUUID()
    yield* Effect.logWarning("MCP OAuth request rejected", {
      reason,
      action: "mcpAuthorize",
      environment: process.env["PF_ENV"] ?? "local",
      requestId,
      ...(isDelegationClientId(clientId) ? { clientId } : {}),
    })
    const { error, message, status } = authorizeErrors[reason]
    const headers = {
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-request-id": requestId,
      vary: "Accept",
    }
    // Browser navigation needs a recovery page; direct OAuth clients can request JSON.
    if (
      request.headers["accept"]
        ?.split(",")
        .some((type) => type.trim() === "application/json")
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error, error_description: message },
        { status, headers },
      )
    }
    return HttpServerResponse.text(
      `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="oauth-error" content="${error}">
  <title>App connection failed</title>
</head>
<body>
  <main>
    <h1>App connection failed</h1>
    <p>${message}</p>
  </main>
</body>
</html>`,
      { status, headers, contentType: "text/html; charset=utf-8" },
    )
  })

/** OAuth transport for an already authorized Delegation. Never accepts a human token. */
export const makeDelegationClientHandler = Effect.fnUntraced(function* ({
  frontendClientId,
  dashboardClientIds,
}: {
  readonly frontendClientId: string
  readonly dashboardClientIds: ReadonlySet<string>
}) {
  const credentials = yield* Effect.serviceOption(DelegationCredentialService)
  const context = yield* Effect.context<
    ClientRegistryService | KeyManagementService | StorageService
  >()
  // Per-instance write budget for anonymous registrations, shared by callers.
  let registrationWindow = 0
  let registrations = 0
  const handler: Issuer = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const url = new URL(request.url, "http://localhost")
    if (hasDuplicateParameters(url.searchParams))
      return json({ error: "invalid_request" }, 400)
    const registry = yield* ClientRegistryService
    const dashboard = registry.staticClients.get(frontendClientId)
    if (!dashboard || Option.isNone(credentials))
      return json({ error: "unavailable" }, 503)
    const dashboardResource = (value: string | null) => {
      if (!value || !URL.canParse(value)) return undefined
      const resource = new URL(value)
      if (value !== `${resource.origin}/mcp`) return undefined
      return dashboard.redirectUris.some((uri) => {
        const registered = new URL(uri)
        return (
          registered.origin === resource.origin ||
          (registered.origin === "http://localhost" &&
            resource.protocol === "http:" &&
            resource.hostname === "localhost")
        )
      })
        ? resource
        : undefined
    }
    const body = request.json.pipe(
      Effect.provideService(
        HttpIncomingMessage.MaxBodySize,
        ByteSize.bytes(16_384),
      ),
    )
    if (url.pathname === "/oauth/register" && request.method === "POST") {
      const now = yield* Clock.currentTimeMillis
      if (now >= registrationWindow + 60_000) {
        registrations = 0
        registrationWindow = now
      }
      if (++registrations > 60)
        return json({ error: "temporarily_unavailable" }, 429)
      const entry = yield* Schema.decodeUnknownEffect(registration)(yield* body)
      if (!entry.redirect_uris.every(validRedirect))
        return json({ error: "invalid_redirect_uri" }, 400)
      const id = `mcp-${randomUUID()}`
      yield* Storage.set(
        ["delegation:client", id],
        entry,
        UNAPPROVED_REGISTRATION_TTL_SECONDS,
      )
      return json(
        {
          ...entry,
          client_id: id,
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        },
        201,
      )
    }
    if (url.pathname === "/oauth/authorize" && request.method === "GET") {
      const resource = dashboardResource(url.searchParams.get("resource"))
      if (!resource) return json({ error: "invalid_target" }, 400)
      const clientId = url.searchParams.get("client_id")
      const entry = yield* Effect.result(lookupDelegationClient(clientId ?? ""))
      if (Result.isFailure(entry))
        return yield* rejectAuthorize(request, clientId, "client_lookup_503")
      if (!entry.success)
        return yield* rejectAuthorize(request, clientId, "client_unknown")
      const redirectUri = url.searchParams.get("redirect_uri")
      if (!redirectUri || !entry.success.redirect_uris.includes(redirectUri))
        return yield* rejectAuthorize(
          request,
          clientId,
          "redirect_uri_unregistered",
        )
      const consent = new URL("/act-on-behalf/connect", resource)
      consent.search = url.search
      return HttpServerResponse.redirect(consent.href, { status: 303 })
    }
    const { client, method } = yield* authenticateClient(new Map())
    if (!dashboardClientIds.has(client.id) || method !== "client_jwt")
      return json({ error: "invalid_client" }, 401)
    if (
      url.pathname === "/oauth/delegation/client" &&
      request.method === "GET"
    ) {
      const entry = yield* lookupDelegationClient(
        url.searchParams.get("client_id") ?? "",
      )
      return entry ? json(entry) : json({ error: "invalid_client" }, 404)
    }
    if (url.pathname !== "/oauth/delegation/code" || request.method !== "POST")
      return json({ error: "method_not_allowed" }, 405)
    const input = yield* Schema.decodeUnknownEffect(approval, {
      onExcessProperty: "error",
    })(yield* body)
    const entry = yield* lookupDelegationClient(input.client_id)
    if (
      !entry?.redirect_uris.includes(input.redirect_uri) ||
      !dashboardResource(input.resource)
    )
      return json({ error: "invalid_request" }, 400)
    const session = yield* credentials.value.exchange(input.secret)
    const code = randomUUID()
    // Approved public clients can reconnect after expiry. Registration itself grants no access.
    yield* Storage.set(["delegation:client", input.client_id], entry)
    yield* Storage.set(
      ["oauth:code", code],
      {
        type: "providerUser",
        properties: session,
        subject: `delegation:${session.delegation.id}:${session.delegation.generationId}`,
        clientID: input.client_id,
        redirectURI: input.redirect_uri,
        audience: client.audience,
        resource: input.resource,
        scope: session.delegation.viewOnly ? "work:read" : "work:read work:act",
        pkce: { method: "S256", challenge: input.code_challenge },
        ttl: { access: 600, refresh: 14 * 86400 },
        expiresAt: session.delegation.expiresAt,
      },
      60,
    )
    return json({ code })
  }).pipe(
    Effect.provide(context),
    Effect.catchTag("@pf/openauth/StorageError", () =>
      Effect.logError(
        "MCP issuer registration or code storage unavailable",
      ).pipe(Effect.as(json({ error: "temporarily_unavailable" }, 503))),
    ),
    Effect.catchTag("InvalidDelegationSession", (error) =>
      error.unavailable
        ? Effect.logError("MCP issuer Delegation storage unavailable").pipe(
            Effect.as(json({ error: "temporarily_unavailable" }, 503)),
          )
        : Effect.succeed(json({ error: "invalid_grant" }, 400)),
    ),
    Effect.catchTag("@pf/openauth/ClientAuthError", () =>
      Effect.succeed(json({ error: "invalid_client" }, 401)),
    ),
    Effect.catch(() => Effect.succeed(json({ error: "invalid_request" }, 400))),
  )
  return handler
})
