import { generateKeyPairSync, sign } from "node:crypto"
import { afterEach, expect, test, vi } from "vitest"
import { subjects } from "@pf/auth-session"
import { mockBackendHttp } from "./support/mock-backend-http"

mockBackendHttp()
const { getAuthClient } = await import("../lib/auth/client")

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

const jwtFor = (clientId: string, issuer: string) =>
  `header.${encode({ iss: issuer, properties: { clientId }, aud: "dashboard" })}.signature`

const environment = process.env
afterEach(() => {
  process.env = environment
  vi.restoreAllMocks()
})

test("a runtime JWKS URI change reloads keys while the OAuth issuer stays canonical", async () => {
  const issuer = "https://public.example.test"
  const blue = "https://blue.example.test/.well-known/jwks.json"
  const green = "https://green.example.test/.well-known/jwks.json"
  process.env = {
    ...environment,
    FRONTEND_JWT_TOKEN: jwtFor("frontend", issuer),
    JWKS_URI: blue,
  }
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  })
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "current" }
  const payload = encode({
    iss: issuer,
    aud: "dashboard",
    exp: Math.floor(Date.now() / 1000) + 60,
    mode: "access",
    type: "user",
    properties: { clientId: "test-client", userId: "test-user" },
  })
  const signingInput = `${encode({ alg: "ES256", kid: jwk.kid })}.${payload}`
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  })
  const token = `${signingInput}.${signature.toString("base64url")}`
  const requests = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) =>
      String(input) === `${issuer}/.well-known/oauth-authorization-server`
        ? Response.json({ jwks_uri: blue })
        : Response.json({ keys: [jwk] }),
    )

  const verify = async () =>
    expect((await getAuthClient().verify(subjects, token)).err).toBeUndefined()
  await verify()
  await verify()
  expect(requests.mock.calls.map(([url]) => url)).toEqual([blue])

  process.env["JWKS_URI"] = green
  await verify()
  expect(requests.mock.calls.map(([url]) => url)).toEqual([blue, green])
  const authorize = async () =>
    new URL((await getAuthClient().authorize(`${issuer}/callback`)).url)
  expect((await authorize()).origin).toBe(issuer)
  process.env["FRONTEND_JWT_TOKEN"] = jwtFor("another-frontend", issuer)
  expect((await authorize()).searchParams.get("client_id")).toBe(
    "another-frontend",
  )

  delete process.env["JWKS_URI"]
  await verify()
  expect(requests.mock.calls.map(([url]) => url)).toEqual([
    blue,
    green,
    `${issuer}/.well-known/oauth-authorization-server`,
    blue,
  ])
})
