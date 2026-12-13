import { SignJWT, exportJWK, generateKeyPair } from "jose"
import { object, string } from "valibot"
import { createClient } from "../src/client.js"
import {
  InvalidAccessTokenError,
  InvalidRefreshTokenError,
  InvalidSubjectError,
  OAuthMetadataFetchError,
} from "../src/error.js"
import { DummyProvider } from "../src/provider/dummy.js"
import { createSubjects } from "../src/subject.js"
import {
  type TestApp,
  createIssuer,
  createTestAppFromIssuer,
} from "./test-utils.js"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  spyOn,
  test,
} from "bun:test"

const subjects = createSubjects({
  user: object({
    userID: string(),
  }),
})

let auth: TestApp

beforeAll(async () => {
  auth = await createTestAppFromIssuer(
    createIssuer({
      subjects,
      clients: [
        {
          id: "123",
          redirectUris: ["https://client.example.com/callback"],
        },
      ],
      success: (ctx, _value, _req) =>
        ctx.subject("user", {
          userID: "123",
        }),
      ttl: {
        access: 60,
      },
      providers: {
        dummy: DummyProvider({ email: "foo@bar.com" }),
      },
    }),
  )
})

const expectNonEmptyString = expect.stringMatching(/.+/)

beforeEach(async () => {
  setSystemTime(new Date("1/1/2024"))
})

afterEach(() => {
  setSystemTime()
})

const consoleSpy = spyOn(console, "error").mockImplementation(mock())
afterAll(() => {
  consoleSpy.mockRestore()
})

describe("verify", () => {
  let tokens: { access: string; refresh: string }
  let client: ReturnType<typeof createClient>

  beforeEach(async () => {
    client = createClient({
      // use different issuer per test file to avoid JWKS cache issues
      issuer: "https://auth1.example.com",
      clientID: "123",
      fetch: (a, b) => Promise.resolve(auth.request(a, b)),
    })
    const [verifier, authorization] = await client.pkce(
      "https://client.example.com/callback",
    )
    let response = await auth.request(authorization!)
    response = await auth.request(response.headers.get("location")!, {
      headers: {
        cookie: response.headers.get("set-cookie")!,
      },
    })
    const location = new URL(response.headers.get("location")!)
    const code = location.searchParams.get("code")
    const exchanged = await client.exchange(
      code!,
      "https://client.example.com/callback",
      verifier,
    )
    if (exchanged.err) throw exchanged.err
    tokens = exchanged.tokens
  })

  test("success", async () => {
    const refreshSpy = spyOn(client, "refresh")
    const verified = await client.verify(subjects, tokens.access)
    expect(verified).toStrictEqual({
      aud: "123",
      subject: {
        type: "user",
        properties: {
          userID: "123",
        },
      },
    })
    expect(refreshSpy).not.toBeCalled()
  })

  test("success after refresh", async () => {
    const refreshSpy = spyOn(client, "refresh")
    setSystemTime(Date.now() + 1000 * 6000 + 1000)
    const verified = await client.verify(subjects, tokens.access, {
      refresh: tokens.refresh,
    })
    expect(verified).toStrictEqual({
      aud: "123",
      tokens: {
        expiresIn: 60,
        refreshExpiresIn: expect.any(Number),
        access: expectNonEmptyString,
        refresh: expectNonEmptyString,
      },
      subject: {
        type: "user",
        properties: {
          userID: "123",
        },
      },
    })
    expect(refreshSpy).toBeCalled()
  })

  test("failure with expired access token", async () => {
    setSystemTime(Date.now() + 1000 * 6000 + 1000)
    const verified = await client.verify(subjects, tokens.access)
    expect(verified).toStrictEqual({
      err: expect.any(InvalidAccessTokenError),
    })
  })

  test("failure with invalid refresh token", async () => {
    setSystemTime(Date.now() + 1000 * 6000 + 1000)
    const verified = await client.verify(subjects, tokens.access, {
      refresh: "foo",
    })
    expect(verified).toStrictEqual({
      err: expect.any(InvalidRefreshTokenError),
    })
  })

  test("failure with wrong audience", async () => {
    // Create a client with a different clientID
    const wrongClient = createClient({
      issuer: "https://auth1.example.com",
      clientID: "wrong-client-id",
      fetch: (a, b) => Promise.resolve(auth.request(a, b)),
    })
    // Try to verify a token issued for clientID "123" with a client expecting "wrong-client-id"
    const verified = await wrongClient.verify(subjects, tokens.access)
    expect(verified).toStrictEqual({
      err: expect.any(InvalidAccessTokenError),
    })
  })

  test("returns metadata fetch error when jwks fetch fails", async () => {
    const fetch = mock(
      (input: unknown) => {
        const url = input instanceof URL ? input.toString() : String(input)

        if (url.endsWith("/.well-known/oauth-authorization-server")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              authorization_endpoint: "https://auth1.example.com/oauth/authorize",
              jwks_uri: "https://auth1.example.com/.well-known/jwks.json",
              token_endpoint: "https://auth1.example.com/oauth/token",
            }),
          })
        }

        throw new Error("network timeout")
      },
    )

    const client = createClient({
      issuer: "https://auth1.example.com",
      clientID: "123",
      fetch,
    })

    const verified = await client.verify(subjects, tokens.access)

    expect(verified).toStrictEqual({
      err: expect.any(OAuthMetadataFetchError),
    })

    if (!(verified.err instanceof OAuthMetadataFetchError)) {
      throw new Error("Expected verify to fail")
    }

    expect(verified.err.url).toBe("https://auth1.example.com/.well-known/jwks.json")
    expect(verified.err.message).toContain(
      "Failed to fetch OAuth metadata from https://auth1.example.com/.well-known/jwks.json",
    )
  })

  test("reuses warm discovery and keys, including stale keys when renewal is throttled", async () => {
    const requests: string[] = []
    let issuerThrottled = false
    const client = createClient({
      issuer: "https://auth1.example.com",
      clientID: "123",
      verificationCacheMaxAgeMs: 1_000,
      fetch: async (url, init) => {
        requests.push(new URL(String(url)).pathname)
        if (issuerThrottled)
          return new Response(null, { status: 429, headers: { "Retry-After": "120" } })
        return auth.request(url, init)
      },
    })
    const verified = await Promise.all([
      client.verify(subjects, tokens.access),
      client.verify(subjects, tokens.access),
    ])
    expect(verified.every((result) => !result.err)).toBe(true)
    expect(requests).toEqual([
      "/.well-known/oauth-authorization-server",
      "/.well-known/jwks.json",
    ])

    issuerThrottled = true
    expect((await client.verify(subjects, tokens.access)).err).toBeUndefined()
    expect(requests).toHaveLength(2)
    setSystemTime(Date.now() + 2_000)
    expect((await client.verify(subjects, tokens.access)).err).toBeUndefined()
    expect(requests.at(-1)).toBe("/.well-known/oauth-authorization-server")
    expect(requests).toHaveLength(3)
  })

  test("success with explicit audience override", async () => {
    // Create a client with a different clientID
    const differentClient = createClient({
      issuer: "https://auth1.example.com",
      clientID: "different-client-id",
      fetch: (a, b) => Promise.resolve(auth.request(a, b)),
    })
    // Verify with explicit audience override to match the actual token audience
    const verified = await differentClient.verify(subjects, tokens.access, {
      audience: "123",
    })
    expect(verified).toStrictEqual({
      aud: "123",
      subject: {
        type: "user",
        properties: {
          userID: "123",
        },
      },
    })
  })
})

describe("configured JWKS endpoint", () => {
  const issuer = "https://public-issuer.example.test"
  const jwksUri = "https://same-colour.example.test/.well-known/jwks.json"

  async function signingKey(kid: string) {
    const { privateKey, publicKey } = await generateKeyPair("ES256")
    const jwk = { ...await exportJWK(publicKey), kid }
    const token = async (overrides: Record<string, unknown> = {}, keyId = kid) =>
      new SignJWT({
        iss: issuer,
        aud: "dashboard",
        exp: Math.floor(Date.now() / 1000) + 120,
        mode: "access",
        type: "user",
        properties: { userID: "123" },
        ...overrides,
      }).setProtectedHeader({ alg: "ES256", kid: keyId }).sign(privateKey)
    return { jwk, token }
  }

  test("shares concurrent cold requests and verifies every token against warm keys", async () => {
    const key = await signingKey("current")
    const fetch = mock(async (input: unknown) => {
      expect(input).toBe(jwksUri)
      return Response.json({ keys: [key.jwk] })
    })
    const client = createClient({
      issuer,
      clientID: "dashboard",
      jwksUri,
      fetch,
    })
    const valid = await key.token()
    const cold = await Promise.all([
      client.verify(subjects, valid),
      client.verify(subjects, valid),
    ])
    expect(cold.map((result) => result.err)).toEqual([undefined, undefined])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect((await client.verify(subjects, valid)).err).toBeUndefined()

    const other = await signingKey("other")
    for (const token of [
      await other.token({}, key.jwk.kid),
      await key.token({ iss: jwksUri }),
      await key.token({ aud: "different-client" }),
      await key.token({ exp: 1 }),
    ]) {
      expect((await client.verify(subjects, token)).err).toBeInstanceOf(InvalidAccessTokenError)
    }
    const invalidSubject = await key.token({ properties: { userID: 123 } })
    expect((await client.verify(subjects, invalidSubject)).err).toBeInstanceOf(InvalidSubjectError)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test("shares one refresh when a key rotates during the cold JWKS read", async () => {
    const current = await signingKey("current")
    const rotated = await signingKey("rotated")
    const originalToken = await current.token()
    const rotatedToken = await rotated.token()
    const missingKid = await current.token({}, "not-published")
    const initialRead = Promise.withResolvers<Response>()
    const fetch = mock(async () =>
      Response.json({ keys: [current.jwk, rotated.jwk] }),
    ).mockImplementationOnce(() => initialRead.promise)
    const client = createClient({ issuer, clientID: "dashboard", jwksUri, fetch })

    const original = client.verify(subjects, originalToken)
    const initialResponse = Response.json({ keys: [current.jwk] })
    const verifications = Promise.all([
      original,
      client.verify(subjects, rotatedToken),
      client.verify(subjects, rotatedToken),
      client.verify(subjects, missingKid),
    ])
    initialRead.resolve(initialResponse)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect((await verifications).map((result) => result.err)).toEqual([
      undefined,
      undefined,
      undefined,
      expect.any(InvalidAccessTokenError),
    ])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test("deduplicates rotation, bounds unknown-key refreshes, and retries after an outage", async () => {
    const current = await signingKey("current")
    const rotated = await signingKey("rotated")
    const later = await signingKey("later")
    let keys = [current.jwk]
    let unavailable = false
    const fetch = mock(async (input: unknown) => {
      expect(input).toBe(jwksUri)
      return unavailable
        ? new Response(null, { status: 503, headers: { "Retry-After": "120" } })
        : Response.json({ keys })
    })
    const client = createClient({ issuer, clientID: "dashboard", jwksUri, fetch })
    const originalToken = await current.token()
    expect((await client.verify(subjects, originalToken)).err).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1)

    keys = [current.jwk, rotated.jwk]
    const rotatedToken = await rotated.token()
    const results = await Promise.all([
      client.verify(subjects, rotatedToken),
      client.verify(subjects, rotatedToken),
    ])
    expect(results.map((result) => result.err)).toEqual([undefined, undefined])
    expect(fetch).toHaveBeenCalledTimes(2)

    const laterToken = await later.token()
    keys = [current.jwk, rotated.jwk, later.jwk]
    expect((await client.verify(subjects, laterToken)).err).toBeInstanceOf(OAuthMetadataFetchError)
    expect(fetch).toHaveBeenCalledTimes(2)

    setSystemTime(Date.now() + 31_000)
    unavailable = true
    const outage = await Promise.all([
      client.verify(subjects, laterToken),
      client.verify(subjects, laterToken),
    ])
    expect(outage.map((result) => result.err)).toEqual([
      expect.any(OAuthMetadataFetchError),
      expect.any(OAuthMetadataFetchError),
    ])
    expect((await client.verify(subjects, originalToken)).err).toBeUndefined()
    expect((await client.verify(subjects, laterToken)).err).toBeInstanceOf(OAuthMetadataFetchError)
    expect(fetch).toHaveBeenCalledTimes(3)

    setSystemTime(Date.now() + 31_000)
    unavailable = false
    keys = [later.jwk]
    expect((await client.verify(subjects, laterToken)).err).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  test("does not reuse keys removed by a scheduled reload during the refresh cooldown", async () => {
    const current = await signingKey("current")
    const rotated = await signingKey("rotated")
    let keys = [current.jwk]
    const client = createClient({
      issuer,
      clientID: "dashboard",
      jwksUri,
      verificationCacheMaxAgeMs: 1_000,
      fetch: async () => Response.json({ keys }),
    })
    const originalToken = await current.token()
    const rotatedToken = await rotated.token()
    expect((await client.verify(subjects, originalToken)).err).toBeUndefined()
    keys = [current.jwk, rotated.jwk]
    expect((await client.verify(subjects, rotatedToken)).err).toBeUndefined()

    setSystemTime(Date.now() + 2_000)
    keys = [rotated.jwk]
    expect((await client.verify(subjects, rotatedToken)).err).toBeUndefined()
    expect((await client.verify(subjects, originalToken)).err).toBeInstanceOf(OAuthMetadataFetchError)
    setSystemTime(Date.now() + 31_000)
    expect((await client.verify(subjects, originalToken)).err).toBeInstanceOf(InvalidAccessTokenError)
  })
})

describe("authorize with audience", () => {
  test("includes audience in authorization URL when set in ClientInput", async () => {
    const client = createClient({
      issuer: "https://auth.example.com",
      clientID: "my-client",
      audience: "graphql-api",
    })
    const result = await client.authorize(
      "https://client.example.com/callback",
      "code",
      { pkce: false },
    )
    const url = new URL(result.url)
    expect(url.searchParams.get("audience")).toBe("graphql-api")
    expect(url.searchParams.get("client_id")).toBe("my-client")
  })

  test("includes audience in authorization URL when set in AuthorizeOptions", async () => {
    const client = createClient({
      issuer: "https://auth.example.com",
      clientID: "my-client",
    })
    const result = await client.authorize(
      "https://client.example.com/callback",
      "code",
      { pkce: false, audience: "custom-api" },
    )
    const url = new URL(result.url)
    expect(url.searchParams.get("audience")).toBe("custom-api")
  })

  test("AuthorizeOptions audience overrides ClientInput audience", async () => {
    const client = createClient({
      issuer: "https://auth.example.com",
      clientID: "my-client",
      audience: "default-api",
    })
    const result = await client.authorize(
      "https://client.example.com/callback",
      "code",
      { pkce: false, audience: "override-api" },
    )
    const url = new URL(result.url)
    expect(url.searchParams.get("audience")).toBe("override-api")
  })

  test("no audience parameter when not set", async () => {
    const client = createClient({
      issuer: "https://auth.example.com",
      clientID: "my-client",
    })
    const result = await client.authorize(
      "https://client.example.com/callback",
      "code",
      { pkce: false },
    )
    const url = new URL(result.url)
    expect(url.searchParams.get("audience")).toBeNull()
  })
})
