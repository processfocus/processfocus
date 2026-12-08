import { and, asc, eq, inArray, isNull, or } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { Effect, Layer } from "effect"
import * as schema from "@pf/drizzle-postgres"
import { type StepRoleInfo, StepRoleQueries } from "@pf/graphql-db-operations"
import { TypedPostgresDrizzle } from "@pf/service-drizzle-postgres"

/**
 * Live implementation of StepRoleQueries service for PostgreSQL.
 * Now queries the step's role directly from the step table (no junction table).
 */
export const PostgresStepRoleQueriesLive = Layer.effect(
  StepRoleQueries,
  Effect.gen(function* () {
    const db = yield* TypedPostgresDrizzle

    // Note: querySupportingRolePaths is intentionally duplicated with
    // sqlite-operations/src/lib/step-role-queries.ts. Keep both in sync.
    const querySupportingRolePaths = (stepPath: string) =>
      Effect.gen(function* () {
        const results = yield* db
          .select({ path: schema.role.path })
          .from(schema.stepSupportingRole)
          .innerJoin(
            schema.role,
            eq(schema.stepSupportingRole.roleId, schema.role.id),
          )
          .innerJoin(
            schema.step,
            eq(schema.stepSupportingRole.stepId, schema.step.id),
          )
          .where(
            and(
              eq(schema.step.path, stepPath),
              eq(schema.stepSupportingRole._deleted, false),
              eq(schema.role._deleted, false),
            ),
          )
          .orderBy(asc(schema.stepSupportingRole.createdAt))

        return results.map((r) => r.path)
      })

    const emptyResult = {
      rolePath: null,
      supportingRolePaths: [],
      startsProcess: false,
      embedded: false,
    } as const

    return {
      queryRolePathsByStepPath: (stepPath: string) =>
        Effect.gen(function* () {
          // Query step with its role and startsProcess info
          const stepInfo = yield* db
            .select({
              rolePath: schema.role.path,
              canStartProcess: schema.stepItsCanStartProcess.canStartProcess,
              embedded: schema.step.embedded,
            })
            .from(schema.step)
            .leftJoin(schema.role, eq(schema.step.roleId, schema.role.id))
            .innerJoin(
              schema.stepItsCanStartProcess,
              eq(schema.step.id, schema.stepItsCanStartProcess.id),
            )
            .where(
              and(
                eq(schema.step.path, stepPath),
                eq(schema.step._deleted, false),
                or(isNull(schema.role.id), eq(schema.role._deleted, false)),
              ),
            )
            .limit(1)

          const firstStep = stepInfo[0]
          if (!firstStep) {
            return { ...emptyResult }
          }

          const supportingRolePaths = yield* querySupportingRolePaths(stepPath)

          return {
            rolePath: firstStep.rolePath,
            supportingRolePaths,
            startsProcess: firstStep.canStartProcess,
            embedded: firstStep.embedded,
          }
        }),

      queryRolePathsByStepPaths: (stepPaths?: string[]) =>
        Effect.gen(function* () {
          if (stepPaths?.length === 0) {
            return new Map<string, StepRoleInfo>()
          }

          const supportingRole = alias(schema.role, "supporting_role")
          const rows = yield* db
            .select({
              stepPath: schema.step.path,
              rolePath: schema.role.path,
              roleDeleted: schema.role._deleted,
              supportingRolePath: supportingRole.path,
              canStartProcess: schema.stepItsCanStartProcess.canStartProcess,
              embedded: schema.step.embedded,
            })
            .from(schema.step)
            .leftJoin(schema.role, eq(schema.step.roleId, schema.role.id))
            .innerJoin(
              schema.stepItsCanStartProcess,
              eq(schema.step.id, schema.stepItsCanStartProcess.id),
            )
            .leftJoin(
              schema.stepSupportingRole,
              and(
                eq(schema.stepSupportingRole.stepId, schema.step.id),
                eq(schema.stepSupportingRole._deleted, false),
              ),
            )
            .leftJoin(
              supportingRole,
              and(
                eq(schema.stepSupportingRole.roleId, supportingRole.id),
                eq(supportingRole._deleted, false),
              ),
            )
            .where(
              and(
                eq(schema.step._deleted, false),
                stepPaths && inArray(schema.step.path, stepPaths),
              ),
            )
            .orderBy(asc(schema.stepSupportingRole.createdAt))

          const rolesByPath = new Map<
            string,
            StepRoleInfo & { supportingRolePaths: string[] }
          >()
          for (const row of rows) {
            const roleInfo = rolesByPath.get(row.stepPath) ?? {
              ...(row.roleDeleted
                ? emptyResult
                : {
                    rolePath: row.rolePath,
                    startsProcess: row.canStartProcess,
                    embedded: row.embedded,
                  }),
              supportingRolePaths: [],
            }
            if (!row.roleDeleted && row.supportingRolePath !== null)
              roleInfo.supportingRolePaths.push(row.supportingRolePath)
            rolesByPath.set(row.stepPath, roleInfo)
          }
          if (stepPaths === undefined) return rolesByPath
          return new Map<string, StepRoleInfo>(
            stepPaths.map((path) => [
              path,
              rolesByPath.get(path) ?? emptyResult,
            ]),
          )
        }),

      queryRoleIdByPath: (rolePath: string) =>
        Effect.gen(function* () {
          const results = yield* db
            .select({ id: schema.role.id })
            .from(schema.role)
            .where(
              and(
                eq(schema.role.path, rolePath),
                eq(schema.role._deleted, false),
              ),
            )
            .limit(1)
          return results[0]?.id
        }),
    }
  }),
)
