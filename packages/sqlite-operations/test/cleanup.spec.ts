import { DateTime, Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import * as schema from "@pf/drizzle-sqlite"
import { CleanupOperations } from "@pf/graphql-db-operations"
import {
  DatabaseTest,
  TypedSqliteDrizzle,
} from "@pf/service-drizzle-sqlite/test"
import { SqliteCleanupOperationsLive } from "../src/lib/cleanup"
import { describe, expect, it } from "bun:test"

describe("cleanup operations", () => {
  const TestLayer = Layer.provideMerge(
    SqliteCleanupOperationsLive,
    DatabaseTest,
  )

  type TestRequirements = Layer.Success<typeof TestLayer>

  const runTest = <A, E>(test: Effect.Effect<A, E, TestRequirements>) =>
    Effect.runPromise(Effect.provide(test, TestLayer))

  it("cleans up todos with invitation attempts and task deadlines", () =>
    runTest(
      Effect.gen(function* () {
        const db = yield* TypedSqliteDrizzle

        yield* db.insert(schema.orgUnit).values({
          id: "ou-cleanup",
          name: "Ops",
          orgUnitLevel: "department",
          path: "ops",
          timezone: "UTC",
        })
        yield* db.insert(schema.process).values({
          id: "prc-cleanup",
          orgUnitId: "ou-cleanup",
          name: "Cleanup process",
          path: "ops/cleanup",
          purpose: "Test cleanup ordering",
        })
        yield* db.insert(schema.step).values({
          id: "step-start-cleanup",
          name: "Start",
          path: "/ops/cleanup/Start",
          purpose: "Start cleanup test",
          processId: "prc-cleanup",
        })
        yield* db.insert(schema.step).values({
          id: "step-complete-cleanup",
          name: "Complete",
          path: "/ops/cleanup/Complete",
          purpose: "Complete cleanup test",
          processId: "prc-cleanup",
        })
        yield* db.insert(schema.flow).values({
          id: "flow-cleanup",
          flowKey: "flow-cleanup",
          sourceStepId: "step-start-cleanup",
          targetStepId: "step-complete-cleanup",
        })
        yield* db.insert(schema.processState).values({
          id: "pst-cleanup",
          processId: "prc-cleanup",
          startStepId: "step-start-cleanup",
          state: {},
        })
        yield* db.insert(schema.processExecution).values({
          id: "pex-cleanup",
          processStateId: "pst-cleanup",
        })
        yield* db.insert(schema.toDo).values({
          id: "todo-cleanup",
          processExecutionId: "pex-cleanup",
          flowId: "flow-cleanup",
        })
        yield* db.insert(schema.publicCompletionInvitationAttempt).values({
          id: "pcia-cleanup",
          toDoId: "todo-cleanup",
          email: "external@example.com",
        })

        yield* db.insert(schema.taskDeadline).values({
          ownerToDoId: "todo-cleanup",
          flowId: "flow-cleanup",
          deadlineName: "reminder",
          scheduledAt: yield* DateTime.now,
        })

        const cleanupOps = yield* CleanupOperations
        const result = yield* cleanupOps.cleanupExecutions()

        expect(result.todosDeleted).toBe(1)
        expect(
          yield* db.select().from(schema.publicCompletionInvitationAttempt),
        ).toEqual([])
        expect(yield* db.select().from(schema.toDo)).toEqual([])
        expect(yield* db.select().from(schema.taskDeadline)).toEqual([])
      }),
    ))

  it("resets only generated identities and retired Dashboard fixture credentials across runs", () =>
    runTest(
      Effect.gen(function* () {
        const db = yield* TypedSqliteDrizzle
        const sql = yield* SqlClient.SqlClient
        const cleanup = (yield* CleanupOperations).cleanupDemoE2eIdentities
        if (!cleanup) throw new Error("Demo cleanup unavailable")
        yield* db.insert(schema.orgUnit).values({
          id: "ou-demo",
          name: "Demo",
          orgUnitLevel: "department",
          path: "demo",
          timezone: "UTC",
        })
        yield* db.insert(schema.role).values({
          id: "role-demo",
          name: "GraphQLE2EEmployee",
          path: "/GraphQLE2EEmployee",
          orgUnitId: "ou-demo",
        })
        yield* db.insert(schema.process).values({
          id: "prc-demo",
          orgUnitId: "ou-demo",
          name: "Purchase Request",
          path: "/demo/purchase",
          purpose: "Approve purchases",
        })
        yield* db.insert(schema.oauthProvider).values({
          id: "opr-demo",
          providerName: "passkey",
          providerConfig: { rpName: "Demo" },
        })

        const providerIdentity = (id: string, email: string) => ({
          id,
          userId: id,
          email,
          name: "Test User",
          firstName: "Test",
          lastName: "User",
          picture: "",
          locale: "en",
          orgUnitId: "ou-demo",
        })
        const insertIdentity = (id: string, email: string) =>
          Effect.gen(function* () {
            yield* db.insert(schema.user).values({
              id,
              provider: "passkey",
              sub: id,
            })
            yield* db
              .insert(schema.providerUser)
              .values(providerIdentity(id, email))
            yield* db.insert(schema.invitation).values({
              id,
              invitationId: id,
              email,
              acceptedByProviderUserId: id,
            })
            yield* db.insert(schema.invitationRole).values({
              invitationId: id,
              roleId: "role-demo",
            })
            yield* db.insert(schema.providerUserRole).values({
              providerUserId: id,
              roleId: "role-demo",
            })
            yield* db.insert(schema.permittedRole).values({
              providerUserId: id,
              roleId: "role-demo",
              _deleted: true,
            })
            yield* db.insert(schema.userSettings).values({
              userId: id,
              notificationPreference: {},
              _deleted: true,
            })
          })
        const credential = (userId: string, deleted: boolean) => ({
          userId,
          passkeyCredentialId: `${userId}-${deleted}`,
          passkeyPublicKey: "test-public-key",
          signatureCounter: "0",
          _deleted: deleted,
        })

        yield* insertIdentity("fixture", "ci@example.com")
        yield* insertIdentity("named", "settings-users@example.com")
        yield* insertIdentity("other", "passkey-w0@example.test.invalid")
        yield* db
          .insert(schema.passkeyCredential)
          .values([
            credential("fixture", false),
            credential("named", true),
            credential("other", true),
          ])
        const snapshot = Effect.gen(function* () {
          return {
            users: yield* db.select().from(schema.user),
            providerUsers: yield* db.select().from(schema.providerUser),
            invitations: yield* db.select().from(schema.invitation),
            invitationRoles: yield* db.select().from(schema.invitationRole),
            providerUserRoles: yield* db.select().from(schema.providerUserRole),
            permittedRoles: yield* db.select().from(schema.permittedRole),
            userSettings: yield* db.select().from(schema.userSettings),
            passkeys: yield* db.select().from(schema.passkeyCredential),
            roles: yield* db.select().from(schema.role),
            orgUnits: yield* db.select().from(schema.orgUnit),
            processes: yield* db.select().from(schema.process),
            providers: yield* db.select().from(schema.oauthProvider),
          }
        })
        const baseline = yield* snapshot

        for (const run of [1, 2]) {
          const email = `passkey-w${run}-generated@example.test`
          yield* insertIdentity("generated", email)
          // An archived E2E Provider User can share the User with a named
          // identity; its deletion must leave that User and its data intact.
          yield* db.insert(schema.providerUser).values({
            ...providerIdentity(
              "archived-generated",
              `passkey-w${run}-archived@example.test`,
            ),
            userId: "fixture",
            _deleted: true,
          })
          yield* db.insert(schema.invitation).values({
            id: "cancelled",
            invitationId: "cancelled",
            email: `passkey-w${run}-cancelled@example.test`,
          })
          yield* db.insert(schema.registrationSession).values({
            invitationId: "cancelled",
            registrationSessionTokenHash: "pending-token",
            registrationLinkGeneration: 1,
            registrationSessionExpiresAt: yield* DateTime.now,
          })
          yield* db
            .insert(schema.passkeyCredential)
            .values([
              credential("generated", false),
              credential("generated", true),
              credential("fixture", true),
            ])
          const removed = yield* sql.withTransaction(cleanup())
          expect(removed).toMatchObject({
            usersDeleted: 1,
            providerUsersDeleted: 2,
            invitationsDeleted: 2,
            invitationRolesDeleted: 1,
            providerUserRolesDeleted: 1,
            permittedRolesDeleted: 1,
            userSettingsDeleted: 1,
            passkeysDeleted: 2,
            fixturePasskeysDeleted: 1,
            registrationSessionsDeleted: 1,
          })
          expect(yield* snapshot).toEqual(baseline)
          expect(yield* sql`PRAGMA foreign_key_check`).toEqual([])
        }
      }),
    ))
})
