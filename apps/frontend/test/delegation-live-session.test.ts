import type { ProviderUserSession } from "@pf/auth-session"
import { mockBackendHttp } from "./support/mock-backend-http"
import { afterEach, expect, mock, test } from "bun:test"

mock.module("server-only", () => ({}))
mockBackendHttp()
mock.module("@/lib/graphql/endpoint", () => ({
  getGraphqlEndpoint: () => "https://graphql.example.test/graphql",
}))
mock.module("@/lib/auth/issuer", () => ({
  getFrontendAuthClientConfig: () => ({
    issuer: "https://auth.example.test",
    jwt: "confidential-client",
  }),
}))
const { acceptVerifiedSession } = await import("../lib/auth/ssr-session")
const originalFetch = globalThis.fetch
const originalWorkspace = process.env["GOOGLE_WORKSPACE_ENABLED"]
afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalWorkspace === undefined)
    delete process.env["GOOGLE_WORKSPACE_ENABLED"]
  else process.env["GOOGLE_WORKSPACE_ENABLED"] = originalWorkspace
})
const human: ProviderUserSession = {
  userId: "owner",
  email: "owner@example.test",
  orgUnitId: "org",
  orgUnitPath: "/",
  roles: ["/OldRole"],
}
const session: ProviderUserSession = {
  ...human,
  delegation: {
    id: "delegate",
    generationId: "generation",
    name: "old-name",
    expiresAt: 2_000_000_000_000,
  },
}
const tokenFor = (properties: unknown, exp = 2_000_000_000) =>
  `header.${Buffer.from(JSON.stringify({ properties, exp })).toString("base64url")}.signature`
const token = tokenFor(session)

test("protected GraphQL facts replace stale role/name/org facts without caching", async () => {
  const current = {
    ...session,
    roles: ["/CurrentRole"],
    orgUnitPath: "/current",
    delegation: { ...session.delegation, name: "renamed" },
  }
  const request = mock(async () =>
    Response.json({ data: { delegatedSession: current } }),
  )
  globalThis.fetch = request
  expect(await acceptVerifiedSession(session, token)).toEqual(current)
  expect(await acceptVerifiedSession(session, token)).toEqual(current)
  expect(request).toHaveBeenCalledTimes(2)
  expect(request).toHaveBeenCalledWith(
    "https://graphql.example.test/graphql",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({
        query: "query DelegatedSessionAuthority { delegatedSession }",
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      cache: "no-store",
      redirect: "error",
    }),
  )
})

test.each([403, 401, 500])(
  "unavailable or invalid protected GraphQL response %i fails closed",
  async (status) => {
    globalThis.fetch = mock(async () => new Response(null, { status }))
    expect(await acceptVerifiedSession(session, token)).toBeNull()
  },
)

test.each([
  {},
  { session: human },
  { session: { ...session, roles: "invalid" } },
  { session: { ...session, userId: "another-owner" } },
  { session: { ...session, email: "another@example.test" } },
  {
    session: {
      ...session,
      delegation: { ...session.delegation, id: "another" },
    },
  },
  {
    session: {
      ...session,
      delegation: { ...session.delegation, generationId: "another" },
    },
  },
  {
    session: {
      ...session,
      delegation: { ...session.delegation, expiresAt: 2_000_000_001_000 },
    },
  },
  {
    session: {
      ...session,
      humanAuthentication: {
        providerUserId: "owner",
        method: "passkey",
        authenticatedAt: 1,
      },
    },
  },
])("malformed, human or mismatched lineage facts fail closed", async (body) => {
  globalThis.fetch = mock(async () =>
    Response.json({
      data: { delegatedSession: "session" in body ? body.session : undefined },
    }),
  )
  expect(await acceptVerifiedSession(session, token)).toBeNull()
})

test("a frontend marker cannot launder a signed human token or strip a delegation", async () => {
  const request = mock(async () =>
    Response.json({ data: { delegatedSession: session } }),
  )
  globalThis.fetch = request
  expect(await acceptVerifiedSession(session, tokenFor(human))).toBeNull()
  expect(await acceptVerifiedSession(human, token)).toBeNull()
  expect(request).not.toHaveBeenCalled()
})

test("access expiry cannot exceed the generation deadline", async () => {
  globalThis.fetch = mock(async () =>
    Response.json({ data: { delegatedSession: session } }),
  )
  expect(
    await acceptVerifiedSession(session, tokenFor(session, 2_000_000_001)),
  ).toBeNull()
})

test("transport exceptions cannot leak tokens or become human sessions", async () => {
  globalThis.fetch = mock(async () => {
    throw new Error(token)
  })
  expect(await acceptVerifiedSession(session, token)).toBeNull()
  expect(await acceptVerifiedSession(human, tokenFor(human))).toBeNull()
})

test("delegated acceptance rejects HTTP-200 GraphQL errors even with session data", async () => {
  globalThis.fetch = mock(async () =>
    Response.json({
      data: { delegatedSession: session },
      errors: [{ message: "denied" }],
    }),
  )
  expect(await acceptVerifiedSession(session, token)).toBeNull()
})

test("human acceptance rechecks protected API authority without caching and rejects HTTP-200 GraphQL errors", async () => {
  let revoked = false
  const request = mock(async () =>
    Response.json(
      revoked
        ? { errors: [{ message: "Session authority revoked" }] }
        : { data: { __typename: "Query" } },
    ),
  )
  globalThis.fetch = request
  expect(await acceptVerifiedSession(human, tokenFor(human))).toEqual(human)
  revoked = true
  expect(await acceptVerifiedSession(human, tokenFor(human))).toBeNull()
  expect(request).toHaveBeenCalledTimes(2)
  expect(request).toHaveBeenCalledWith(
    "https://graphql.example.test/graphql",
    expect.objectContaining({ cache: "no-store", redirect: "error" }),
  )
})

test("Backend Dashboard requires Workspace evidence from an accepted human session", async () => {
  process.env["GOOGLE_WORKSPACE_ENABLED"] = "true"
  const now = Date.now()
  const workspace: ProviderUserSession = {
    ...human,
    humanSession: true,
    sso: {
      provider: "google",
      subject: "google-owner",
      googleConfiguration: "workspace",
      verifiedAt: now,
      expiresAt: now + 60_000,
    },
  }
  globalThis.fetch = mock(async () =>
    Response.json({ data: { __typename: "Query", delegatedSession: session } }),
  )
  for (const insufficient of [
    human,
    { ...human, humanSession: true, authenticationMethod: "passkey" },
    session,
    {
      ...workspace,
      sso: { ...workspace.sso!, googleConfiguration: undefined },
    },
  ] as const) {
    expect(
      await acceptVerifiedSession(insufficient, tokenFor(insufficient)),
    ).toBeNull()
  }
  expect(await acceptVerifiedSession(workspace, tokenFor(workspace))).toEqual(
    workspace,
  )
})
