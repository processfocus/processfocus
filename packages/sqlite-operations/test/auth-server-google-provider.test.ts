import { Clock, DateTime, Effect, Layer } from "effect"
import {
  type JWTPayload,
  SignJWT,
  decodeJwt,
  exportJWK,
  generateKeyPair,
} from "jose"
import {
  checkProviderUserAssignments,
  createAuthenticationServer,
  createClientJwt,
  prepareRoleSwitch,
  providerUserAuthorityVersion,
  readFrontendJwt,
  storeFrontendJwt,
} from "@pf/auth-api"
import { AuthenticationConfig } from "@pf/auth-config"
import { ActivePolicyRevision } from "@pf/auth-policy"
import {
  hasVerifiedGoogleWorkspace,
  isConsoleWorkspaceSession,
  subjects,
} from "@pf/auth-session"
import * as schema from "@pf/drizzle-sqlite"
import { SettingsQueries } from "@pf/graphql-db-operations"
import { Storage, createTestApp } from "@pf/openauth"
import { createClient } from "@pf/openauth/client"
import { storeOrganisation } from "@pf/org-to-db"
import { Organisation } from "@pf/process"
import { RequestTime } from "@pf/request-time"
import { TypedSqliteDrizzle } from "@pf/service-drizzle-sqlite"
import { SqliteDbOperationsLive } from "../src/lib/org-to-db.js"
import { TestLayer } from "./auth-server.fixture.js"
import { describe, expect, it } from "bun:test"

const GOOGLE_CLIENT_ID = "test-google-client-id"
const WORKSPACE_CLIENT_ID = "test-workspace-client-id"
const REDIRECT_URI = "https://test.example.com/callback"
const DASHBOARD_REDIRECT_URI = "https://dashboard.example.com/callback"
const external = {
  clientID: GOOGLE_CLIENT_ID,
  clientSecret: "test-google-secret",
  scopes: ["openid", "email", "profile"],
}
const workspace = {
  ...external,
  clientID: WORKSPACE_CLIENT_ID,
  clientSecret: "test-workspace-secret",
  allowedWorkspaceDomains: ["processfocus.com"],
}
const consoleClient = { id: "frontend", redirectUri: REDIRECT_URI }
const dashboardClient = { id: "dashboard", redirectUri: DASHBOARD_REDIRECT_URI }
const splitConsoleClient = { ...consoleClient, id: "console" }
const legacyConsoleWorkspace = {
  ...consoleClient,
  redirectUri: "https://test.example.com/api/auth/callback/workspace",
}
const splitConsoleWorkspace = { ...legacyConsoleWorkspace, id: "console" }
const sharedDashboardClient = { ...dashboardClient, id: consoleClient.id }
const issuer = "https://auth.example.com"

const cookieValue = (setCookie: string | null): string => {
  if (!setCookie) throw new Error("Expected Set-Cookie header")
  const [value] = setCookie.split(";")
  if (!value) throw new Error("Expected cookie value")
  return value
}

const runGoogleLogin = (
  claims: JWTPayload,
  options: {
    readonly existingUser?: boolean
    readonly invalidNonce?: boolean
    readonly invalidState?: boolean
    readonly allowedWorkspaceDomains?: string[]
    readonly named?: boolean
    readonly splitClients?: boolean
    readonly application?: typeof consoleClient
  } = {},
) =>
  Effect.gen(function* () {
    const splitClients = options.splitClients ?? options.named
    const db = yield* TypedSqliteDrizzle
    const org = new Organisation({ name: "Google Sign-In Test" })
    new AuthenticationConfig(org, "auth", {
      inviteOnly: false,
      identityProviders: {
        google: options.named
          ? {
              configurations: {
                external: {
                  ...external,
                  query: { prompt: "select_account" },
                  consoleWorkspaceDomains: workspace.allowedWorkspaceDomains,
                  clients: [
                    {
                      clientId: splitConsoleClient.id,
                      redirectUri: REDIRECT_URI,
                    },
                  ],
                },
                workspace: {
                  ...workspace,
                  clients: [dashboardClient, splitConsoleWorkspace].map(
                    ({ id, redirectUri }) => ({
                      clientId: id,
                      redirectUri,
                    }),
                  ),
                },
              },
            }
          : {
              ...external,
              ...(options.allowedWorkspaceDomains && {
                allowedWorkspaceDomains: options.allowedWorkspaceDomains,
              }),
            },
      },
    })
    yield* storeOrganisation(org).pipe(
      Effect.provide(SqliteDbOperationsLive),
      Effect.provideService(RequestTime, yield* DateTime.now),
    )

    if (options.existingUser) {
      const [root] = yield* db.select().from(schema.orgUnit)
      if (!root) throw new Error("Failed to create root org unit")
      const now = yield* DateTime.now
      const [user] = yield* db
        .insert(schema.user)
        .values({
          provider: "google",
          sub: String(claims.sub),
          createdAt: now,
        })
        .returning()
      if (!user) throw new Error("Failed to create existing user")
      yield* db.insert(schema.providerUser).values({
        userId: user.id,
        email: "existing@example.com",
        name: "Existing User",
        firstName: "Existing",
        lastName: "User",
        picture: "",
        locale: "en",
        orgUnitId: root.id,
      })
    }

    const { app: issuerApp, runtime } = yield* createAuthenticationServer({
      clients: splitClients
        ? [
            ...(!options.named
              ? [
                  {
                    id: consoleClient.id,
                    redirectUris: [
                      REDIRECT_URI,
                      DASHBOARD_REDIRECT_URI,
                      legacyConsoleWorkspace.redirectUri,
                    ],
                  },
                ]
              : []),
            { id: dashboardClient.id, redirectUris: [DASHBOARD_REDIRECT_URI] },
            {
              id: splitConsoleClient.id,
              redirectUris: [REDIRECT_URI, splitConsoleWorkspace.redirectUri],
            },
          ].map((client) => ({
            ...client,
            tokenEndpointAuthMethod: "client_jwt" as const,
            audience: "graphql-api",
          }))
        : [{ id: consoleClient.id, redirectUris: [REDIRECT_URI] }],
      ...(splitClients && {
        cloudAppClients: {
          dashboard: dashboardClient.id,
          console: splitConsoleClient.id,
        },
      }),
    })
    const auth = createTestApp(issuerApp, { runtime })
    if (splitClients) {
      for (const { id } of [
        ...(!options.named ? [consoleClient] : []),
        dashboardClient,
        splitConsoleClient,
      ]) {
        const token = yield* createClientJwt({
          clientId: id,
          issuerUrl: issuer,
          audience: "graphql-api",
        })
        yield* storeFrontendJwt(id, token)
      }
    }
    const clientFor = (id: string) =>
      Effect.gen(function* () {
        const jwt = splitClients ? yield* readFrontendJwt(id) : undefined
        return createClient({
          issuer,
          ...(jwt ? { jwt } : { clientID: id }),
          fetch: (input, init) => Promise.resolve(auth.request(input, init)),
        })
      })
    const startLogin = Effect.fnUntraced(function* ({
      application,
      provider = "google",
      googleRevalidationSubject,
      googleRevalidationConfiguration,
      redirectUri = application.redirectUri,
    }: {
      application: typeof consoleClient
      provider?: string
      googleRevalidationSubject?: string
      googleRevalidationConfiguration?: string
      redirectUri?: string
    }) {
      const client = yield* clientFor(application.id)
      const { challenge, url } = yield* Effect.promise(() =>
        client.authorize(redirectUri, "code", {
          pkce: true,
          provider,
          googleRevalidationSubject,
          googleRevalidationConfiguration,
        }),
      )
      const authorizationResponse = yield* Effect.promise(() =>
        auth.request(url),
      )
      return { authorizationResponse, challenge, client }
    })
    const login = Effect.fnUntraced(function* (
      googleRevalidationSubject?: string,
      {
        application = options.application ??
          (options.named ? splitConsoleClient : consoleClient),
        audience,
        callbackPath,
        reauthorizedFor,
      }: {
        application?: typeof consoleClient
        audience?: string
        callbackPath?: string
        reauthorizedFor?: typeof consoleClient
      } = {},
    ) {
      const isWorkspace =
        options.named && application.redirectUri !== REDIRECT_URI
      const google = isWorkspace ? workspace : external
      const configuration = isWorkspace ? "workspace" : "external"
      const { authorizationResponse, challenge, client } = yield* startLogin({
        application,
        ...(googleRevalidationSubject && {
          googleRevalidationSubject,
          googleRevalidationConfiguration: configuration,
        }),
      })

      const authorizationCookie = cookieValue(
        authorizationResponse.headers.get("set-cookie"),
      )
      const providerResponse = yield* Effect.promise(() =>
        auth.request(authorizationResponse.headers.get("location") ?? "", {
          headers: { cookie: authorizationCookie },
        }),
      )
      const providerCookie = cookieValue(
        providerResponse.headers.get("set-cookie"),
      )
      const googleUrl = new URL(providerResponse.headers.get("location") ?? "")
      const expectedCallback = isWorkspace
        ? "https://auth.example.com/oauth/google-workspace/callback"
        : "https://auth.example.com/oauth/google/callback"
      expect(googleUrl.searchParams.get("client_id")).toBe(google.clientID)
      expect(googleUrl.searchParams.get("redirect_uri")).toBe(expectedCallback)
      const interactivePrompt =
        options.named && !isWorkspace ? "select_account" : null
      expect(googleUrl.searchParams.get("prompt")).toBe(
        googleRevalidationSubject ? "none" : interactivePrompt,
      )
      expect(googleUrl.searchParams.get("login_hint")).toBe(
        googleRevalidationSubject ?? null,
      )
      const nonce = googleUrl.searchParams.get("nonce")
      expect(nonce).not.toBeNull()

      const { privateKey, publicKey } = yield* Effect.promise(() =>
        generateKeyPair("RS256"),
      )
      const publicJwk = yield* Effect.promise(() => exportJWK(publicKey))
      const idToken = yield* Effect.promise(() =>
        new SignJWT({
          ...claims,
          nonce: options.invalidNonce ? "invalid-nonce" : nonce,
        })
          .setProtectedHeader({ alg: "RS256", kid: "google-test-key" })
          .setIssuer("https://accounts.google.com")
          .setAudience(audience ?? google.clientID)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey),
      )

      const callbackAuthorization = reauthorizedFor
        ? cookieValue(
            (yield* startLogin({
              application: reauthorizedFor,
            })).authorizationResponse.headers.get("set-cookie"),
          )
        : authorizationCookie
      const originalFetch = globalThis.fetch
      const tokenRequests: URLSearchParams[] = []
      globalThis.fetch = Object.assign(
        (
          input: Parameters<typeof globalThis.fetch>[0],
          init?: Parameters<typeof globalThis.fetch>[1],
        ) => {
          const requestUrl =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url
          if (requestUrl === "https://oauth2.googleapis.com/token") {
            tokenRequests.push(new URLSearchParams(String(init?.body)))
            return Promise.resolve(
              Response.json({
                access_token: "google-access-token",
                refresh_token: "google-refresh-token",
                expires_in: 3600,
                id_token: idToken,
              }),
            )
          }
          if (requestUrl === "https://www.googleapis.com/oauth2/v3/certs") {
            return Promise.resolve(
              Response.json({
                keys: [
                  {
                    ...publicJwk,
                    alg: "RS256",
                    kid: "google-test-key",
                    use: "sig",
                  },
                ],
              }),
            )
          }
          return originalFetch(input, init)
        },
        { preconnect: originalFetch.preconnect },
      )

      const callbackUrl = new URL(
        googleUrl.searchParams.get("redirect_uri") ?? "",
      )
      if (callbackPath) callbackUrl.pathname = callbackPath
      callbackUrl.searchParams.set("code", "google-code")
      callbackUrl.searchParams.set(
        "state",
        options.invalidState
          ? "invalid-state"
          : (googleUrl.searchParams.get("state") ?? ""),
      )
      const callbackResponse = yield* Effect.promise(() =>
        auth.request(callbackUrl, {
          headers: {
            cookie: `${callbackAuthorization}; ${providerCookie}`,
          },
        }),
      ).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            globalThis.fetch = originalFetch
          }),
        ),
      )

      for (const request of tokenRequests) {
        expect(request.get("client_id")).toBe(google.clientID)
        expect(request.get("client_secret")).toBe(google.clientSecret)
        expect(request.get("redirect_uri")).toBe(expectedCallback)
      }
      return { callbackResponse, challenge, client, db, tokenRequests }
    })
    return { ...(yield* login()), auth, clientFor, login, startLogin }
  })

describe("auth-server Google verified human identity", () => {
  it("keeps the same Provider User and roles across both named Google configurations", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const claims: JWTPayload = {
          sub: "migrating-human",
          email: "existing@example.com",
          email_verified: true,
          hd: "processfocus.com",
        }
        const { clientFor, db, login } = yield* runGoogleLogin(claims, {
          named: true,
          existingUser: true,
        })
        const [original] = yield* db.select().from(schema.providerUser)
        const [role] = yield* db
          .insert(schema.role)
          .values({
            name: "Tester",
            path: "/Tester",
            orgUnitId: original!.orgUnitId,
          })
          .returning()
        yield* db.insert(schema.providerUserRole).values({
          providerUserId: original!.id,
          roleId: role!.id,
        })

        for (const [application, configuration, domain, consoleMember] of [
          [dashboardClient, "workspace", "processfocus.com", false],
          [splitConsoleWorkspace, "workspace", "processfocus.com", true],
          [splitConsoleClient, "external", "processfocus.com", true],
          [splitConsoleClient, "external", "other.example.com", false],
          [splitConsoleClient, "external", undefined, false],
        ] as const) {
          claims["hd"] = domain
          const { callbackResponse, challenge, client } = yield* login(
            undefined,
            {
              application,
            },
          )
          const target = new URL(callbackResponse.headers.get("location")!)
          const code = target.searchParams.get("code")
          target.searchParams.delete("code")
          target.searchParams.delete("state")
          expect(target.href).toBe(application.redirectUri)
          expect(code).not.toBeNull()
          const otherClient = yield* clientFor(
            application.id === dashboardClient.id
              ? splitConsoleClient.id
              : dashboardClient.id,
          )
          const wrongExchange = yield* Effect.promise(() =>
            otherClient.exchange(
              code!,
              application.redirectUri,
              challenge.verifier,
            ),
          )
          if (!wrongExchange.err)
            throw new Error("Wrong app redeemed the authorization code")
          expect(wrongExchange.err.message).toContain(
            "Client is not authorized",
          )
          const exchanged = yield* Effect.promise(() =>
            client.exchange(code!, application.redirectUri, challenge.verifier),
          )
          if (exchanged.err) throw exchanged.err
          expect(decodeJwt(exchanged.tokens.access).aud).toBe("graphql-api")
          const cli = yield* Effect.promise(() =>
            client.refresh(exchanged.tokens.refresh, { scope: "cli" }),
          )
          expect(cli.err).toBe(false)
          const verified = yield* Effect.promise(() =>
            client.verify(subjects, exchanged.tokens.access),
          )
          if (verified.err || verified.subject.type !== "providerUser")
            throw new Error("Expected human session")
          expect(verified.subject.properties).toMatchObject({
            userId: original!.userId,
            roles: ["/Tester"],
            sso: {
              provider: "google",
              subject: claims.sub,
              googleConfiguration: configuration,
            },
          })
          expect(isConsoleWorkspaceSession(verified.subject.properties)).toBe(
            consoleMember,
          )
          expect(
            hasVerifiedGoogleWorkspace(verified.subject.properties, Date.now()),
          ).toBe(configuration === "workspace" || consoleMember)
        }

        claims.sub = "different-google-subject"
        const denied = yield* login()
        const target = new URL(denied.callbackResponse.headers.get("location")!)
        expect(target.searchParams.get("error")).toBe("access_denied")
        expect(target.searchParams.has("code")).toBe(false)
        expect(yield* db.select().from(schema.user)).toHaveLength(1)
        const users = yield* db.select().from(schema.providerUser)
        expect(users.map(({ id }) => id)).toEqual([original!.id])
        expect(yield* db.select().from(schema.providerUserRole)).toHaveLength(1)
      }).pipe(Effect.provide(TestLayer)),
    )
  }, 15_000)

  it("keeps legacy login working and denies Dashboard Google sign-in before Workspace is configured", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { callbackResponse, startLogin } = yield* runGoogleLogin(
          {
            sub: "external-human",
            email: "external@example.com",
            email_verified: true,
          },
          { splitClients: true, application: sharedDashboardClient },
        )
        expect(
          new URL(callbackResponse.headers.get("location")!).searchParams.has(
            "code",
          ),
        ).toBe(true)
        const { authorizationResponse } = yield* startLogin({
          application: dashboardClient,
        })
        expect(authorizationResponse.headers.get("set-cookie")).toBeNull()
        const redirect = new URL(authorizationResponse.headers.get("location")!)
        expect(redirect.searchParams.get("error")).toBe("unauthorized_client")
        for (const application of [
          legacyConsoleWorkspace,
          splitConsoleWorkspace,
        ]) {
          const { authorizationResponse } = yield* startLogin({ application })
          const redirect = new URL(
            authorizationResponse.headers.get("location")!,
          )
          expect(redirect.searchParams.get("error")).toBe("unauthorized_client")
        }
      }).pipe(Effect.provide(TestLayer)),
    )
  })

  it("rejects mismatched Google routes, client callbacks, audiences and revalidation configurations", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const claims = {
          sub: "workspace-human",
          email: "person@processfocus.com",
          email_verified: true,
          hd: "processfocus.com",
        }
        const { db, login, startLogin } = yield* runGoogleLogin(claims, {
          named: true,
        })
        for (const [application, redirectUri] of [
          [dashboardClient, REDIRECT_URI],
          [splitConsoleClient, DASHBOARD_REDIRECT_URI],
          [dashboardClient, splitConsoleWorkspace.redirectUri],
        ] as const) {
          const wrongClientCallback = yield* startLogin({
            application,
            redirectUri,
          })
          expect(wrongClientCallback.authorizationResponse.status).toBe(400)
        }
        const namedRoute = yield* startLogin({
          application: splitConsoleClient,
          provider: "google-workspace",
        })
        expect(
          namedRoute.authorizationResponse.headers.get("set-cookie"),
        ).toBeNull()
        expect(
          new URL(
            namedRoute.authorizationResponse.headers.get("location")!,
          ).searchParams.get("error"),
        ).toBe("invalid_request")

        for (const input of [
          {
            googleRevalidationSubject: claims.sub,
            googleRevalidationConfiguration: "external",
          },
          { googleRevalidationSubject: claims.sub },
        ]) {
          const { authorizationResponse } = yield* startLogin({
            application: dashboardClient,
            ...input,
          })
          expect(authorizationResponse.headers.get("set-cookie")).toBeNull()
          const target = new URL(authorizationResponse.headers.get("location")!)
          expect(target.origin + target.pathname).toBe(DASHBOARD_REDIRECT_URI)
          expect(target.searchParams.get("error")).toBe("invalid_request")
        }

        const wrongRoute = yield* login(undefined, {
          application: dashboardClient,
          callbackPath: "/oauth/google/callback",
        })
        expect(wrongRoute.callbackResponse.status).toBe(400)
        expect(wrongRoute.tokenRequests).toHaveLength(0)

        const wrongTransaction = yield* login(undefined, {
          application: dashboardClient,
          reauthorizedFor: dashboardClient,
        })
        expect(wrongTransaction.callbackResponse.status).toBe(400)
        expect(wrongTransaction.tokenRequests).toHaveLength(0)

        const wrongAudience = yield* login(undefined, {
          application: dashboardClient,
          audience: GOOGLE_CLIENT_ID,
        })
        expect(wrongAudience.callbackResponse.status).toBe(500)
        expect(
          wrongAudience.callbackResponse.headers.get("location"),
        ).toBeNull()
        expect(wrongAudience.tokenRequests).toHaveLength(1)
        expect(yield* db.select().from(schema.auditEvent)).toHaveLength(1)
      }).pipe(Effect.provide(TestLayer)),
    )
  })

  it.each([
    [dashboardClient, undefined],
    [dashboardClient, "other.example.com"],
  ] as const)(
    "rejects Workspace sign-in for %j with signed hd %s",
    async (application, hd) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const { callbackResponse, db } = yield* runGoogleLogin(
            {
              sub: "workspace-human",
              email: "person@processfocus.com",
              email_verified: true,
              ...(hd && { hd }),
            },
            { named: true, application },
          )
          expect(callbackResponse.status).toBe(403)
          expect(yield* db.select().from(schema.providerUser)).toHaveLength(0)
        }).pipe(Effect.provide(TestLayer)),
      )
    },
  )

  it("warns with a safe reason for rejected Google re-checks", async () => {
    const warnings: string[] = []
    await Effect.runPromise(
      Effect.gen(function* () {
        const { auth, startLogin } = yield* runGoogleLogin({
          sub: "returning-human",
          email: "returning@example.com",
          email_verified: true,
        })
        const start = (subject = "returning-human") =>
          startLogin({
            application: consoleClient,
            googleRevalidationSubject: subject,
            googleRevalidationConfiguration: "external",
          })
        const { authorizationResponse, challenge } = yield* start()
        const authorization = cookieValue(
          authorizationResponse.headers.get("set-cookie"),
        )
        const other = cookieValue(
          (yield* start()).authorizationResponse.headers.get("set-cookie"),
        )
        const differentUser = cookieValue(
          (yield* start("another-human")).authorizationResponse.headers.get(
            "set-cookie",
          ),
        )
        const providerResponse = yield* Effect.promise(() =>
          auth.request(authorizationResponse.headers.get("location")!, {
            headers: { cookie: authorization },
          }),
        )
        const provider = cookieValue(providerResponse.headers.get("set-cookie"))
        const google = new URL(providerResponse.headers.get("location")!)
        const state = google.searchParams.get("state")!
        const both = `${authorization}; ${provider}`
        for (const method of ["GET", "POST"]) {
          const url = new URL(google.searchParams.get("redirect_uri")!)
          const params = new URLSearchParams({ state })
          params.append("state", "private-duplicate")
          if (method === "GET") url.search = params.toString()
          const response = yield* Effect.promise(() =>
            auth.request(url, {
              method,
              headers: { cookie: both },
              ...(method === "POST" && { body: params }),
            }),
          )
          expect(response.status).toBe(302)
          const target = new URL(response.headers.get("location")!)
          expect(target.origin + target.pathname).toBe(REDIRECT_URI)
          expect(target.searchParams.get("state")).toBe(challenge.state)
          expect(target.searchParams.get("error")).toBe("invalid_request")
          expect(response.headers.get("set-cookie")).toContain("authorization=")
          expect(response.headers.get("set-cookie")).toContain("Max-Age=0")
        }
        for (const [cookie, query, reason, error] of [
          [authorization, {}, "provider_mismatch", "invalid_request"],
          [provider, {}, "transaction_mismatch", "invalid_request"],
          [
            `${differentUser}; ${provider}`,
            {},
            "subject_mismatch",
            "invalid_request",
          ],
          [
            `${other}; ${provider}`,
            {},
            "transaction_mismatch",
            "invalid_request",
          ],
          [
            both,
            { state: "private-state", code: "private-code" },
            "state_mismatch",
            "invalid_request",
          ],
          [both, {}, "missing_code", "invalid_request"],
          [
            both,
            { code: "private-code", error: "access_denied" },
            "callback_failed",
            "invalid_request",
          ],
          [
            both,
            { error: "login_required" },
            "provider_error",
            "interaction_required",
          ],
          [
            both,
            {
              error: "access_denied",
              error_description: "private-description",
            },
            "provider_error",
            "access_denied",
          ],
        ] as const) {
          const url = new URL(google.searchParams.get("redirect_uri")!)
          url.search = new URLSearchParams({ state, ...query }).toString()
          warnings.length = 0
          const response = yield* Effect.promise(() =>
            auth.request(url, { headers: { cookie } }),
          )
          const target = new URL(response.headers.get("location")!)
          expect(response.status).toBe(302)
          if (cookie === provider || cookie === both) {
            expect(target.searchParams.get("state")).toBe(challenge.state)
            expect(target.origin + target.pathname).toBe(REDIRECT_URI)
          }
          expect(target.searchParams.get("error")).toBe(error)
          expect(target.searchParams.get("error_description")).toBe(reason)
          expect(warnings.join()).toContain(reason)
          for (const secret of ["private-", state, challenge.state, provider])
            expect(warnings.join()).not.toContain(secret)
        }
      }).pipe(
        Effect.provide(TestLayer),
        Effect.provide(
          Logger.layer([
            Logger.make(({ logLevel, message }) => {
              if (logLevel === "Warn") warnings.push(JSON.stringify(message))
            }),
          ]),
        ),
      ),
    )
  })

  it.each(["legacy", "external", "workspace"] as const)(
    "bounds refresh rotation, role switching and CLI export for %s to the original upstream callback",
    async (binding) => {
      const configuration = binding === "legacy" ? "external" : binding
      let now = Date.now()
      const clock = Object.assign(
        Object.create(Effect.runSync(Clock.Clock)) as Clock.Clock,
        {
          currentTimeMillisUnsafe: () => now,
          currentTimeMillis: Effect.sync(() => now),
        },
      )
      const policy = Layer.succeed(ActivePolicyRevision, {
        current: Effect.succeed("sso-test-policy"),
      })
      await Effect.runPromise(
        Effect.gen(function* () {
          const application =
            binding === "legacy"
              ? consoleClient
              : binding === "workspace"
                ? dashboardClient
                : splitConsoleClient
          const behavior = {
            invalidNonce: false,
            named: binding !== "legacy",
            application,
          }
          const googleClaims = {
            sub: "bounded-human",
            email: "bounded@example.com",
            email_verified: true,
            hd: "processfocus.com",
          }
          const result = yield* runGoogleLogin(googleClaims, behavior)
          const exchange = (response: typeof result) =>
            Effect.promise(() =>
              result.client.exchange(
                new URL(
                  response.callbackResponse.headers.get("location")!,
                ).searchParams.get("code")!,
                application.redirectUri,
                response.challenge.verifier,
              ),
            )
          const initial = yield* exchange(result)
          if (initial.err) throw initial.err
          expect((yield* exchange(result)).err).not.toBe(false)
          const verified = yield* Effect.promise(() =>
            result.client.verify(subjects, initial.tokens.access),
          )
          if (verified.err || verified.subject.type !== "providerUser")
            throw new Error("Expected human session")
          const session = verified.subject.properties
          const parts = initial.tokens.refresh.split(":")
          const token = parts.pop()!
          const subject = parts.join(":")
          const stored = yield* Storage.get<Record<string, unknown>>([
            "oauth:refresh",
            subject,
            token,
          ])
          expect(stored).toBeDefined()
          const legacyToken = crypto.randomUUID()
          yield* Storage.set(
            ["oauth:refresh", subject, legacyToken],
            {
              ...stored,
              properties: { ...session, sso: undefined },
              expiresAt: undefined,
            },
            3600,
          )
          expect(
            (yield* Effect.promise(() =>
              result.client.refresh(`${subject}:${legacyToken}`),
            )).err,
          ).not.toBe(false)
          const deadline = now + 8 * 60 * 60 * 1000
          expect(session.sso).toEqual({
            provider: "google",
            subject: "bounded-human",
            googleConfiguration: configuration,
            ...(binding === "external" && { consoleWorkspace: true }),
            verifiedAt: now,
            expiresAt: deadline,
          })
          const withoutConfiguration = crypto.randomUUID()
          yield* Storage.set(
            ["oauth:refresh", subject, withoutConfiguration],
            {
              ...stored,
              properties: {
                ...session,
                sso: {
                  provider: "google",
                  subject: "bounded-human",
                  verifiedAt: now,
                  expiresAt: deadline,
                },
              },
            },
            3600,
          )
          const legacy = yield* Effect.promise(() =>
            result.client.refresh(`${subject}:${withoutConfiguration}`),
          )
          if (legacy.err || !legacy.tokens)
            throw new Error("Legacy refresh failed")
          expect(decodeJwt(legacy.tokens.access)["properties"]).toMatchObject({
            sso: { subject: "bounded-human", expiresAt: deadline },
          })
          expect(
            decodeJwt(legacy.tokens.access)["properties"],
          ).not.toHaveProperty("sso.googleConfiguration")

          const refreshed = yield* Effect.promise(() =>
            result.client.refresh(initial.tokens.refresh),
          )
          if (refreshed.err || !refreshed.tokens)
            throw new Error("Refresh failed")
          expect(
            decodeJwt(refreshed.tokens.access)["properties"],
          ).toMatchObject({
            sso: session.sso,
          })
          expect(yield* checkProviderUserAssignments(session)).toBe(true)
          expect(
            yield* checkProviderUserAssignments({
              ...session,
              sso: {
                provider: "google",
                subject: "another-human",
                verifiedAt: now,
                expiresAt: deadline,
              },
            }),
          ).toBe(false)
          expect(
            yield* checkProviderUserAssignments({ ...session, sso: undefined }),
          ).toBe(false)
          const [role] = yield* result.db
            .insert(schema.role)
            .values({
              name: "Tester",
              path: "/Tester",
              orgUnitId: session.orgUnitId,
            })
            .returning()
          const [providerUser] = yield* result.db
            .select()
            .from(schema.providerUser)
          yield* result.db
            .insert(schema.providerUserRole)
            .values({ providerUserId: providerUser!.id, roleId: role!.id })
          yield* prepareRoleSwitch(
            session,
            "/Tester",
            yield* providerUserAuthorityVersion(session.userId),
          )
          const switched = yield* Effect.promise(() =>
            result.client.refresh(refreshed.tokens!.refresh, {
              scope: "role:%2FTester",
            }),
          )
          if (switched.err || !switched.tokens)
            throw new Error("Role refresh failed")
          expect(decodeJwt(switched.tokens.access)["properties"]).toMatchObject(
            {
              sso: session.sso,
              roles: ["/Tester"],
            },
          )
          now = deadline - 10_000
          const cli = yield* Effect.promise(() =>
            result.client.refresh(switched.tokens!.refresh, { scope: "cli" }),
          )
          if (cli.err || !cli.tokens) throw new Error("CLI refresh failed")
          expect(cli.tokens.expiresIn).toBeLessThanOrEqual(10)
          expect(cli.tokens.expiresIn).toBeGreaterThan(0)
          expect(decodeJwt(cli.tokens.access).exp).toBe(
            Math.floor(deadline / 1000),
          )
          expect(decodeJwt(cli.tokens.access)["properties"]).toMatchObject({
            sso: session.sso,
          })
          now = deadline
          expect(yield* checkProviderUserAssignments(session)).toBe(false)
          const expired = yield* Effect.promise(() =>
            result.client.refresh(cli.tokens!.refresh),
          )
          expect(expired.err).not.toBe(false)
          now += 1
          behavior.invalidNonce = true
          const invalid = yield* result.login("bounded-human")
          expect(
            new URL(
              invalid.callbackResponse.headers.get("location")!,
            ).searchParams.get("error_description"),
          ).toBe("callback_failed")
          expect(
            new URL(
              invalid.callbackResponse.headers.get("location")!,
            ).searchParams.get("error"),
          ).toBe("invalid_request")
          expect(
            (yield* Effect.promise(() =>
              result.client.refresh(cli.tokens!.refresh),
            )).err,
          ).not.toBe(false)
          behavior.invalidNonce = false
          // Google can return a valid, nonce-bound response for the wrong user.
          // The issuer must not produce a PF authorization code for that account.
          googleClaims.sub = "a-different-google-subject"
          const wrongAccount = yield* result.login("bounded-human")
          const wrongDestination = new URL(
            wrongAccount.callbackResponse.headers.get("location")!,
          )
          expect(wrongDestination.searchParams.get("error")).toBe(
            "access_denied",
          )
          expect(wrongDestination.searchParams.get("error_description")).toBe(
            "subject_mismatch",
          )
          expect(wrongDestination.searchParams.get("code")).toBeNull()
          googleClaims.sub = "bounded-human"
          if (binding === "external") googleClaims.hd = "other.example.com"
          const fresh = yield* result.login("bounded-human")
          const renewed = yield* exchange({ ...result, ...fresh })
          if (renewed.err) throw renewed.err
          expect(
            decodeJwt(renewed.tokens.access)["properties"],
          ).not.toHaveProperty("sso.consoleWorkspace")
          expect(decodeJwt(renewed.tokens.access)["properties"]).toMatchObject({
            sso: {
              googleConfiguration: configuration,
              verifiedAt: now,
              expiresAt: now + 8 * 60 * 60 * 1000,
            },
          })
          expect(
            (yield* Effect.promise(() =>
              result.client.refresh(cli.tokens!.refresh),
            )).err,
          ).not.toBe(false)
        }).pipe(
          Effect.provide(TestLayer),
          Effect.provide(policy),
          Effect.provideService(Clock.Clock, clock),
        ),
      )
    },
  )

  it.each([undefined, "other.example.com", "example.com"])(
    "checks signed Workspace membership (%s)",
    async (hd) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const { callbackResponse, db, login } = yield* runGoogleLogin(
            {
              sub: "workspace-user",
              email: "user@example.com",
              email_verified: true,
              ...(hd ? { hd } : {}),
            },
            { allowedWorkspaceDomains: ["example.com"] },
          )
          expect(callbackResponse.status).toBe(hd === "example.com" ? 302 : 403)
          const revalidated = yield* login("workspace-user")
          const location = new URL(
            revalidated.callbackResponse.headers.get("location")!,
          )
          expect(location.searchParams.get("error")).toBe(
            hd === "example.com" ? null : "access_denied",
          )
          expect(location.searchParams.has("code")).toBe(hd === "example.com")
          expect((yield* db.select().from(schema.providerUser)).length).toBe(
            hd === "example.com" ? 1 : 0,
          )
        }).pipe(Effect.provide(TestLayer)),
      )
    },
  )
  it.each(["authentication", "audit"])(
    "preserves the commit boundary when %s persistence fails",
    async (failure) => {
      const logs: string[] = []
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const table =
            failure === "authentication" ? "pf_provider_user" : "pf_audit_event"
          yield* sql.unsafe(
            `CREATE TRIGGER unavailable BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'unavailable'); END`,
          )
          const { callbackResponse, db } = yield* runGoogleLogin({
            sub: "google-failure-probe",
            email: "failure@example.com",
            email_verified: true,
          })
          const users = yield* db.select().from(schema.user)
          expect(users).toHaveLength(failure === "authentication" ? 0 : 1)
          expect(yield* db.select().from(schema.auditEvent)).toEqual([])
          const auditLogs = logs.filter(
            (message) =>
              message.includes("Audit event") ||
              message.includes("Audit delivery"),
          )
          if (failure === "audit") {
            expect(
              new URL(
                callbackResponse.headers.get("location")!,
              ).searchParams.get("code"),
            ).not.toBeNull()
            expect(auditLogs).toHaveLength(2)
            expect(auditLogs[0]).toContain('"authenticationMethod":"oauth"')
            expect(auditLogs[1]).toContain("delivery failed or timed out")
            expect(auditLogs.join()).not.toContain("test-google-secret")
          } else {
            expect(auditLogs).toEqual([])
          }
          yield* sql.unsafe("DROP TRIGGER unavailable")
          yield* sql.withTransaction(
            sql.unsafe("UPDATE pf_org_unit SET name = 'Usable'"),
          )
        }).pipe(
          Effect.provide(TestLayer),
          Effect.provide(
            Logger.layer([
              Logger.make((entry) => {
                logs.push(JSON.stringify(entry.message))
              }),
            ]),
          ),
        ),
      )
    },
  )
  it("normalizes a verified email and completes sign-in", async () => {
    await Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const { callbackResponse, challenge, client, db } =
            yield* runGoogleLogin({
              sub: "google-verified-user",
              email: "  Verified.User@Example.COM  ",
              email_verified: true,
              name: "Verified User",
              given_name: "Verified",
              family_name: "User",
            })

          expect(callbackResponse.status).toBe(302)
          const callbackLocation = new URL(
            callbackResponse.headers.get("location") ?? "",
          )
          const code = callbackLocation.searchParams.get("code")
          expect(code).not.toBeNull()

          const exchanged = yield* Effect.promise(() =>
            client.exchange(code ?? "", REDIRECT_URI, challenge.verifier),
          )
          expect(exchanged.err).toBe(false)
          if (exchanged.err) throw exchanged.err
          const verified = yield* Effect.promise(() =>
            client.verify(subjects, exchanged.tokens.access),
          )
          if (verified.err) throw verified.err
          expect(verified.subject.type).toBe("providerUser")
          if (verified.subject.type !== "providerUser")
            throw new Error("Expected provider user")
          expect(verified.subject.properties.humanSession).toBe(true)
          expect(
            verified.subject.properties.humanAuthentication,
          ).toBeUndefined()

          const providerUsers = yield* db.select().from(schema.providerUser)
          expect(providerUsers).toHaveLength(1)
          expect(providerUsers[0]?.email).toBe("verified.user@example.com")
          const audits = yield* db.select().from(schema.auditEvent)
          expect(audits).toHaveLength(1)
          expect(audits[0]).toMatchObject({
            auditKind: "login",
            auditDetails: {
              actorUserId: providerUsers[0]!.userId,
              authenticationMethod: "oauth",
            },
          })
          const queries = yield* SettingsQueries
          const users = yield* queries.queryAllUsers(1, 10)
          expect(users.totalCount).toBe(1)
          expect(users.items[0]!.lastLoggedIn.getTime()).toBe(
            DateTime.toEpochMillis(audits[0]!.occurredAt),
          )
          expect(
            (yield* queries.queryUserDetail(providerUsers[0]!.userId))!
              .lastLoggedIn,
          ).toEqual(users.items[0]!.lastLoggedIn)
        }),
        TestLayer,
      ),
    )
  })

  for (const emailVerified of [undefined, false] as const) {
    it(`rejects first-user creation when email_verified is ${String(emailVerified)}`, async () => {
      await Effect.runPromise(
        Effect.provide(
          Effect.gen(function* () {
            const { callbackResponse, db } = yield* runGoogleLogin({
              sub: `google-unverified-${String(emailVerified)}`,
              email: "unverified@example.com",
              ...(emailVerified === undefined
                ? {}
                : { email_verified: emailVerified }),
              name: "Unverified User",
            })

            expect(callbackResponse.status).toBe(302)
            const callbackLocation = new URL(
              callbackResponse.headers.get("location") ?? "",
            )
            expect(callbackLocation.searchParams.get("error")).toBe(
              "access_denied",
            )
            expect(yield* db.select().from(schema.user)).toHaveLength(0)
            expect(yield* db.select().from(schema.providerUser)).toHaveLength(0)
            expect(yield* db.select().from(schema.auditEvent)).toHaveLength(0)
          }),
          TestLayer,
        ),
      )
    })
  }

  it("rejects first-user creation when a verified claim has an invalid email", async () => {
    await Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const { callbackResponse, db } = yield* runGoogleLogin({
            sub: "google-invalid-email",
            email: "not-an-email",
            email_verified: true,
            name: "Invalid Email User",
          })

          expect(callbackResponse.status).toBe(302)
          const callbackLocation = new URL(
            callbackResponse.headers.get("location") ?? "",
          )
          expect(callbackLocation.searchParams.get("error")).toBe(
            "access_denied",
          )
          expect(yield* db.select().from(schema.user)).toHaveLength(0)
          expect(yield* db.select().from(schema.providerUser)).toHaveLength(0)
        }),
        TestLayer,
      ),
    )
  })

  it.each(["nonce", "state"])(
    "rejects identity production when the OIDC %s is invalid",
    async (invalid) => {
      await Effect.runPromise(
        Effect.provide(
          Effect.gen(function* () {
            const { callbackResponse, db } = yield* runGoogleLogin(
              {
                sub: "google-invalid-nonce",
                email: "verified@example.com",
                email_verified: true,
                name: "Invalid Nonce User",
              },
              {
                invalidNonce: invalid === "nonce",
                invalidState: invalid === "state",
              },
            )

            expect(callbackResponse.status).toBe(
              invalid === "nonce" ? 500 : 400,
            )
            expect(callbackResponse.headers.get("location")).toBeNull()
            expect(yield* db.select().from(schema.user)).toHaveLength(0)
            expect(yield* db.select().from(schema.providerUser)).toHaveLength(0)
          }),
          TestLayer,
        ),
      )
    },
  )

  it("signs in an existing Provider User without verified-email evidence", async () => {
    await Effect.runPromise(
      Effect.provide(
        Effect.gen(function* () {
          const { callbackResponse, db } = yield* runGoogleLogin(
            {
              sub: "google-existing-user",
              email: "asserted@example.com",
              name: "Asserted User",
              picture: "https://example.com/new-picture.png",
            },
            { existingUser: true },
          )

          expect(callbackResponse.status).toBe(302)
          const callbackLocation = new URL(
            callbackResponse.headers.get("location") ?? "",
          )
          expect(callbackLocation.searchParams.get("code")).not.toBeNull()
          const providerUsers = yield* db.select().from(schema.providerUser)
          expect(providerUsers).toHaveLength(1)
          expect(providerUsers[0]?.email).toBe("existing@example.com")
          expect(providerUsers[0]?.picture).toBe(
            "https://example.com/new-picture.png",
          )
        }),
        TestLayer,
      ),
    )
  })
})

import { Logger } from "effect"
import { SqlClient } from "effect/sql"
