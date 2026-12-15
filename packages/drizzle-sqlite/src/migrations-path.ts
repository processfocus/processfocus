import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import { type MigrationMeta, readMigrationFiles } from "drizzle-orm/migrator"

/**
 * Absolute path to the system migrations folder (`drizzle/`).
 * Resolved relative to this source file so it survives bundling
 * as long as `@pf/drizzle-sqlite` imports are resolved by the bundler.
 */
export const SYSTEM_MIGRATIONS_FOLDER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../drizzle",
)

export const migrationTableSql = (
  table: string,
): string => `CREATE TABLE IF NOT EXISTS ${table} (
			id INTEGER PRIMARY KEY,
			hash text NOT NULL,
			created_at numeric,
			name text,
			applied_at TEXT
		)`

export type MigrationIdentity = Pick<
  MigrationMeta,
  "name" | "hash" | "folderMillis"
>
const migrationDigest = (files: readonly MigrationIdentity[]): string => {
  const migrations = files.map(({ name, hash }) => [name, hash])
  return createHash("sha256").update(JSON.stringify(migrations)).digest("hex")
}

export const readMigrationSets = (
  orgRoot: string | readonly MigrationIdentity[] | null,
  systemFolder = SYSTEM_MIGRATIONS_FOLDER,
): {
  system: MigrationMeta[]
  organisation: readonly MigrationIdentity[] | null
  digests: { system: string; organisation: string | null }
} => {
  const system = readMigrationFiles({ migrationsFolder: systemFolder })
  // A private worker receives only deployment journal identities, never
  // organisation migration files or an organisation-supplied path.
  const migrationsFolder =
    typeof orgRoot === "string" ? path.join(orgRoot, "drizzle") : ""
  // Match pfcli migrate-custom, including projects before their first migration.
  const organisation =
    typeof orgRoot !== "string"
      ? orgRoot
      : existsSync(path.join(orgRoot, "drizzle.config.ts")) &&
          existsSync(migrationsFolder)
        ? readMigrationFiles({ migrationsFolder })
        : null
  return {
    system,
    organisation,
    digests: {
      system: migrationDigest(system),
      organisation: organisation && migrationDigest(organisation),
    },
  }
}

export const migrationSetDigests = (
  orgRoot: string,
  systemFolder = SYSTEM_MIGRATIONS_FOLDER,
): { readonly system: string; readonly organisation: string | null } =>
  readMigrationSets(orgRoot, systemFolder).digests
