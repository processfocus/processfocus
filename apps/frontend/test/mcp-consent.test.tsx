import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"

const host = "v4471.example.test"
const origin = `https://${host}`
const clientId = "mcp-00000000-0000-4000-8000-000000000001"
const callback = "https://client.example.test/callback"
const challenge = "x".repeat(43)
const query = {
  client_id: clientId,
  redirect_uri: callback,
  code_challenge: challenge,
  code_challenge_method: "S256",
  response_type: "code",
  resource: `${origin}/mcp`,
  state: "private-state",
  scope: "work:read",
}
const registration = { client_name: "Test app", redirect_uris: [callback] }

let requestHost: string
let signedIn: boolean
const fetchIssuer = mock(async () => Response.json(registration))
const human = {
  userId: "owner",
  email: "owner@example.test",
  humanSession: true,
  accessToken: "private-session-token",
}
mock.module("server-only", () => ({}))
mock.module("next/headers", () => ({
  headers: async () =>
    new Headers({ host: requestHost, cookie: "private-cookie" }),
}))
mock.module("@/lib/auth/session", () => ({
  getSessionWithTokenAndExpiry: async () => (signedIn ? human : null),
}))
mock.module("@/lib/auth/issuer", () => ({
  getIssuerUrl: () => origin,
  getFrontendAuthClientConfig: () => ({
    issuer: origin,
    jwt: "private-frontend-token",
  }),
}))
mock.module("../app/(protected)/act-on-behalf/actions", () => ({
  createDelegation: mock(),
  getDelegationIssuanceEligibility: async () => ({ kind: "success" }),
  updateDelegation: mock(),
}))
const { default: Connect } = await import(
  "../app/(protected)/act-on-behalf/connect/page"
)

let warning: ReturnType<typeof spyOn<typeof console, "warn">>
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>
const environment = {
  PF_ENV: "v4471",
  PF_MCP_DOMAIN: host,
  PF_RUNTIME_MODE: "deployed",
}
const originalEnvironment = new Map(
  Object.keys(environment).map((key) => [key, process.env[key]]),
)

beforeEach(() => {
  Object.assign(process.env, environment)
  requestHost = host
  signedIn = true
  fetchIssuer.mockClear()
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(fetchIssuer, { preconnect: globalThis.fetch.preconnect }),
  )
  warning = spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  for (const [key, value] of originalEnvironment) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  fetchSpy.mockRestore()
  warning.mockRestore()
})

const render = async (overrides: Record<string, string | string[]> = {}) =>
  renderToStaticMarkup(
    await Connect({
      searchParams: Promise.resolve({ ...query, ...overrides }),
    }),
  )

function expectWarning(
  reason: string,
  expectedId: string | undefined = clientId,
) {
  expect(warning).toHaveBeenCalledTimes(1)
  expect(warning.mock.calls[0]).toHaveLength(1)
  const line = warning.mock.calls[0]?.[0]
  expect(typeof line).toBe("string")
  expect(JSON.parse(String(line))).toEqual({
    message: "MCP OAuth request rejected",
    action: "mcpConsent",
    environment: "v4471",
    reason,
    requestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    ...(expectedId === "invalid" ? {} : { clientId: expectedId }),
  })
}

test("consent rejects a different host before querying the issuer", async () => {
  requestHost = "alias.example.test"
  expect(await render()).toContain("must be opened on the organisation")
  expect(fetchIssuer).not.toHaveBeenCalled()
  expectWarning("host_mismatch")
})

test.each([
  ["client_id", "private-client-input"],
  ["code_challenge", "private-challenge"],
  ["code_challenge_method", "plain"],
  ["response_type", "token"],
  ["resource", "https://other.example.test/mcp"],
  ["state", "x".repeat(513)],
  ["scope", "private-scope"],
])(
  "consent explains an invalid %s without echoing the value",
  async (name, value) => {
    expect(await render({ [name]: value })).toContain(`an invalid ${name}.`)
    expect(fetchIssuer).not.toHaveBeenCalled()
    expectWarning(
      `invalid_param:${name}`,
      name === "client_id" ? "invalid" : clientId,
    )
  },
)

test.each([404, 204, 503, 200])(
  "consent distinguishes issuer lookup failure at HTTP %i",
  async (status) => {
    fetchIssuer.mockResolvedValueOnce(
      new Response(status === 204 ? null : "private-issuer-body", { status }),
    )
    const unknown = status === 404 || status === 204
    expect(await render()).toContain(
      unknown
        ? "registration has expired or is unknown"
        : "registration could not be checked",
    )
    expectWarning(unknown ? "client_unknown" : `client_lookup_${status}`)
  },
)

test("consent explains an unregistered redirect", async () => {
  expect(
    await render({ redirect_uri: "https://other.example.test" }),
  ).toContain("redirect address is not registered")
  expectWarning("redirect_uri_unregistered")
})

test("consent explains a failed connection to the issuer without logging the error", async () => {
  fetchIssuer.mockRejectedValueOnce(new TypeError("private-upstream-error"))
  expect(await render()).toContain("registration could not be checked")
  expectWarning("client_lookup_unavailable")
})

test("consent asks for sign-in when the session is missing", async () => {
  signedIn = false
  expect(await render()).toContain(
    "Sign in with your own account to connect this app.",
  )
  expectWarning("no_session")
})

test("consent keeps the existing response to duplicate parameters", async () => {
  expect(await render({ client_id: [clientId, clientId] })).toContain(
    "Invalid connection request.",
  )
  expect(warning).not.toHaveBeenCalled()
})

test("a signed-in user with a registered app reaches the Connect form", async () => {
  const html = await render()
  expect(html).toContain("Connect Test app?")
  expect(html).toContain("<form")
  expect(html).not.toContain(human.accessToken)
  expect(warning).not.toHaveBeenCalled()
})
