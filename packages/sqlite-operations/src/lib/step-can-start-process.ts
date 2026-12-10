import { and, eq, notExists, sql } from "drizzle-orm"
import * as schema from "@pf/drizzle-sqlite"
import type { TypedSqliteDrizzle } from "@pf/service-drizzle-sqlite"

// Match pf_step_its_can_start_process without materializing it on Turso.
export const stepCanStartProcess = (db: TypedSqliteDrizzle["Service"]) =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(schema.flow)
      .where(
        and(
          eq(schema.flow.targetStepId, schema.step.id),
          eq(schema.flow._deleted, sql`0`),
        ),
      ),
  ).mapWith(Boolean)
