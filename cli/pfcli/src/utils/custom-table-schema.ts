import { join } from "node:path"
import { readMigrationFiles } from "drizzle-orm/migrator"
import { physicalTableColumns } from "@pf/drizzle-sqlite/system-masking"
import { FormPolicyError } from "@pf/process"
import { Database } from "bun:sqlite"

// Inventory the migrated tables and indexes independently of the authored declarations.
export const customTableSchema = (root: string, systemFolder: string) => {
  const db = new Database(":memory:")
  try {
    const migrate = (migrationsFolder: string) => {
      for (const migration of readMigrationFiles({ migrationsFolder })) {
        for (const sql of migration.sql) if (sql.trim()) db.exec(sql)
      }
    }
    // Match runMigrate's order without treating platform tables as custom.
    migrate(systemFolder)
    const systemTables = new Set(
      db
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_schema WHERE type = 'table'",
        )
        .all()
        .map((row) => row.name),
    )
    migrate(join(root, "drizzle"))
    const physicalColumns = physicalTableColumns(db).filter(
      (c) => !systemTables.has(c.tableName),
    )
    const custom = new Set(physicalColumns.map((c) => c.tableName))
    // Pin final table and index definitions, never migration DML or triggers.
    const physicalDefinitions = db
      .query<{ tbl_name: string; sql: string }, []>(
        "SELECT tbl_name,sql FROM sqlite_schema WHERE type IN ('table','index') AND sql IS NOT NULL ORDER BY type DESC,name",
      )
      .all()
      .filter((row) => custom.has(row.tbl_name))
      .map((row) => row.sql)
    return { physicalColumns, physicalDefinitions }
  } catch {
    throw new FormPolicyError(
      "Cannot inspect custom tables. Check the organisation SQLite migrations.",
    )
  } finally {
    db.close()
  }
}
