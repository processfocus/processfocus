import { generateKeyPairSync, sign } from "node:crypto"
import { readFileSync } from "node:fs"
import { FetchHttpClient } from "effect/http"
import { NextRequest } from "next/server"
import { subjects } from "@pf/auth-session"
import * as originHttp from "@pf/aws-common/origin-http"
import { InvalidAccessTokenError } from "@pf/openauth/error"
import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test"

const issuer = "https://public.example.test"
const jwksUri = "https://blue.example.test/.well-known/jwks.json"
const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")
const environment = process.env
process.env = {
  ...environment,
  FRONTEND_JWT_TOKEN: `header.${encode({ iss: issuer, aud: "dashboard", properties: { clientId: "frontend" } })}.signature`,
  AWS_LAMBDA_FUNCTION_NAME: "test-frontend",
  GRAPHQL_ENDPOINT: "https://blue.example.test/graphql",
  JWKS_URI: jwksUri,
  PF_ORIGIN_VERIFY_BUILD_SECRET: "expected-secret",
}
mock.module("server-only", () => ({}))
// Replace only the network adapter below the real origin verification layer.
mock.module("@pf/aws-common/origin-http", () => ({
  ...originHttp,
  backendHttpLayer: FetchHttpClient.layer,
}))
const cookies = new Map<string, string>()
mock.module("next/headers", () => ({
  cookies: async () => cookies,
  headers: async () => new Headers({ host: "dashboard.example.test" }),
}))
const cache = await import("next/cache")
mock.module("next/cache", () => ({ ...cache, cacheLife() {}, cacheTag() {} }))
const { GET } = await import("../app/api/auth/callback/route")
const { getAuthClient } = await import("../lib/auth/client")

const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
})
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "current" }
function accessToken(
  claims: { exp?: number; aud?: string; iss?: string } = {},
  kid = jwk.kid,
) {
  const payload = encode({
    iss: issuer,
    aud: "dashboard",
    exp: Math.floor(Date.now() / 1000) + 60,
    mode: "access",
    type: "providerUser",
    properties: {
      userId: "user",
      email: "user@example.test",
      roles: ["/Support"],
      orgUnitId: "org",
      orgUnitPath: "/",
    },
    ...claims,
  })
  const input = `${encode({ alg: "ES256", kid })}.${payload}`
  const signature = sign("sha256", Buffer.from(input), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  })
  return `${input}.${signature.toString("base64url")}`
}

const token = accessToken()
function origin(secret: string, throttles = 0, resetConnection = false) {
  const requests: string[] = []
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    if (request.url === process.env["GRAPHQL_ENDPOINT"]) {
      if (resetConnection) {
        resetConnection = false
        throw new TypeError("fetch failed")
      }
      if (throttles-- > 0) return new Response("Rate Exceeded", { status: 429 })
      const schema = readFileSync(
        new URL(
          "../../../packages/auth-policy/cedar/schema.cedarschema",
          import.meta.url,
        ),
        "utf8",
      )
      return Response.json({
        data: {
          cedarPolicies: {
            schema,
            policies: [
              'permit(principal, action == PF::Action::"login", resource);',
            ],
          },
        },
      })
    }
    requests.push(`${request.method} ${request.url}`)
    const header = request.headers.get("x-pf-origin-verify")
    if (request.url === `${issuer}/oauth/token` && !header)
      return Response.json({
        access_token: token,
        refresh_token: "refresh",
        expires_in: 60,
        refresh_expires_in: 600,
      })
    if (request.url === jwksUri && header === secret)
      return Response.json({ keys: [jwk] })
    return new Response(null, { status: 403 })
  })
  return requests
}
afterAll(() => {
  process.env = environment
})
afterEach(() => {
  mock.restore()
  cookies.clear()
  globalThis.pfDashboardAuthClient = undefined
})
const callback = () =>
  GET(
    new NextRequest(
      "https://dashboard.example.test/api/auth/callback?code=code&state=test",
      { headers: { cookie: "oauth_state=test" } },
    ),
  )

test("hosted callback recovers from a connection reset and Cedar throttling, establishes a session with one origin-verified JWKS GET and reuses only keys", async () => {
  const requests = origin("expected-secret", 2, true)
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  const error = spyOn(console, "error").mockImplementation(() => {})
  await callback()
  expect(warn).toHaveBeenCalledWith(
    expect.objectContaining({ operation: "CedarPolicies", status: 429 }),
  )
  expect(error).not.toHaveBeenCalled()
  expect(cookies.get("access_token")).toBe(token)
  expect(requests).toEqual([`POST ${issuer}/oauth/token`, `GET ${jwksUri}`])
  requests.length = 0
  const verify = async (jwt: string) =>
    (await getAuthClient().verify(subjects, jwt)).err
  expect(await verify(token)).toBeUndefined()
  for (const claims of [
    { exp: 1 },
    { aud: "wrong" },
    { iss: "https://wrong.example.test" },
  ])
    expect(await verify(accessToken(claims))).toBeInstanceOf(
      InvalidAccessTokenError,
    )
  expect(requests).toEqual([])
  expect(await verify(accessToken({}, "unknown"))).toBeInstanceOf(
    InvalidAccessTokenError,
  )
  expect(await verify(accessToken({}, "another"))).toMatchObject({
    failure: { category: "cooldown", retryAfter: "30" },
  })
  expect(requests).toEqual([`GET ${jwksUri}`])
})

test("a warm hosted callback can still authorize during sustained Cedar throttling", async () => {
  origin("expected-secret")
  await callback()
  expect(cookies.get("access_token")).toBe(token)
  cookies.clear()
  origin("expected-secret", Infinity)
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  await callback()
  expect(cookies.get("access_token")).toBe(token)
  expect(warn).toHaveBeenCalled()
})

test("failed callback correlates the upstream denial with the browser response", async () => {
  origin("rotated")
  const log = spyOn(console, "error").mockImplementation(() => {})
  const response = await callback()
  const requestId = response.headers.get("x-pf-request-id")
  expect(requestId).toBeTruthy()
  expect(log).toHaveBeenCalledWith(
    expect.objectContaining({
      message: "Token verification failed after exchange",
      upstreamStatus: 403,
      requestId,
    }),
  )
})

const { sealGoogleAttempt } = await import("../lib/auth/google-revalidation")
const attempt = sealGoogleAttempt({
  subject: "google-user",
  configuration: "external",
  state: "private-state",
  destination: "/",
})

test.each([
  ["invalid_request", undefined, "none", "warn"],
  ["access_denied", "private-state", "plain", "warn"],
  ["interaction_required", attempt, "google-valid", "warn"],
  [
    "login_required",
    "google-revalidation.invalid",
    "google-expired-invalid",
    "warn",
  ],
  ["consent_required", undefined, "none", "warn"],
  ["account_selection_required", undefined, "none", "warn"],
  [null, undefined, "none", "warn"],
  ["server_error", attempt, "google-valid", "error"],
  ["temporarily_unavailable", undefined, "none", "error"],
  ["private-unknown", undefined, "none", "error"],
] as const)(
  "callback rejection %s logs safe context at the correct level",
  async (error, state, kind, level) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const failure = spyOn(console, "error").mockImplementation(() => {})
    const url = new URL(
      "https://dashboard.example.test/api/auth/callback?state=private-state",
    )
    if (error) url.searchParams.set("error", error)
    if (error === "server_error")
      url.searchParams.set("error_description", "provider_error")
    const response = await GET(
      new NextRequest(url, {
        headers: { cookie: state ? `oauth_state=${state}` : "" },
      }),
    )
    if (error === "invalid_request")
      expect(response.headers.get("location")).toBe(
        "https://dashboard.example.test/login?error=auth_failed",
      )
    expect(level === "warn" ? failure : warn).not.toHaveBeenCalled()
    expect(level === "warn" ? warn : failure).toHaveBeenCalledWith(
      expect.objectContaining({
        error: error === "private-unknown" ? "unknown" : error,
        hasErrorDescription: error === "server_error",
        stateCookieKind: kind,
        stateMatched: kind === "plain" || kind === "google-valid",
        ...(error === "server_error" && { reason: "provider_error" }),
      }),
    )
    expect(JSON.stringify([warn.mock.calls, failure.mock.calls])).not.toContain(
      "private-",
    )
  },
)

test.each([
  ["access", true],
  ["access", false],
  ["reauthentication", true],
  ["reauthentication", false],
  ["reauthentication with expired access cookie", true],
] as const)(
  "logs the %s identity only when verified (valid: %s)",
  async (source, valid) => {
    origin("expected-secret")
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const jwt = valid ? token : accessToken({ exp: 1 })
    const state = encodeURIComponent(
      JSON.stringify({ state: "private-state", accessToken: jwt }),
    )
    const request = new NextRequest(
      "https://dashboard.example.test/api/auth/callback?error=invalid_request&state=private-state&code=private-code&error_description=private-description",
      {
        headers: {
          cookie:
            source === "access"
              ? `access_token=${jwt}`
              : `oauth_state=${state}`,
        },
      },
    )
    if (source === "reauthentication with expired access cookie")
      request.cookies.set("access_token", accessToken({ exp: 1 }))
    await GET(request)
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        stateCookieKind: source === "access" ? "none" : "reauthentication",
        stateMatched: source !== "access",
        hasErrorDescription: true,
        userId: valid ? "user" : undefined,
      }),
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain("private-")
    expect(JSON.stringify(warn.mock.calls)).not.toContain(jwt)
  },
)
