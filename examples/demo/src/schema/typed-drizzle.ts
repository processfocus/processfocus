import { defineRelations } from "drizzle-orm"
import type { SqliteRemoteDatabase } from "drizzle-orm/sqlite-proxy"
import { Context, Layer } from "effect"
import * as systemSchema from "@pf/drizzle-sqlite"
import { makeSqliteDrizzle } from "@pf/service-drizzle-sqlite"
import * as customSchema from "./schema"

/**
 * Combined schema merging system tables with demo-specific custom tables.
 */
const relations = {
  ...defineRelations({ ...systemSchema, ...customSchema }),
  ...systemSchema.schemaRelations,
}

/**
 * Tag for typed Drizzle ORM database service with combined schema.
 *
 * This service provides access to both system tables (from @pf/drizzle-sqlite)
 * and demo-specific custom tables (purchase_order, etc.).
 *
 * @example
 * ```typescript
 * const db = yield* TypedDemoDrizzle
 * // Access system tables
 * const employees = yield* db.query.employee.findMany()
 * // Access custom tables
 * const purchaseOrders = yield* db.query.purchaseOrder.findMany()
 * ```
 */
export class TypedDemoDrizzle extends Context.Service<
  TypedDemoDrizzle,
  SqliteRemoteDatabase<unknown, typeof relations>
>()("@pf/demo/TypedDemoDrizzle") {}

/**
 * Layer that provides the TypedDemoDrizzle service.
 *
 * Creates a Drizzle instance with combined system + custom schema.
 * Requires a SQL client layer to be provided.
 */
export const TypedDemoDrizzleLayer = Layer.effect(
  TypedDemoDrizzle,
  makeSqliteDrizzle({ relations }),
)
