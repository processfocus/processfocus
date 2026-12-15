import { generateKeyPairSync, sign } from "node:crypto"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { createClient } from "@pf/openauth/client"
import { InvalidSubjectError } from "@pf/openauth/error"
import { mockBackendHttp } from "./support/mock-backend-http"
import { mock } from "bun:test"

mock.module("server-only", () => ({}))
mockBackendHttp()

import { NextRequest } from "next/server"
import * as authClient from "../lib/auth/client"
import { isPublicPath } from "../lib/auth/config"

mock.module("../lib/graphql/endpoint", () => ({
  getGraphqlEndpoint: () => "https://graphql.example.com/graphql",
}))

const sessionAdmission = await import("../lib/auth/ssr-session")
const { proxy } = await import("../proxy")

const issuer = "https://issuer.example.com"
const { privateKey, publicKey } = generateKeyPairSync("ec", {
  namedCurve: "P-256",
})
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "signing-key" }

function accessJwt(expiresIn = 60, signingKey = privateKey, kid = jwk.kid) {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url")
  const header = encode({ alg: "ES256", kid })
  const payload = encode({
    iss: issuer,
    aud: "proxy-test",
    exp: Math.floor(Date.now() / 1000) + expiresIn,
    mode: "access",
    type: "providerUser",
    properties: {
      userId: "user-123",
      email: "user@example.com",
      orgUnitId: "org",
      orgUnitPath: "/",
      roles: [],
    },
  })
  const input = `${header}.${payload}`
  const signature = sign("sha256", Buffer.from(input), {
    key: signingKey,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url")
  return `${input}.${signature}`
}

function createRequest(
  path: string,
  cookies: Record<string, string> = {},
): Request {
  const url = new URL(`https://example.com${path}`)
  const headers = new Headers({ host: "example.com" })

  return {
    url: url.toString(),
    headers,
    nextUrl: {
      pathname: url.pathname,
      search: url.search,
      searchParams: url.searchParams,
    },
    cookies: {
      get(name: string) {
        const value = cookies[name]
        return value === undefined ? undefined : { value }
      },
    },
  } as unknown as Request
}

describe("proxy", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  test("uses the warm hosted JWKS while checking live role authority", async () => {
    const jwksUri = "https://same-colour.example.test/.well-known/jwks.json"
    const environment = process.env
    process.env = {
      ...environment,
      JWKS_URI: jwksUri,
      FRONTEND_JWT_TOKEN: `header.${Buffer.from(
        JSON.stringify({
          iss: issuer,
          aud: "proxy-test",
          properties: { clientId: "proxy-test" },
        }),
      ).toString("base64url")}.signature`,
    }
    let revoked = false
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        if (input === jwksUri) return Response.json({ keys: [jwk] })
        expect(input).toBe("https://graphql.example.com/graphql")
        expect(init?.method).toBe("POST")
        return revoked
          ? Response.json({ errors: [{ message: "Selected role revoked" }] })
          : Response.json({ data: { __typename: "Query" } })
      })
    try {
      const token = accessJwt()
      const request = () =>
        new NextRequest("https://example.com/to-dos", {
          headers: { cookie: `access_token=${token}` },
        })
      expect((await proxy(request())).status).toBe(200)
      revoked = true
      expect((await proxy(request())).status).toBe(307)
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        jwksUri,
        "https://graphql.example.com/graphql",
        "https://graphql.example.com/graphql",
      ])
    } finally {
      process.env = environment
    }
  })

  test("consent diagnostics use the verified identity instead of a supplied header", async () => {
    vi.spyOn(authClient, "getAuthClient").mockReturnValue(
      createClient({
        clientID: "proxy-test",
        issuer,
        jwksUri: "https://issuer.example.com/jwks",
        fetch: async () => Response.json({ keys: [jwk] }),
      }),
    )
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ data: { __typename: "Query" } }),
    )
    const response = await proxy(
      new NextRequest("https://example.com/act-on-behalf/connect", {
        headers: {
          cookie: `access_token=${accessJwt()}`,
          "x-mcp-consent-user-id": "spoofed",
        },
      }),
    )
    expect(
      response.headers.get("x-middleware-request-x-mcp-consent-user-id"),
    ).toBe("user-123")
  })

  test("preserves the session when a newly rotated key cannot be fetched until the cooldown ends", async () => {
    const jwksUri = "https://same-colour.example.test/.well-known/jwks.json"
    const keys = [jwk]
    const getKeys = vi.fn(async () => Response.json({ keys }))
    const client = createClient({
      clientID: "proxy-test",
      issuer,
      jwksUri,
      fetch: getKeys,
    })
    vi.spyOn(authClient, "getAuthClient").mockReturnValue(client)
    const authority = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ data: { __typename: "Query" } }),
      )
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const request = (token: string) =>
      new NextRequest("https://example.com/to-dos", {
        headers: { cookie: `access_token=${token}; refresh_token=still-valid` },
      })

    expect((await proxy(request(accessJwt()))).status).toBe(200)
    expect(
      (await proxy(request(accessJwt(60, privateKey, "unpublished")))).status,
    ).toBe(307)
    expect(getKeys).toHaveBeenCalledTimes(2)

    const rotated = generateKeyPairSync("ec", { namedCurve: "P-256" })
    keys.push({
      ...rotated.publicKey.export({ format: "jwk" }),
      kid: "rotated",
    })
    const token = accessJwt(60, rotated.privateKey, "rotated")
    const delayed = await proxy(request(token))
    expect(delayed.status).toBe(503)
    expect(delayed.headers.get("retry-after")).toBe("30")
    expect(delayed.headers.get("set-cookie")).toBeNull()
    expect(getKeys).toHaveBeenCalledTimes(2)
    expect(authority).toHaveBeenCalledTimes(1)

    clock.mockReturnValue(now + 30_000)
    expect((await proxy(request(token))).status).toBe(200)
    expect(getKeys).toHaveBeenCalledTimes(3)
    expect(authority).toHaveBeenCalledTimes(2)
  })

  test.each([
    { upstream: [429, 200], status: 200, retryAfter: "0" },
    { upstream: [429, 200], status: 200, retryAfter: "1", minDelayMs: 950 },
    { upstream: [429, 429, 429], status: 429, retryAfter: null },
    {
      upstream: [429, 429, 429],
      status: 429,
      retryAfter: "invalid",
      minDelayMs: 100,
    },
    { upstream: [429], status: 429, retryAfter: "120" },
    {
      upstream: [429],
      status: 429,
      retryAfter: new Date(Date.now() + 120_000).toUTCString(),
    },
    {
      upstream: [429],
      status: 429,
      retryAfter: "Tuesday, 09-Dec-70 00:00:00 GMT",
      now: Date.UTC(2026, 11, 9),
    },
    { upstream: [429, 403], status: 307, retryAfter: "0" },
    { upstream: [401], status: 307, retryAfter: null },
  ])(
    "responds $status to GraphQL authority responses $upstream with Retry-After $retryAfter",
    async ({ upstream, status, retryAfter, minDelayMs, now }) => {
      if (now !== undefined) vi.spyOn(Date, "now").mockReturnValue(now)
      const client = createClient({
        clientID: "proxy-test",
        issuer: "https://issuer.example.com",
      })
      vi.spyOn(authClient, "getAuthClient").mockReturnValue(client)
      const verify = vi.spyOn(client, "verify").mockResolvedValue({
        aud: "proxy-test",
        subject: {
          type: "providerUser",
          properties: {
            userId: "user",
            email: "user@example.com",
            orgUnitId: "org",
            orgUnitPath: "/",
            roles: [],
          },
        },
      })
      const refresh = vi.spyOn(client, "refresh")
      const authority = vi.spyOn(globalThis, "fetch")
      let firstReadAt = 0
      let lastReadAt = 0
      for (const code of upstream) {
        authority.mockImplementationOnce(async () => {
          lastReadAt = performance.now()
          if (firstReadAt === 0) firstReadAt = lastReadAt
          return code === 200
            ? Response.json({ data: { __typename: "Query" } })
            : new Response(null, {
                status: code,
                headers:
                  retryAfter === null ? {} : { "Retry-After": retryAfter },
              })
        })
      }
      authority.mockImplementation(async () => {
        throw new Error("Unexpected request")
      })

      const response = await proxy(
        new NextRequest("https://example.com/to-dos", {
          headers: { cookie: "access_token=access; refresh_token=refresh" },
        }),
      )

      expect(response.status).toBe(status)
      expect(authority).toHaveBeenCalledTimes(upstream.length)
      if (minDelayMs !== undefined)
        expect(lastReadAt - firstReadAt).toBeGreaterThanOrEqual(minDelayMs)
      expect(verify).toHaveBeenCalledTimes(1)
      expect(refresh).not.toHaveBeenCalled()
      if (status === 307) {
        expect(response.headers.get("location")).toBe(
          "https://example.com/login?redirect=%2Fto-dos",
        )
        expect(response.cookies.getAll().map(({ name }) => name)).toEqual([
          "access_token",
          "refresh_token",
        ])
      } else {
        expect(response.headers.get("location")).toBeNull()
        expect(response.headers.get("set-cookie")).toBeNull()
      }
      if (status === 429) {
        expect(response.headers.get("retry-after")).toBe(
          retryAfter === null || retryAfter === "invalid" ? "1" : retryAfter,
        )
        expect(response.headers.get("cache-control")).toBe("no-store")
      }
    },
  )

  test.each([
    {
      path: "/to-dos",
      stage: "metadata",
      failure: 429,
      recovers: true,
      status: 200,
      attempts: 2,
      access: "valid",
      retryAfter: "1",
    },
    {
      path: "/to-dos",
      stage: "metadata",
      failure: 429,
      status: 429,
      attempts: 3,
      access: "valid",
      category: "http",
    },
    {
      path: "/to-dos",
      stage: "metadata",
      failure: 429,
      status: 429,
      attempts: 1,
      access: "valid",
      category: "http",
      retryAfter: "120",
    },
    {
      path: "/to-dos",
      stage: "keys",
      failure: 503,
      status: 503,
      attempts: 3,
      access: "valid",
      category: "http",
    },
    {
      path: "/login",
      stage: "keys",
      failure: 503,
      status: 503,
      attempts: 3,
      category: "http",
    },
    {
      path: "/login",
      stage: "keys",
      failure: "timeout",
      status: 503,
      attempts: 3,
      access: "valid",
      category: "timeout",
    },
    {
      path: "/to-dos",
      stage: "refresh",
      failure: 429,
      status: 429,
      attempts: 1,
      access: "expired",
      category: "http",
    },
    {
      path: "/to-dos",
      stage: "refresh",
      failure: 503,
      status: 503,
      attempts: 1,
      category: "http",
    },
    {
      path: "/login",
      stage: "refresh",
      failure: 429,
      status: 429,
      attempts: 1,
      category: "http",
    },
    {
      path: "/to-dos",
      stage: "refresh",
      failure: 400,
      oauthError: "invalid_grant",
      status: 307,
      attempts: 1,
      access: "expired",
    },
    {
      path: "/to-dos",
      stage: "refresh",
      failure: 403,
      oauthError: "unauthorized_client",
      status: 307,
      attempts: 1,
      access: "expired",
    },
    {
      path: "/to-dos",
      stage: "refresh",
      failure: 401,
      oauthError: "invalid_client",
      status: 503,
      attempts: 1,
      access: "expired",
      category: "http",
    },
    {
      path: "/to-dos",
      stage: "refresh",
      failure: 200,
      status: 307,
      attempts: 0,
      access: "bad signature",
    },
  ] satisfies {
    path: string
    stage: "metadata" | "keys" | "refresh"
    failure: number | "timeout"
    oauthError?: string
    recovers?: boolean
    status: number
    attempts: number
    access?: string
    category?: string
    retryAfter?: string
  }[])(
    "$path returns $status when $stage responds with $failure (access: $access)",
    async ({
      path,
      stage,
      failure,
      oauthError,
      recovers,
      status,
      attempts,
      access,
      category,
      retryAfter = "0",
    }) => {
      const jwt =
        access &&
        accessJwt(
          access === "expired" ? -60 : 60,
          access === "bad signature"
            ? generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey
            : privateKey,
        )
      const attemptsAt: number[] = []
      let rotatedAccess: string | undefined
      const endpoints = {
        metadata: `${issuer}/.well-known/oauth-authorization-server`,
        keys: `${issuer}/.well-known/jwks.json`,
        refresh: `${issuer}/oauth/token`,
      }
      const client = createClient({
        clientID: "proxy-test",
        issuer,
        fetch: async (input) => {
          const url = String(input)
          if (url === endpoints[stage]) {
            attemptsAt.push(performance.now())
            if (!recovers || attemptsAt.length === 1) {
              if (failure === "timeout")
                throw new DOMException("timeout", "TimeoutError")
              if (oauthError)
                return Response.json(
                  { error: oauthError },
                  { status: failure, headers: { "Retry-After": retryAfter } },
                )
              return new Response(null, {
                status: failure,
                headers: { "Retry-After": retryAfter },
              })
            }
          }
          if (url === endpoints.metadata)
            return Response.json({ jwks_uri: endpoints.keys })
          if (url === endpoints.keys) return Response.json({ keys: [jwk] })
          if (url === endpoints.refresh) {
            expect(rotatedAccess).toBeUndefined()
            rotatedAccess = accessJwt()
            return Response.json({
              access_token: rotatedAccess,
              refresh_token: "rotated-refresh",
              expires_in: 60,
            })
          }
          throw new Error(`Unexpected issuer request: ${url}`)
        },
      })
      vi.spyOn(authClient, "getAuthClient").mockReturnValue(client)
      const authority = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          Response.json({ data: { __typename: "Query" } }),
        )
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
      const response = await proxy(
        new NextRequest(`https://example.com${path}`, {
          headers: {
            cookie: `${jwt ? `access_token=${jwt}; ` : ""}refresh_token=refresh-secret`,
            "x-request-id": "request-123",
          },
        }),
      )

      expect(response.status).toBe(status)
      expect(attemptsAt).toHaveLength(attempts)
      const [firstAttempt, secondAttempt] = attemptsAt
      if (recovers && firstAttempt !== undefined && secondAttempt !== undefined)
        expect(secondAttempt - firstAttempt).toBeGreaterThanOrEqual(950)
      if (status === 307) {
        expect(response.headers.get("location")).toBe(
          "https://example.com/login?redirect=%2Fto-dos",
        )
        expect(
          response.cookies.getAll().map(({ name, value }) => [name, value]),
        ).toEqual([
          ["access_token", ""],
          ["refresh_token", ""],
        ])
      } else {
        expect(response.headers.get("location")).toBeNull()
        if (rotatedAccess) {
          expect(response.cookies.get("access_token")?.value).toBe(
            rotatedAccess,
          )
          expect(response.cookies.get("refresh_token")?.value).toBe(
            "rotated-refresh",
          )
        } else {
          expect(response.headers.get("set-cookie")).toBeNull()
        }
      }
      if (category) {
        expect(response.headers.get("cache-control")).toBe("no-store")
        expect(response.headers.get("retry-after")).toBe(
          failure === "timeout" ? "1" : retryAfter,
        )
        expect(response.headers.has("x-middleware-next")).toBe(false)
        expect(log).toHaveBeenCalledTimes(1)
        expect(log).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            category,
            requestId: "request-123",
            ...(jwt || rotatedAccess ? { unverifiedUserId: "user-123" } : {}),
          }),
        )
        const logged = JSON.stringify(log.mock.calls)
        expect(logged).not.toContain("refresh-secret")
        expect(logged).not.toContain("user@example.com")
        if (jwt) expect(logged).not.toContain(jwt)
      } else {
        expect(log).not.toHaveBeenCalled()
      }
      expect(authority).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    },
  )

  test.each([
    { label: "invalid subject", err: new InvalidSubjectError() },
    { label: "session admission rejection", err: undefined },
  ])("clears cookies without an ERROR log for $label", async ({ err }) => {
    const client = createClient({
      clientID: "proxy-test",
      issuer: "https://issuer.example.com",
    })
    vi.spyOn(authClient, "getAuthClient").mockReturnValue(client)
    vi.spyOn(client, "verify").mockResolvedValue(
      err
        ? { err }
        : {
            aud: "proxy-test",
            subject: {
              type: "providerUser",
              properties: {
                userId: "user",
                email: "user@example.com",
                orgUnitId: "org",
                orgUnitPath: "/",
                roles: [],
              },
            },
          },
    )
    vi.spyOn(sessionAdmission, "acceptVerifiedSession").mockResolvedValue(null)
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined)

    const response = await proxy(
      new NextRequest("https://example.com/to-dos?filter=urgent", {
        headers: {
          host: "example.com",
          cookie: "access_token=access; refresh_token=refresh",
        },
      }),
    )

    expect(response.status).toBe(307)
    expect(response.headers.get("location")).toBe(
      "https://example.com/login?redirect=%2Fto-dos%3Ffilter%3Durgent",
    )
    expect(await response.text()).toBe("")
    expect(response.cookies.getAll()).toEqual([
      { name: "access_token", value: "", path: "/", expires: new Date(0) },
      { name: "refresh_token", value: "", path: "/", expires: new Date(0) },
    ])
    expect(consoleError).not.toHaveBeenCalled()
  })

  test.each(["GET", "POST"])(
    "lets protected cli-auth own stale-session handling on %s",
    async (method) => {
      const getAuthClientSpy = vi
        .spyOn(authClient, "getAuthClient")
        .mockImplementation(() => {
          throw new Error("proxy must not verify or rotate CLI sessions")
        })
      const request = new NextRequest(
        "https://example.com/cli-auth?port=3210&state=nonce",
        {
          method,
          headers: {
            host: "example.com",
            cookie: "access_token=revoked; refresh_token=replaced",
          },
        },
      )
      expect(isPublicPath("/cli-auth")).toBe(false)
      const response = await proxy(request)
      expect(response.status).toBe(200)
      expect(response.headers.get("location")).toBeNull()
      expect(response.headers.get("set-cookie")).toBeNull()
      expect(getAuthClientSpy).not.toHaveBeenCalled()
    },
  )

  test("passes fresh unauthenticated CLI login to the protected handler", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/cli-auth?port=3210&state=nonce"),
    )
    expect(response.headers.get("location")).toBeNull()
    expect(response.status).toBe(200)
  })

  test("does not exempt neighboring protected paths", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/cli-auth/other"),
    )
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe(
      "/login",
    )
  })

  test("redirects denied Server Actions through the action protocol, not fetch", async () => {
    const response = await proxy(
      new NextRequest("https://example.com/act-on-behalf?ownerUserId=other", {
        method: "POST",
        headers: { "next-action": "list-delegations" },
      }),
    )

    expect(response.status).toBe(303)
    expect(response.headers.get("location")).toBeNull()
    expect(response.headers.get("x-action-redirect")).toBe(
      "https://example.com/login?redirect=%2Fact-on-behalf%3FownerUserId%3Dother;replace",
    )
    expect(await response.text()).toBe("")
  })

  test.each(["GET", "POST"])(
    "keeps ordinary %s login redirects without an action header",
    async (method) => {
      const response = await proxy(
        new NextRequest("https://example.com/act-on-behalf", { method }),
      )
      expect(response.status).toBe(307)
      expect(response.headers.get("location")).toBe(
        "https://example.com/login?redirect=%2Fact-on-behalf",
      )
      expect(response.headers.get("x-action-redirect")).toBeNull()
    },
  )

  test("does not initialize the auth client for /login without cookies", async () => {
    const getAuthClientSpy = vi
      .spyOn(authClient, "getAuthClient")
      .mockImplementation(() => {
        throw new Error("should not be called")
      })

    const response = await proxy(createRequest("/login"))

    expect(getAuthClientSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
  })

  test("allows public todo pages without initializing the auth client", async () => {
    const getAuthClientSpy = vi
      .spyOn(authClient, "getAuthClient")
      .mockImplementation(() => {
        throw new Error("should not be called")
      })

    const response = await proxy(createRequest("/public/form/public-token"))

    expect(getAuthClientSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
  })

  test("allows invitation passkey registration without initializing the auth client", async () => {
    const getAuthClientSpy = vi
      .spyOn(authClient, "getAuthClient")
      .mockImplementation(() => {
        throw new Error("should not be called")
      })

    const response = await proxy(createRequest("/register/passkey"))

    expect(getAuthClientSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
  })

  test("allows public todo api routes without initializing the auth client", async () => {
    const getAuthClientSpy = vi
      .spyOn(authClient, "getAuthClient")
      .mockImplementation(() => {
        throw new Error("should not be called")
      })

    const response = await proxy(createRequest("/api/public/to-dos/complete"))

    expect(getAuthClientSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
  })

  test("allows public frontend manifest assets without initializing the auth client", async () => {
    const getAuthClientSpy = vi
      .spyOn(authClient, "getAuthClient")
      .mockImplementation(() => {
        throw new Error("should not be called")
      })

    const manifestResponse = await proxy(createRequest("/manifest.webmanifest"))
    const iconResponse = await proxy(
      createRequest("/_pf/app-icons/favicon-1234567890abcdef.ico"),
    )

    expect(getAuthClientSpy).not.toHaveBeenCalled()
    expect(manifestResponse.status).toBe(200)
    expect(manifestResponse.headers.get("location")).toBeNull()
    expect(iconResponse.status).toBe(200)
    expect(iconResponse.headers.get("location")).toBeNull()
  })

  test("allows the frontend boot health surface without a session", async () => {
    const getAuthClientSpy = vi
      .spyOn(authClient, "getAuthClient")
      .mockImplementation(() => {
        throw new Error("should not be called")
      })

    const response = await proxy(createRequest("/_pf/health"))

    expect(getAuthClientSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
  })

  test("allows /login to render when auth client initialization fails", async () => {
    const error = new Error("bad frontend jwt")
    const getAuthClientSpy = vi
      .spyOn(authClient, "getAuthClient")
      .mockImplementation(() => {
        throw error
      })
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined)

    const response = await proxy(
      createRequest("/login", { refresh_token: "refresh-token" }),
    )

    expect(getAuthClientSpy).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(200)
    expect(response.headers.get("location")).toBeNull()
    expect(consoleError).toHaveBeenCalledWith(
      "[proxy] Auth client initialization failed for /login; allowing public page render",
      { errorName: error.name },
    )
  })
})
