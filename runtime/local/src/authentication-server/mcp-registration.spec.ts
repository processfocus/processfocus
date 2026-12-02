import { Effect, Layer, Logger, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { LocalAuditLive } from "@pf/audit/local"
import { createAuthenticationServer, createClientJwt } from "@pf/auth-api"
import { getClientId } from "@pf/auth-session"
import {
  type DelegatedSession,
  DelegationCredentialService,
  InvalidDelegationSession,
} from "@pf/delegation"
import * as schema from "@pf/drizzle-sqlite"
import { Storage, createTestApp } from "@pf/openauth"
import {
  DatabaseTest,
  TypedSqliteDrizzle,
} from "@pf/service-drizzle-sqlite/test"
import {
  SqliteAuditPersistenceLive,
  SqliteAuthenticationDatabaseLive,
  SqliteOpenAuthStorageServiceLive,
  removeExpiredOAuthStorage,
} from "@pf/sqlite-operations"
import { expect, test } from "bun:test"

const issuer = "https://org.example.test"
const redirect = "https://app.example.test/callback"
const resource = `${issuer}/mcp`
const challenge = "q".repeat(43)
const secret = "synthetic-delegation-secret"
const registration = { client_name: "MCP test app", redirect_uris: [redirect] }
const delegatedSession: DelegatedSession = {
  userId: "test-owner",
  email: "test@example.test",
  orgUnitId: "root",
  orgUnitPath: "/",
  roles: ["/Employee"],
  delegation: {
    id: "test-delegation",
    generationId: "test-generation",
    name: "MCP test",
    viewOnly: true,
    expiresAt: 2_000_000_000,
  },
}
const credentialLayer = Layer.succeed(DelegationCredentialService, {
  check: () => Effect.fail(new InvalidDelegationSession()),
  exchange: (value) =>
    value === secret
      ? Effect.succeed(delegatedSession)
      : Effect.fail(new InvalidDelegationSession()),
})
const databaseLayer = Layer.mergeAll(
  SqliteAuthenticationDatabaseLive,
  SqliteOpenAuthStorageServiceLive,
  LocalAuditLive.pipe(Layer.provide(SqliteAuditPersistenceLive)),
).pipe(Layer.provideMerge(DatabaseTest))
const services = Layer.mergeAll(
  databaseLayer,
  credentialLayer,
  FetchHttpClient.layer,
  TestClock.layer(),
)

test("MCP authorize validates registrations and SQLite expires only unapproved clients", async () => {
  const logged: unknown[] = []
  await Effect.runPromise(
    Effect.gen(function* () {
      const frontendClientId = getClientId()
      const dashboardJwt = yield* createClientJwt({
        clientId: frontendClientId,
        issuerUrl: issuer,
        audience: "graphql-api",
      })
      const dashboard = { Authorization: `Bearer ${dashboardJwt}` }
      const { app, runtime } = yield* createAuthenticationServer({
        clients: [
          {
            id: frontendClientId,
            redirectUris: [`${issuer}/api/auth/callback`],
            tokenEndpointAuthMethod: "client_jwt",
            audience: "graphql-api",
          },
        ],
      })
      const auth = createTestApp(app, { runtime, baseUrl: issuer })
      const post = (path: string, body: unknown, headers?: HeadersInit) =>
        Effect.promise(() =>
          auth.request(path, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...headers },
            body: JSON.stringify(body),
          }),
        )
      const register = Effect.gen(function* () {
        const response = yield* post("/oauth/register", registration)
        expect(response.status).toBe(201)
        const body: unknown = yield* Effect.promise(() => response.json())
        return Schema.decodeUnknownSync(
          Schema.Struct({ client_id: Schema.String }),
        )(body).client_id
      })
      const lookup = (id: string) =>
        Effect.promise(() =>
          auth.request(`/oauth/delegation/client?client_id=${id}`, {
            headers: dashboard,
          }),
        )
      const authorize = (
        id: string,
        callback?: string,
        accept = "text/html",
      ) => {
        const query = new URLSearchParams({
          client_id: id,
          resource,
          state: "private-oauth-state",
          code_challenge: challenge,
        })
        if (callback) query.set("redirect_uri", callback)
        return Effect.promise(() =>
          auth.request(`/oauth/authorize?${query}`, {
            headers: { accept, cookie: "private-cookie" },
          }),
        )
      }
      const rejects = (
        id: string,
        reason: string,
        copy: string,
        callback?: string,
      ) =>
        Effect.gen(function* () {
          const start = logged.length
          const response = yield* authorize(id, callback)
          expect(response.status).toBe(400)
          expect(response.headers.get("location")).toBeNull()
          expect(response.headers.get("content-type")).toContain("text/html")
          expect(yield* Effect.promise(() => response.text())).toContain(copy)
          const requestId = response.headers.get("x-request-id")
          expect(requestId).toMatch(/^[a-f0-9-]{36}$/)
          expect(logged.slice(start)).toEqual([
            [
              "MCP OAuth request rejected",
              {
                reason,
                action: "mcpAuthorize",
                environment: process.env["PF_ENV"] ?? "local",
                requestId,
                clientId: id,
              },
            ],
          ])
        })
      const unknown = "mcp-00000000-0000-4000-8000-000000000002"
      yield* rejects(
        unknown,
        "client_unknown",
        "Close this tab and reconnect",
        redirect,
      )
      const json = yield* authorize(unknown, redirect, "application/json")
      expect(json.status).toBe(400)
      expect(json.headers.get("location")).toBeNull()
      expect(yield* Effect.promise(() => json.json())).toMatchObject({
        error: "invalid_client",
      })

      const unapproved = yield* register
      const approved = yield* register
      yield* rejects(
        unapproved,
        "redirect_uri_unregistered",
        "redirect address is not registered",
      )
      yield* rejects(
        unapproved,
        "redirect_uri_unregistered",
        "redirect address is not registered",
        `${redirect}/other`,
      )
      expect((yield* lookup(unapproved)).status).toBe(200)
      const code = yield* post(
        "/oauth/delegation/code",
        {
          resource,
          client_id: approved,
          redirect_uri: redirect,
          code_challenge: challenge,
          secret,
        },
        dashboard,
      )
      expect(code.status).toBe(200)
      expect(yield* Effect.promise(() => code.json())).toEqual({
        code: expect.any(String),
      })

      yield* TestClock.adjust("29 days")
      expect((yield* lookup(unapproved)).status).toBe(200)
      const consent = yield* authorize(unapproved, redirect)
      expect(consent.status).toBe(303)
      const next = new URL(consent.headers.get("location")!)
      expect(`${next.origin}${next.pathname}`).toBe(
        `${issuer}/act-on-behalf/connect`,
      )
      expect(next.searchParams.get("client_id")).toBe(unapproved)
      expect(next.searchParams.get("state")).toBe("private-oauth-state")

      yield* TestClock.adjust("25 hours")
      expect(
        yield* Storage.get(["delegation:client", unapproved]),
      ).toBeUndefined()
      expect((yield* lookup(unapproved)).status).toBe(404)
      yield* rejects(
        unapproved,
        "client_unknown",
        "Close this tab and reconnect",
        redirect,
      )
      expect((yield* lookup(approved)).status).toBe(200)
      expect((yield* authorize(approved, redirect)).status).toBe(303)

      const db = yield* TypedSqliteDrizzle
      const clientRows = Effect.map(
        db.select().from(schema.oauthStorage),
        (rows) => rows.filter((row) => row.keyKind === "delegation:client"),
      )
      expect(yield* clientRows).toHaveLength(2)
      yield* removeExpiredOAuthStorage
      const remaining = yield* clientRows
      expect(remaining).toHaveLength(1)
      expect(remaining[0]?.oauthKey).toEndWith(approved)
      expect(remaining[0]?.keyExpiry).toBeNull()
    }).pipe(
      Effect.provide(services),
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            if (
              Array.isArray(message) &&
              message[0] === "MCP OAuth request rejected"
            )
              logged.push(message)
          }),
        ]),
      ),
    ),
  )
})
