import { Effect } from "effect"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { SessionAuthorityThrottled } from "../lib/auth/session-authority-throttled"
import type { RuntimeConfig } from "../lib/runtime-config"
import { expect, mock, test } from "bun:test"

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
const getOrgIdentity = mock(async () => ({ id: "org" }))
const throttle = new SessionAuthorityThrottled({
  message: "Session verification is temporarily busy.",
  retryAfter: "120",
})
function Wrapper({ children }: { children: ReactNode }) {
  return children
}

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
mock.module("@/lib/org-identity", () => ({ getOrgIdentity }))
mock.module("@/lib/current-provider-user", () => ({
  getCurrentProviderUser: async () => null,
}))
mock.module("@/lib/effect/services", () => ({
  getFeaturePermissions: async () => ({}),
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
const { default: ProtectedLayout } = await import("../app/(protected)/layout")
const { StatsTimelineData } = await import(
  "../app/(protected)/stats/[...statsPath]/stats-data-fetcher"
)
const { BasePage } = await import("../lib/effect/runtime")

test("stale signed roles/name mount only reissuance; matching reissued JWT permits the dashboard", async () => {
  const stale = renderToStaticMarkup(
    await ProtectedLayout({ children: <div>authenticated form</div> }),
  )
  expect(stale).toContain("Renewing your session")
  expect(stale).not.toContain("authenticated form")
  expect(getOrgIdentity).not.toHaveBeenCalled()
  accessToken = tokenFor(current)
  const fresh = renderToStaticMarkup(
    await ProtectedLayout({ children: <div>authenticated form</div> }),
  )
  expect(fresh).toContain("authenticated form")
  expect(fresh).not.toContain("Renewing your session")
  expect(getOrgIdentity).toHaveBeenCalledTimes(1)
})

test("throttling during SSR offers retry without rendering protected content", async () => {
  throttled = true
  getOrgIdentity.mockClear()
  try {
    const page = renderToStaticMarkup(
      await ProtectedLayout({ children: <div>authenticated form</div> }),
    )
    expect(page).toContain("Refresh this page to try again.")
    expect(page).not.toContain("authenticated form")
    expect(getOrgIdentity).not.toHaveBeenCalled()
  } finally {
    throttled = false
  }
})

test("a throttled Stats render offers retry rather than signing out", async () => {
  throttled = true
  try {
    const page = renderToStaticMarkup(
      await StatsTimelineData({ queryName: "example", renderer: "timeline" }),
    )
    expect(page).toContain("Refresh this page to try again.")
    expect(page).not.toContain("Please sign in")
  } finally {
    throttled = false
  }
})

test("a throttled BasePage render offers retry before running the page effect", async () => {
  const renderPage = mock(() => <div>authenticated form</div>)
  const Page = BasePage.build(() => Effect.sync(renderPage))
  const page = renderToStaticMarkup(await Page())

  expect(page).toContain("Refresh this page to try again.")
  expect(page).not.toContain("authenticated form")
  expect(renderPage).not.toHaveBeenCalled()
})
