import { Effect } from "effect"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { DashboardSkeleton } from "../components/dashboard-skeleton"
import { PlatformLocaleProvider } from "../components/platform-locale-provider"
import { SessionAuthorityThrottled } from "../lib/auth/session-authority-throttled"
import type { RuntimeConfig } from "../lib/runtime-config"
import { expect, mock, spyOn, test } from "bun:test"

const signed = {
  userId: "owner",
  email: "owner@example.test",
  roles: ["/Old"],
  orgUnitId: "org",
  orgUnitPath: "/",
  delegation: {
    id: "agent",
    generationId: "one",
    name: "old-name",
    expiresAt: 2_000_000_000_000,
  },
}
const current = {
  ...signed,
  roles: ["/Current"],
  delegation: { ...signed.delegation, name: "new-name" },
}
const expiresAt = 2_000_000_000
const tokenFor = (properties: typeof signed) =>
  `header.${Buffer.from(JSON.stringify({ properties, exp: expiresAt })).toString("base64url")}.signature`
let accessToken = tokenFor(signed)
let throttled = false
const getOrgIdentity = mock(async () => ({ id: "org", locale: "en" }))
const throttle = new SessionAuthorityThrottled({
  message: "Session verification is temporarily busy.",
  retryAfter: "120",
})
function Wrapper({ children }: { children: ReactNode }) {
  return children
}

const headers = mock(
  async () =>
    new Headers({
      "accept-language": "en-US",
      "x-pathname": "/lists/projects",
    }),
)
mock.module("next/headers", () => ({ headers }))
mock.module("server-only", () => ({}))
const nextServer = await import("next/server")
mock.module("next/server", () => ({
  ...nextServer,
  connection: async () => undefined,
}))
mock.module("@/lib/auth/session", () => ({
  getSessionWithTokenAndExpiry: async () => {
    if (throttled) throw throttle
    return { ...current, accessToken, expiresAt }
  },
  getSessionWithToken: Effect.fail(throttle),
}))
const getRecoveryLocales = mock(async () => ({ organisationLocale: "nl-BE" }))
mock.module("@/lib/org-identity", () => ({
  getOrgIdentity,
  getRecoveryLocales,
}))
const getCurrentProviderUser = mock(
  async (): Promise<{ locale: string | null }> => ({ locale: "nl-NL" }),
)
mock.module("@/lib/current-provider-user", () => ({ getCurrentProviderUser }))
mock.module("next/cache", () => ({ cacheLife() {}, cacheTag() {} }))
const requestBackend = mock(
  async () => new Response("Rate Exceeded", { status: 429 }),
)
mock.module("@/lib/graphql/endpoint", () => ({
  getGraphqlEndpoint: () => "https://example.test/graphql",
}))
mock.module("@/lib/backend-http", () => ({ requestBackend }))
const getPermissions = mock(async (): Promise<unknown> => ({}))
mock.module("@/lib/effect/services", () => ({
  getFeaturePermissions: getPermissions,
  hasAnySettingsPermission: () => false,
}))
mock.module("@/lib/frontend-manifest-store", () => ({
  getFrontendManifest: () => ({}),
}))
const runtimeConfig: RuntimeConfig = {
  graphqlEndpoint: "https://example.test/graphql",
  wsEndpoint: "",
  appSyncEventsHttpEndpoint: "",
  orgId: "org",
  featureFlags: { newDashboard: false },
}
mock.module("@/lib/runtime-config", () => ({
  getRuntimeConfig: () => runtimeConfig,
}))
mock.module("@/components/auth-provider", () => ({ AuthProvider: Wrapper }))
mock.module("@/components/theme-provider", () => ({ ThemeProvider: Wrapper }))
mock.module("@/components/frontend-client-plugin-identify", () => ({
  FrontendClientPluginIdentify: () => null,
}))
mock.module("@/lib/graphql/file-upload-provider", () => ({
  FileUploadClientProvider: Wrapper,
}))
mock.module("@/lib/graphql/lookup-provider", () => ({
  LookupClientProvider: Wrapper,
}))
mock.module("@/lib/collections/rxdb-provider", () => ({
  RxDbProvider: Wrapper,
}))
mock.module("@/lib/plugins-client", () => ({ FrontendPlugins: Wrapper }))
mock.module("../app/app-shell", () => ({ AppShell: Wrapper }))
const environment = process.env
process.env = {
  ...environment,
  FRONTEND_JWT_TOKEN: "frontend",
}
const { getFeaturePermissions, ensureCedarPolicies } = await import(
  "../lib/effect/services/authorization"
)
process.env = environment
const { default: ProtectedLayout } = await import("../app/(protected)/layout")
const { StatsTimelineData } = await import(
  "../app/(protected)/stats/[...statsPath]/stats-data-fetcher"
)
const { BasePage } = await import("../lib/effect/runtime")

test("stale signed roles/name mount only reissuance; matching reissued JWT permits the dashboard", async () => {
  getRecoveryLocales.mockResolvedValueOnce({ organisationLocale: "en" })
  const stale = renderToStaticMarkup(
    await ProtectedLayout({ children: <div>authenticated form</div> }),
  )
  expect(stale).toContain("Je sessie wordt vernieuwd")
  expect(stale).not.toContain("authenticated form")
  expect(getOrgIdentity).not.toHaveBeenCalled()
  accessToken = tokenFor(current)
  const fresh = renderToStaticMarkup(
    await ProtectedLayout({ children: <DashboardSkeleton /> }),
  )
  expect(fresh).toContain('lang="nl"')
  expect(fresh).toContain("Dashboard laden...")
  expect(fresh).not.toContain("Je sessie wordt vernieuwd")
  expect(getOrgIdentity).toHaveBeenCalledTimes(1)
})

test("after local policy invalidation, exhausted throttling shows retry instead of stale permissions", async () => {
  const previous = accessToken
  const env = process.env
  process.env = { ...env }
  delete process.env["AWS_LAMBDA_FUNCTION_NAME"]
  accessToken = tokenFor(current)
  const error = spyOn(console, "error").mockImplementation(() => {})
  getPermissions.mockImplementationOnce(() => getFeaturePermissions(current))
  try {
    // With the Next cache bypassed, the second read models a tag invalidation.
    requestBackend.mockResolvedValueOnce(
      Response.json({ data: { cedarPolicies: { schema: "", policies: [] } } }),
    )
    await ensureCedarPolicies()
    requestBackend.mockClear()
    const page = renderToStaticMarkup(
      await ProtectedLayout({ children: <div>authenticated form</div> }),
    )
    expect(requestBackend.mock.calls.length).toBeGreaterThan(2)
    expect(page).toContain("Vernieuw deze pagina om het opnieuw te proberen.")
    expect(page).not.toContain("authenticated form")
    expect(error).toHaveBeenCalledTimes(1)
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 429,
        userId: "owner",
        orgUnitId: "org",
        route: "/lists/projects",
        project: expect.any(String),
      }),
    )
  } finally {
    accessToken = previous
    process.env = env
    error.mockRestore()
  }
})

test.each([
  ["de, en;q=0.5, nl-BE;q=0.9", "nl", "Dashboard laden..."],
  ["nl-NL, en", "nl", "Dashboard laden..."],
  ["en-GB, nl", "en", "Loading dashboard..."],
  ["nl;q=0, *", "en", "Loading dashboard..."],
  ["", "en", "Loading dashboard..."],
])(
  "without a saved locale SSR uses the request preferences %s",
  async (header, language, message) => {
    const previous = accessToken
    accessToken = tokenFor(current)
    headers.mockResolvedValueOnce(
      new Headers(header ? { "accept-language": header } : {}),
    )
    getCurrentProviderUser.mockResolvedValueOnce({ locale: null })
    try {
      const page = renderToStaticMarkup(
        await ProtectedLayout({ children: <DashboardSkeleton /> }),
      )
      expect(page).toContain(`lang="${language}"`)
      expect(page).toContain(message)
    } finally {
      accessToken = previous
    }
  },
)

test("throttling during SSR offers retry without rendering protected content", async () => {
  throttled = true
  getOrgIdentity.mockClear()
  try {
    const page = renderToStaticMarkup(
      await ProtectedLayout({ children: <div>authenticated form</div> }),
    )
    expect(page).toContain("Vernieuw deze pagina om het opnieuw te proberen.")
    expect(page).not.toContain("authenticated form")
    expect(getOrgIdentity).not.toHaveBeenCalled()
  } finally {
    throttled = false
  }
})

test("a throttled Stats render uses the surrounding reader locale rather than signing out", async () => {
  getRecoveryLocales.mockResolvedValueOnce({ organisationLocale: "en" })
  throttled = true
  try {
    const page = renderToStaticMarkup(
      <PlatformLocaleProvider
        locales={{ readerLocale: "nl-BE", organisationLocale: "en" }}
      >
        {
          await StatsTimelineData({
            queryName: "example",
            renderer: "timeline",
          })
        }
      </PlatformLocaleProvider>,
    )
    expect(page).toContain("Vernieuw deze pagina om het opnieuw te proberen.")
    expect(page).not.toContain('lang="en"')
    expect(page).not.toContain("Please sign in")
  } finally {
    throttled = false
  }
})

test("a throttled BasePage render offers retry before running the page effect", async () => {
  const renderPage = mock(() => <div>authenticated form</div>)
  const Page = BasePage.build(() => Effect.sync(renderPage))
  const page = renderToStaticMarkup(await Page())

  expect(page).toContain("Vernieuw deze pagina om het opnieuw te proberen.")
  expect(page).not.toContain("authenticated form")
  expect(renderPage).not.toHaveBeenCalled()
})
