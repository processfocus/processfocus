import { isDeepStrictEqual } from "node:util"
import { Data, Effect } from "effect"
import { readFormMaskingPolicy } from "@pf/process"
import { WriterEvidenceError, exportMasks } from "./execution-masking"
import { fieldClassifications } from "./lib/db-schema"
import {
  type MigrationIdentity,
  migrationTableSql,
  readMigrationSets,
} from "./migrations-path"
import { Database } from "bun:sqlite"

export const WRITER_EVIDENCE_REQUIRED =
  "Missing or conflicting System Step writer evidence"
export const SYSTEM_MASKING_EXTENSION = "processfocus/system-masking-policy"

export const physicalTableColumns = (db: Database) =>
  db
    .query<
      {
        tableName: string
        name: string
        type: string
        hidden: number
        nullable: number
      },
      []
    >(
      `SELECT t.name AS tableName, c.name, c.hidden, lower(c.type) AS type,
        NOT (c."notnull" OR (c.pk AND lower(c.type) = 'integer' AND
          NOT EXISTS (SELECT 1 FROM pragma_index_list(t.name) WHERE origin = 'pk'))) AS nullable
       FROM sqlite_schema t JOIN pragma_table_xinfo(t.name) c
       WHERE t.type = 'table' AND t.name NOT GLOB 'sqlite_*'`,
    )
    .all()
    .map((column) => ({ ...column, nullable: Boolean(column.nullable) }))

const tables = {
  pf_audit_event: "exclude",
  pf_org_unit: "model",
  pf_process: "model",
  pf_process_visibility: "exclude",
  pf_role: "model",
  pf_phase: "model",
  pf_role_responsibility: "model",
  pf_step: "model",
  pf_step_supporting_role: "model",
  pf_flow: "model",
  pf_external_participant: "history",
  pf_process_state: "history",
  pf_process_execution: "history",
  pf_to_do: "history",
  pf_public_completion_invitation_attempt: "exclude",
  pf_scheduled_flow: "exclude",
  pf_task_deadline: "exclude",
  pf_user: "history",
  pf_passkey_credential: "exclude",
  pf_provider_user: "history",
  pf_delegation: "exclude",
  pf_secret_generation: "exclude",
  pf_delegation_history: "exclude",
  pf_provider_user_role: "exclude",
  pf_user_settings: "exclude",
  pf_permitted_role: "exclude",
  pf_permitted_client_role: "exclude",
  pf_invitation: "exclude",
  pf_registration_session: "exclude",
  pf_invitation_role: "exclude",
  pf_oauth_storage: "exclude",
  pf_oauth_provider: "exclude",
  pf_oauth_client: "exclude",
  pf_trigger_start_attempt: "exclude",
  pf_job_queue: "exclude",
  pf_completed_job: "exclude",
  pf_not_started_job: "exclude",
  pf_queue_job_lifecycle: "exclude",
  pf_weekly_schedule: "exclude",
  pf_calendar_period: "exclude",
  pf_date_exception: "exclude",
  pf_holiday_instance: "exclude",
  pf_document_store: "exclude",
  pf_file: "exclude",
  pf_step_document_store: "exclude",
  pf_secret_generation_ancestor: "exclude",
} as const satisfies Record<
  keyof typeof fieldClassifications | "pf_secret_generation_ancestor",
  "model" | "exclude" | "history"
>

type Field = { classification: string; kind: string; table?: string }
const metadata: Record<string, Record<string, Field>> = fieldClassifications

type FieldStrategy =
  | "keep"
  | "actor"
  | "live-only"
  | "redact"
  | "null"
  | "state"
  | "item"
  | "exclude"
  | "email"
  | "name"
  | "subject"

const strategies = new Map<string, FieldStrategy>(
  Object.entries({
    RecordId: "keep",
    ReferenceKey: "keep",
    OrganisationName: "keep",
    ProcessName: "keep",
    PhaseName: "keep",
    StepName: "keep",
    RoleName: "keep",
    DeadlineName: "keep",
    ModelKey: "keep",
    ModelPath: "keep",
    ModelCategory: "keep",
    ModelSetting: "keep",
    ModelOrder: "keep",
    CreatedAt: "keep",
    UpdatedAt: "keep",
    CreatedBy: "actor",
    UpdatedBy: "actor",
    SoftDelete: "live-only",
    FreeText: "redact",
    ErrorTags: "null",
    ProcessState: "state",
    StepItemData: "item",
    Credential: "exclude",
    Email: "email",
    PersonName: "name",
    AuditDetails: "exclude",
  } satisfies Record<string, FieldStrategy>),
)

// Runtime fields without generated classifications require an explicit
// disposition. In particular no dispatch IDs or failure text
// are copied into the diagnostic database.
const historyFields: Record<string, Record<string, FieldStrategy>> = {
  pf_process_state: { state_writers: "null" },
  pf_user: { provider: "redact", sub: "subject" },
  pf_provider_user: {
    first_name: "name",
    last_name: "name",
    picture: "redact",
    locale: "redact",
  },
  pf_process_execution: {
    finished_at: "keep",
    business_duration: "keep",
    abandoned_at: "keep",
    without_waiting: "keep",
    abandoned_reason: "null",
    not_started_reason: "null",
    restart_attempt_id: "null",
  },
  pf_to_do: {
    business_duration: "keep",
    sla_target_at: "keep",
    sla_warning_at: "keep",
    correction_required_at: "keep",
    interrupted_at: "keep",
    failure_reason: "null",
    correction_failure_reason: "null",
    correction_invitation_attempt_id: "null",
    barrier_scheduled_flow_id: "null",
    not_started_reason: "null",
    external_write_attempt_id: "null",
    restart_attempt_id: "null",
    completion_fingerprint: "null",
  },
}
const identityTables = new Set([
  "pf_user",
  "pf_external_participant",
  "pf_provider_user",
])
type Sets = ReturnType<typeof readMigrationSets>
const journals = (sets: Sets): [string, readonly MigrationIdentity[]][] => {
  const result: [string, readonly MigrationIdentity[]][] = [
    ["__drizzle_migrations_pf", sets.system],
  ]
  if (sets.organisation)
    result.push(["__drizzle_migrations_org", sets.organisation])
  return result
}

// Only platform-authored checks may supply a diagnostic. Never include snapshot values.
class PreparationCheckError extends Error {}

function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw new PreparationCheckError(message)
}

// Only platform migrations run here. The worker receives organisation journal
// identities and the final table/index schema, never migration scripts.
const compile = (db: Database, sets: Sets, orgBundleSha256: string) => {
  check(/^[a-f0-9]{64}$/.test(orgBundleSha256), "Invalid bundle digest")
  db.exec("PRAGMA foreign_keys=OFF")
  for (const migration of sets.system) db.exec(migration.sql.join("\n"))
  const names = db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_schema WHERE type='table'",
    )
    .all()
  check(
    isDeepStrictEqual(
      names.map((row) => row.name).sort(),
      Object.keys(tables).sort(),
    ),
    "Unreviewed platform schema",
  )
  for (const [name] of journals(sets)) db.exec(migrationTableSql(`"${name}"`))
  const rules = Object.entries(tables).map(([table, action]) => {
    const columns = db
      .query<{ name: string }, []>(`PRAGMA table_xinfo("${table}")`)
      .all()
    const fields = columns.map(({ name }) => {
      const field = metadata[table]?.[name]
      if (action === "exclude") return { name, ...field, strategy: action }
      const domain = name === "id" ? table : field?.table
      const rule =
        domain && identityTables.has(domain)
          ? domain
          : action === "history" && name === "_deleted"
            ? "keep"
            : field
              ? strategies.get(field.classification)
              : historyFields[table]?.[name]
      check(
        rule !== undefined && rule !== "exclude",
        `Uncovered model field: ${table}.${name}`,
      )
      return { name, ...field, strategy: rule }
    })
    return { table, action, fields }
  })
  return {
    version: 1,
    // Bump when changing mandatory table actions or classification strategies.
    platformRevision: 3,
    orgBundleSha256,
    migrations: sets.digests,
    rules,
  }
}

export type SystemMaskingPolicy = ReturnType<typeof compile>

export const buildSystemMaskingPolicy = (
  orgBundleSha256: string,
  orgRoot: string,
  systemFolder?: string,
): SystemMaskingPolicy => {
  using db = new Database()
  return compile(db, readMigrationSets(orgRoot, systemFolder), orgBundleSha256)
}

// Turso reprints reviewed SQLite DDL with keyword case/spacing changes and
// expands LEFT JOIN. Compare tokens without rewriting quoted values or names.
const definition = (sql: string | null) => {
  if (sql === null) return null
  const tokens =
    sql.match(/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\w+|\S/g) ?? []
  return tokens
    .map((token) => (/^\w/.test(token) ? token.toLowerCase() : token))
    .filter(
      (token, index, all) =>
        !(
          token === "outer" &&
          all[index - 1] === "left" &&
          all[index + 1] === "join"
        ),
    )
}

const schema = (db: Database) =>
  db
    .query<
      { type: string; name: string; tbl_name: string; sql: string | null },
      []
    >("SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name")
    .all()
    .map(({ sql, ...object }) => ({ ...object, definition: definition(sql) }))

// After ADD COLUMN, Turso may retain all generated FK names or omit them
// all. Derive both spellings from trusted migrations only.
const matchesSchema = (source: Database, target: Database) => {
  const expected = schema(target)
  const actual = schema(source)
  if (isDeepStrictEqual(actual, expected)) return true
  const table = expected.find(
    (row) => row.type === "table" && row.name === "pf_process_state",
  )
  if (!table?.definition) return false
  const named = table.definition
    .join(" ")
    .replace('"pf_process_state"', "pf_process_state")
    .replace('"single_starter_check"', "single_starter_check")
    .replace(/`(\w+)`/g, "$1")
    .replace(/default ([^,]+?) not null ,/g, "not null default $1 ,")
  table.definition = named.split(" ")
  if (isDeepStrictEqual(actual, expected)) return true
  table.definition = named
    .replace(/constraint pf_process_state_\w+_fk foreign key/g, "foreign key")
    .split(" ")
  return isDeepStrictEqual(actual, expected)
}

const copyHistory = (
  source: Database,
  target: Database,
  name: string,
  migrations: readonly MigrationIdentity[],
) => {
  // The reviewed schema has no AUTOINCREMENT tables. Preserve the journals'
  // INTEGER PRIMARY KEY values (including gaps) to retain their next rowids.
  const select = `SELECT id,hash,created_at,name,applied_at FROM "${name}" ORDER BY id`
  const rows = source.query(select).values()
  check(rows.length === migrations.length, "Migration count mismatch")
  const insert = target.prepare(`INSERT INTO "${name}" VALUES (?,?,?,?,?)`)
  for (const [index, row] of rows.entries()) {
    const [id, hash, created, nameValue, applied] = row
    const migration = migrations[index]
    check(
      migration !== undefined &&
        hash === migration.hash &&
        created === migration.folderMillis &&
        nameValue === migration.name &&
        typeof id === "number" &&
        Number.isSafeInteger(id) &&
        (applied === null ||
          (typeof applied === "string" &&
            /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(applied))),
      "Incompatible migration history",
    )
    insert.run(...row)
  }
  check(
    isDeepStrictEqual(rows, target.query(select).values()),
    "Migration verification failed",
  )
}

type Rule = SystemMaskingPolicy["rules"][number]

const copyModel = (
  source: Database,
  target: Database,
  { table, fields, action }: Rule,
  masks: ReturnType<typeof exportMasks>,
  processes: ReadonlyMap<string, string>,
) => {
  const filter = action === "model" ? "WHERE _deleted=0" : "WHERE 1"
  // SQLite affinity alone permits text in INTEGER columns. Check the actual
  // storage classes against the reviewed target before copying live values.
  const invalidTypes = target
    .query<{ name: string; type: string }, []>(`PRAGMA table_xinfo("${table}")`)
    .all()
    .filter(({ name }) =>
      fields.some((field) => field.name === name && field.strategy === "keep"),
    )
    .map(({ name, type }) => {
      const storage = type.toLowerCase().replace(/\(\d+\)$/, "")
      check(
        ["integer", "real", "text"].includes(storage),
        "Unsupported model type",
      )
      return `typeof("${name}") NOT IN ('null', '${storage}')`
    })
  check(invalidTypes.length > 0, "Model table has no retained fields")
  check(
    !source
      .query(
        `SELECT 1 FROM "${table}" ${filter} AND (${invalidTypes.join(" OR ")}) LIMIT 1`,
      )
      .get(),
    "Unexpected model value type",
  )
  const columns = fields.map((field) => `"${field.name}"`).join(",")
  const rows = source
    .query(`SELECT ${columns} FROM "${table}" ${filter} ORDER BY id`)
    .values()
  const insert = target.prepare(
    `INSERT INTO "${table}" (${columns}) VALUES (${fields.map(() => "?").join(",")})`,
  )
  const writersIndex = fields.findIndex(
    (field) => field.name === "state_writers",
  )
  const processIndex = fields.findIndex((field) => field.name === "process_id")
  const flowIndex = fields.findIndex((field) => field.name === "flow_id")
  const itemOwner = source.query<
    { process_id: string; path: string },
    [string]
  >(
    "SELECT s.process_id,s.path FROM pf_flow f JOIN pf_step s ON s.id=f.target_step WHERE f.id=? AND f._deleted=0 AND s._deleted=0",
  )
  // JSON.parse silently selects the last writer for duplicate object keys.
  const ambiguous = source.query(
    "SELECT 1 FROM json_tree(?) GROUP BY parent,key HAVING count(*) > 1 LIMIT 1",
  )
  const providerIndex = fields.findIndex((field) => field.name === "provider")
  for (const row of rows) {
    insert.run(
      ...fields.map(({ strategy }, index) => {
        const value = row[index]
        check(value !== undefined, "Missing column")
        if (value === null || strategy === "null") return null
        if (strategy === "keep" || strategy === "live-only") return value
        if (strategy === "redact") return "[redacted]"
        if (typeof value !== "string")
          throw new PreparationCheckError("Invalid identity or state")
        switch (strategy) {
          case "actor":
            return masks.actor(value)
          case "name":
            return masks.name(value)
          case "email":
            return masks.email(value)
          case "subject": {
            // Subjects are unique only within their original provider.
            const provider = row[providerIndex]
            check(typeof provider === "string", "Invalid identity provider")
            return masks.token("subject", JSON.stringify([provider, value]))
          }
          case "item": {
            const owner = itemOwner.get(String(row[flowIndex]))
            const path = owner && processes.get(owner.process_id)
            if (!owner || !path)
              throw new PreparationCheckError("Unknown Todo owner")
            check(!ambiguous.get(value), "Ambiguous Todo item")
            return masks.item(value, path, owner.path)
          }
          case "state": {
            check(!ambiguous.get(value), "Ambiguous state writers")
            const path = processes.get(String(row[processIndex]))
            if (!path) throw new PreparationCheckError("Unknown process")
            const writers = row[writersIndex]
            if (
              writers !== null &&
              (typeof writers !== "string" || ambiguous.get(writers))
            )
              throw new WriterEvidenceError()
            return masks.state(value, path, writers)
          }
          default:
            if (identityTables.has(strategy))
              return masks.token(strategy, value)
            throw new PreparationCheckError("Unsupported field strategy")
        }
      }),
    )
  }
}

// All reviewed unique indexes are active during insertion. Independently
// check cardinality and original record-to-parent mappings after all writes.
const verifyModel = (
  source: Database,
  target: Database,
  { table, fields, action }: Rule,
  masks: ReturnType<typeof exportMasks>,
) => {
  const links = fields.filter(
    (field) =>
      field.kind === "reference" || field.classification === "RecordId",
  )
  const keys = links.map((field) => `"${field.name}"`).join(",")
  const select = `SELECT ${keys} FROM "${table}"`
  const expected = source
    .query(
      `${select} ${action === "model" ? "WHERE _deleted=0" : ""} ORDER BY id`,
    )
    .values()
  for (const row of expected) {
    for (const [index, field] of links.entries()) {
      const value = row[index]
      if (identityTables.has(field.strategy) && typeof value === "string")
        row[index] = masks.token(field.strategy, value)
    }
  }
  const actual = target.query(`${select} ORDER BY id`).values()
  if (identityTables.has(table))
    expected.sort(([a], [b]) => (a === b ? 0 : String(a) < String(b) ? -1 : 1))
  const unique = target
    .query<{ count: number }, []>(
      `SELECT count(DISTINCT id) AS count FROM "${table}"`,
    )
    .get()
  check(
    unique?.count === expected.length && actual.length === expected.length,
    "Model cardinality mismatch",
  )
  check(isDeepStrictEqual(expected, actual), "Model relationship mismatch")
}

export class PreparationError extends Data.TaggedError("PreparationError")<{
  message: string
  reason: string
}> {}

export type ExportMasks = Pick<
  ReturnType<typeof exportMasks>,
  "identifier" | "email" | "name"
>

type PreparationSource =
  | { readonly snapshot: string; readonly orgRoot: string }
  | {
      readonly snapshot: Database
      readonly organisationMigrations: readonly MigrationIdentity[] | null
    }

type PreparationInput = PreparationSource & {
  readonly orgBundleSha256: string
  readonly extensions: Readonly<Record<string, unknown>>
  readonly custom?:
    | {
        readonly tables: readonly string[]
        readonly definitions: readonly string[]
        copy(source: Database, target: Database, masks: ExportMasks): void
      }
    | undefined
}

const prepare = <A>(
  input: PreparationInput,
  path: string,
  finish: (target: Database) => A,
): Effect.Effect<A, PreparationError> =>
  Effect.try({
    try: () => {
      using target = new Database(path)
      // Commit the fresh file once, after all schema and row checks pass.
      target.exec("PRAGMA foreign_keys=OFF; BEGIN")
      const sets = readMigrationSets(
        "orgRoot" in input ? input.orgRoot : input.organisationMigrations,
      )
      const policy = compile(target, sets, input.orgBundleSha256)
      check(
        isDeepStrictEqual(policy, input.extensions[SYSTEM_MASKING_EXTENSION]),
        "System policy mismatch",
      )
      // The caller owns the replay handle for the whole verification scope.
      using owned =
        "orgRoot" in input
          ? new Database(input.snapshot, { readonly: true })
          : null
      const source = "orgRoot" in input ? owned : input.snapshot
      if (!source) throw new PreparationCheckError("Missing snapshot")
      source.exec("PRAGMA trusted_schema=OFF; BEGIN")
      target.exec("PRAGMA trusted_schema=OFF")
      for (const definition of input.custom?.definitions ?? []) {
        // Prepare one pinned schema statement only, never snapshot SQL.
        check(
          /^CREATE (?:TABLE|(?:UNIQUE )?INDEX) /i.test(definition),
          "Invalid custom definition",
        )
        target.prepare(definition).run()
      }
      if (input.custom) {
        const customNames = target
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'",
          )
          .all()
          .map((row) => row.name)
          .filter(
            (name) =>
              !Object.hasOwn(tables, name) &&
              !journals(sets).some(([journal]) => journal === name),
          )
        check(
          isDeepStrictEqual(
            customNames.sort(),
            [...input.custom.tables].sort(),
          ),
          "Custom table mismatch",
        )
      }
      check(matchesSchema(source, target), "Snapshot schema mismatch")
      for (const [name, migrations] of journals(sets))
        copyHistory(source, target, name, migrations)
      const masks = exportMasks(readFormMaskingPolicy(input, policy.migrations))
      const processes = new Map(
        source
          .query<{ id: string; path: string }, []>(
            "SELECT id,path FROM pf_process WHERE _deleted=0",
          )
          .all()
          .map((p) => [p.id, p.path]),
      )
      for (const rule of policy.rules) {
        if (rule.action !== "exclude")
          copyModel(source, target, rule, masks, processes)
      }
      input.custom?.copy(source, target, masks)
      // Check exclusions after all inserts so trigger-created rows are caught too.
      for (const rule of policy.rules) {
        if (rule.action !== "exclude") verifyModel(source, target, rule, masks)
        else
          check(
            !target.query(`SELECT 1 FROM "${rule.table}" LIMIT 1`).get(),
            "Excluded rows",
          )
      }
      check(
        !target
          .query(`SELECT 1 FROM pf_flow f
          JOIN pf_step s ON s.id = f.source_step
          JOIN pf_step t ON t.id = f.target_step
          WHERE s.process_id <> t.process_id LIMIT 1`)
          .get(),
        "Cross-process flow",
      )
      check(
        !target
          .query(`SELECT 1 FROM pf_step s
          JOIN pf_phase p ON p.id = s.phase_id
          WHERE s.process_id <> p.process_id LIMIT 1`)
          .get(),
        "Cross-process phase",
      )
      check(
        !target
          .query(`SELECT 1 FROM pf_process_state ps
        JOIN pf_step s ON s.id=ps.start_step
        WHERE ps.process_id <> s.process_id
        UNION ALL SELECT 1 FROM pf_to_do t
        JOIN pf_process_execution e ON e.id=t.process_execution_id
        JOIN pf_process_state ps ON ps.id=e.process_state_id
        JOIN pf_flow f ON f.id=t.flow_id JOIN pf_step s ON s.id=f.target_step
        WHERE ps.process_id <> s.process_id LIMIT 1`)
          .get(),
        "Cross-process execution",
      )
      check(
        isDeepStrictEqual(target.query("PRAGMA integrity_check").values(), [
          ["ok"],
        ]),
        "Integrity failure",
      )
      check(
        !target.query("PRAGMA foreign_key_check").get(),
        "Foreign key failure",
      )
      target.exec("COMMIT")
      return finish(target)
    },
    catch: (error) =>
      new PreparationError({
        message: "System database preparation failed",
        reason:
          error instanceof WriterEvidenceError
            ? WRITER_EVIDENCE_REQUIRED
            : error instanceof PreparationCheckError
              ? error.message
              : "Unexpected preparation failure",
      }),
  })

export const prepareSystemDatabase = (
  input: PreparationInput,
): Effect.Effect<Buffer, PreparationError> =>
  prepare(input, ":memory:", (target) => target.serialize())

export const prepareSystemDatabaseFile = (
  input: PreparationInput,
  path: string,
): Effect.Effect<void, PreparationError> =>
  prepare(input, path, () => undefined)
