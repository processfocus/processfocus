import { generateKeyPairSync, sign } from "node:crypto"
import { Layer } from "effect"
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
mock.module("@/lib/effect/run-effect", () => ({ runEffect: async () => true }))
mock.module("@/lib/effect/services", () => ({
  CedarAuthorizationLayer: Layer.empty,
}))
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
function origin(secret: string) {
  const requests: string[] = []
  spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init)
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

test("hosted callback establishes a session with one origin-verified JWKS GET and reuses only keys", async () => {
  const requests = origin("expected-secret")
  await callback()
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
