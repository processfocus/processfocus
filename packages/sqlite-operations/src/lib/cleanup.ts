import { and, eq, inArray, not, notInArray, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import * as schema from "@pf/drizzle-sqlite"
import { CleanupOperations } from "@pf/graphql-db-operations"
import { TypedSqliteDrizzle } from "@pf/service-drizzle-sqlite"

// Matches the unnamed account email from the shared Passkey E2E fixture.
const e2eEmailPattern = "passkey-w*@example.test"
const dashboardFixtureEmails = [
  "ci@example.com",
  "employee@example.com",
  "employee-2@example.com",
  "finance-manager@example.com",
  "procurement-manager@example.com",
  "employee-finance-manager@example.com",
]

/**
 * Live implementation of CleanupOperations service for SQLite.
 *
 * This service provides cleanup operations for e2e test isolation.
 * It hard-deletes all execution-related data (not soft delete) to
 * ensure a clean slate for each test scenario.
 *
 * IMPORTANT: Only use in test environments.
 */
export const SqliteCleanupOperationsLive = Layer.effect(
  CleanupOperations,
  Effect.gen(function* () {
    const db = yield* TypedSqliteDrizzle

    return {
      cleanupDemoE2eIdentities: () =>
        Effect.gen(function* () {
          const providerUsers = db
            .select({ id: schema.providerUser.id })
            .from(schema.providerUser)
            .where(sql`${schema.providerUser.email} GLOB ${e2eEmailPattern}`)
          const retainedUsers = db
            .select({ id: schema.providerUser.userId })
            .from(schema.providerUser)
            .where(
              not(sql`${schema.providerUser.email} GLOB ${e2eEmailPattern}`),
            )
          const e2eUsers = db
            .select({ id: schema.providerUser.userId })
            .from(schema.providerUser)
            .where(
              and(
                inArray(schema.providerUser.id, providerUsers),
                notInArray(schema.providerUser.userId, retainedUsers),
              ),
            )
          const invitations = db
            .select({ id: schema.invitation.id })
            .from(schema.invitation)
            .where(sql`${schema.invitation.email} GLOB ${e2eEmailPattern}`)
          const fixtureUsers = db
            .select({ id: schema.providerUser.userId })
            .from(schema.providerUser)
            .where(inArray(schema.providerUser.email, dashboardFixtureEmails))

          // Delete children before their parents, including dependent auth rows
          // created by normal Invitation acceptance, sign-in and role switching.
          const registrationSessions = yield* db
            .delete(schema.registrationSession)
            .where(
              inArray(schema.registrationSession.invitationId, invitations),
            )
            .returning({ id: schema.registrationSession.id })
          const invitationRoles = yield* db
            .delete(schema.invitationRole)
            .where(inArray(schema.invitationRole.invitationId, invitations))
            .returning({ id: schema.invitationRole.id })
          const deletedInvitations = yield* db
            .delete(schema.invitation)
            .where(inArray(schema.invitation.id, invitations))
            .returning({ id: schema.invitation.id })
          const providerUserRoles = yield* db
            .delete(schema.providerUserRole)
            .where(
              inArray(schema.providerUserRole.providerUserId, providerUsers),
            )
            .returning({ id: schema.providerUserRole.id })
          const permittedRoles = yield* db
            .delete(schema.permittedRole)
            .where(inArray(schema.permittedRole.providerUserId, providerUsers))
            .returning({ id: schema.permittedRole.id })
          const userSettings = yield* db
            .delete(schema.userSettings)
            .where(inArray(schema.userSettings.userId, e2eUsers))
            .returning({ id: schema.userSettings.id })
          const passkeys = yield* db
            .delete(schema.passkeyCredential)
            .where(inArray(schema.passkeyCredential.userId, e2eUsers))
            .returning({ id: schema.passkeyCredential.id })
          const fixturePasskeys = yield* db
            .delete(schema.passkeyCredential)
            .where(
              and(
                eq(schema.passkeyCredential._deleted, true),
                inArray(schema.passkeyCredential.userId, fixtureUsers),
              ),
            )
            .returning({ id: schema.passkeyCredential.id })
          const deletedProviderUsers = yield* db
            .delete(schema.providerUser)
            .where(inArray(schema.providerUser.id, providerUsers))
            .returning({ userId: schema.providerUser.userId })
          const userIds = [
            ...new Set(deletedProviderUsers.map(({ userId }) => userId)),
          ]
          let usersDeleted = 0
          // Keep the bound parameters below SQLite's minimum variable limit.
          for (let offset = 0; offset < userIds.length; offset += 500) {
            const users = yield* db
              .delete(schema.user)
              .where(
                and(
                  inArray(schema.user.id, userIds.slice(offset, offset + 500)),
                  notInArray(schema.user.id, retainedUsers),
                ),
              )
              .returning({ id: schema.user.id })
            usersDeleted += users.length
          }

          return {
            usersDeleted,
            providerUsersDeleted: deletedProviderUsers.length,
            invitationsDeleted: deletedInvitations.length,
            invitationRolesDeleted: invitationRoles.length,
            passkeysDeleted: passkeys.length,
            fixturePasskeysDeleted: fixturePasskeys.length,
            registrationSessionsDeleted: registrationSessions.length,
            providerUserRolesDeleted: providerUserRoles.length,
            permittedRolesDeleted: permittedRoles.length,
            userSettingsDeleted: userSettings.length,
          }
        }),
      cleanupExecutions: () =>
        Effect.gen(function* () {
          // Delete in order respecting foreign key constraints:
          // 1. public_completion_invitation_attempt and task_deadline (reference to_do)
          // 2. to_do (references process_execution)
          // 3. scheduled_flow (references process_execution)
          // 4. job_queue (contains execution-related jobs)
          // 5. completed_job (job completion tracking)
          // 6. process_execution (references process_state)
          // 7. process_state (base of execution data)

          yield* db.delete(schema.publicCompletionInvitationAttempt)
          yield* db.delete(schema.taskDeadline)

          const todos = yield* db
            .select({ id: schema.toDo.id })
            .from(schema.toDo)
          const todosDeleted = todos.length
          yield* db.delete(schema.toDo)

          const scheduledFlows = yield* db
            .select({ id: schema.scheduledFlow.id })
            .from(schema.scheduledFlow)
          const scheduledFlowsDeleted = scheduledFlows.length
          yield* db.delete(schema.scheduledFlow)

          const jobs = yield* db
            .select({ id: schema.jobQueue.id })
            .from(schema.jobQueue)
          const jobsDeleted = jobs.length
          yield* db.delete(schema.jobQueue)

          yield* db.delete(schema.completedJob)

          const executions = yield* db
            .select({ id: schema.processExecution.id })
            .from(schema.processExecution)
          const executionsDeleted = executions.length
          yield* db.delete(schema.processExecution)

          const states = yield* db
            .select({ id: schema.processState.id })
            .from(schema.processState)
          const statesDeleted = states.length
          yield* db.delete(schema.processState)

          yield* Effect.log("Cleanup completed").pipe(
            Effect.annotateLogs({
              todosDeleted,
              scheduledFlowsDeleted,
              executionsDeleted,
              statesDeleted,
              jobsDeleted,
            }),
          )

          return {
            todosDeleted,
            scheduledFlowsDeleted,
            executionsDeleted,
            statesDeleted,
            jobsDeleted,
          }
        }),
    }
  }),
)
