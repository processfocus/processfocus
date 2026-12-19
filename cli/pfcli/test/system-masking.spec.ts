import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { readMigrationSets } from "@pf/drizzle-sqlite/migrations-path"
import {
  SYSTEM_MASKING_EXTENSION,
  buildSystemMaskingPolicy,
  prepareSystemDatabase,
} from "@pf/drizzle-sqlite/system-masking"
import { runMigrate } from "../src/commands/migrate"
import { runWithNodeContext } from "./test-helpers"
import { Database } from "bun:sqlite"
import { afterEach, expect, it } from "bun:test"

const roots: string[] = []
afterEach(() => {
  for (const dir of roots.splice(0))
    rmSync(dir, { recursive: true, force: true })
})

const fixture = async (withOrg = false) => {
  const orgRoot = mkdtempSync(join(tmpdir(), "system-mask-"))
  roots.push(orgRoot)
  if (withOrg) {
    const folder = join(orgRoot, "drizzle", "20261214120000_empty")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(orgRoot, "drizzle.config.ts"), "")
    writeFileSync(join(folder, "migration.sql"), "SELECT 1;")
  }
  const snapshot = join(orgRoot, "snapshot.sqlite")
  await runWithNodeContext(runMigrate(orgRoot, { databasePath: snapshot }))
  using db = new Database(snapshot)
  db.exec(`
    INSERT INTO pf_org_unit(id,name,org_unit_level,path,created_by) VALUES
      ('one','Main','root','/','PRIVATE-actor'),('two','West','branch','/west','SYSTEM');
    INSERT INTO pf_process(id,name,path,org_unit_id,purpose,updated_by,_deleted) VALUES
      ('p','Review','/west/review','two','PRIVATE-purpose','PRIVATE-editor',0),
      ('old','PRIVATE-deleted','/old','one','old','SYSTEM',1);
    INSERT INTO pf_step(id,name,path,purpose,process_id) VALUES ('s','Check','/west/review/check','Check','p');
    INSERT INTO pf_external_participant(id,email) VALUES ('xp','PRIVATE-mail@example.com');
    INSERT INTO pf_job_queue(id,queue,job_payload) VALUES ('j','send','"PRIVATE-dispatch"');
    INSERT INTO pf_oauth_storage(id,oauth_key,key_kind,key_value) VALUES ('k','key','session','"PRIVATE-credential"');
    INSERT INTO pf_audit_event(id,audit_kind,occurred_at,audit_details) VALUES ('a','login',1,'"PRIVATE-audit"');
  `)
  const orgBundleSha256 = "a".repeat(64)
  const policy = buildSystemMaskingPolicy(orgBundleSha256, orgRoot)
  return {
    snapshot,
    orgRoot,
    orgBundleSha256,
    extensions: { [SYSTEM_MASKING_EXTENSION]: policy },
  }
}

it("opens a standalone model with its original links, journals and no discarded bytes", async () => {
  const input = await fixture(true)
  using original = new Database(input.snapshot)
  original.exec("UPDATE __drizzle_migrations_org SET id=17")
  original.exec(`INSERT INTO pf_user(id,provider,sub) VALUES
    ('PRIVATE-one','PRIVATE-issuer-a','PRIVATE-shared'),
    ('PRIVATE-two','PRIVATE-issuer-b','PRIVATE-shared')`)
  expect(readFileSync(input.snapshot).includes("PRIVATE-")).toBe(true)
  const file = join(input.orgRoot, "prepared.sqlite")
  writeFileSync(
    file,
    Effect.runSync(prepareSystemDatabase(JSON.parse(JSON.stringify(input)))),
  )
  expect(readFileSync(file).includes("PRIVATE-")).toBe(false)
  using db = new Database(file, { readonly: true })
  expect(
    db
      .query("SELECT DISTINCT provider,sub FROM pf_user WHERE _deleted=0")
      .values(),
  ).toHaveLength(2)
  expect(
    db
      .query(`SELECT u.name,p.name,s.name,p.updated_by FROM pf_step s
    JOIN pf_process p ON p.id=s.process_id JOIN pf_org_unit u ON u.id=p.org_unit_id`)
      .values(),
  ).toEqual([
    ["West", "Review", "Check", expect.stringMatching(/^[a-f0-9]{32}$/)],
  ])
  using another = Database.deserialize(
    Effect.runSync(prepareSystemDatabase(input)),
  )
  const address = "SELECT email FROM pf_external_participant"
  const first = db.query(address).values()
  expect(first).toEqual([[expect.stringMatching(/@example\.invalid$/)]])
  expect(another.query(address).values()).not.toEqual(first)
  expect(db.query("SELECT id FROM pf_process").values()).toEqual([["p"]])
  expect(db.query("SELECT count(*) FROM pf_job_queue").values()).toEqual([[0]])
  expect(
    db.query("SELECT id,name FROM __drizzle_migrations_org").values(),
  ).toEqual([[17, "20261214120000_empty"]])
  expect(db.query("PRAGMA integrity_check").values()).toEqual([["ok"]])
  expect(db.query("PRAGMA foreign_key_check").values()).toEqual([])
})

// Reprint the migrated table without disturbing its indexes or triggers.
const rewrittenFixture = async (
  rewrite: (named: string, original: string) => string,
) => {
  const input = await fixture()
  using db = new Database(input.snapshot)
  // The local migration driver may already have omitted the FK names.
  using original = new Database()
  for (const migration of readMigrationSets(null).system)
    original.exec(migration.sql.join("\n"))
  const { sql } = original
    .query<{ sql: string }, []>(
      "SELECT sql FROM sqlite_schema WHERE name='pf_process_state'",
    )
    .get()!
  const named = sql
    .replaceAll("`", "")
    .replace('"pf_process_state"', "pf_process_state")
    .replace('"single_starter_check"', "single_starter_check")
    .replaceAll(/DEFAULT (.+?) NOT NULL/g, "NOT NULL DEFAULT $1")
  const dependents = db
    .query<{ sql: string }, []>(
      "SELECT sql FROM sqlite_schema WHERE tbl_name='pf_process_state' AND type IN ('index','trigger') AND sql IS NOT NULL",
    )
    .all()
  db.exec("DROP TABLE pf_process_state")
  db.exec(rewrite(named, sql))
  for (const row of dependents) db.exec(row.sql)
  return input
}

it.each(["original", "named", "unnamed"])(
  "prepares a masked database with the %s process state definition",
  async (variant) => {
    const input = await rewrittenFixture((named, original) => {
      if (variant === "original") return original
      if (variant === "named") return named
      return named.replaceAll(/CONSTRAINT \w+ FOREIGN KEY/g, "FOREIGN KEY")
    })
    const bytes = Effect.runSync(prepareSystemDatabase(input))
    expect(bytes.includes("PRIVATE-")).toBe(false)
    using db = Database.deserialize(bytes)
    expect(db.query("PRAGMA integrity_check").values()).toEqual([["ok"]])
    expect(db.query("PRAGMA foreign_key_check").values()).toEqual([])
    expect(db.query("SELECT id FROM pf_process").values()).toEqual([["p"]])
  },
)

it.each([
  ["REFERENCES pf_process(id)", "REFERENCES pf_step(id)"],
  [
    "pf_process_state_process_id_pf_process_id_fk",
    "pf_process_state_unexpected_fk",
  ],
  ["CONSTRAINT pf_process_state_process_id_pf_process_id_fk ", ""],
])("rejects a rewritten table with altered %s", async (before, after) => {
  const input = await rewrittenFixture((named) => named.replace(before, after))
  const error = Effect.runSync(Effect.flip(prepareSystemDatabase(input)))
  expect(error.reason).toBe("Snapshot schema mismatch")
})

it("rejects unrelated schema drift alongside a named Turso rewrite", async () => {
  const input = await rewrittenFixture((named) => named)
  using db = new Database(input.snapshot)
  db.exec("ALTER TABLE pf_process ADD COLUMN unclassified TEXT")
  const error = Effect.runSync(Effect.flip(prepareSystemDatabase(input)))
  expect(error.reason).toBe("Snapshot schema mismatch")
})

it("preserves same-process flows and phases and rejects cross-process links with valid foreign keys", async () => {
  const input = await fixture()
  using db = new Database(input.snapshot)
  db.exec(`
    INSERT INTO pf_process(id,name,path,org_unit_id,purpose) VALUES ('q','Other','/other','one','Other');
    INSERT INTO pf_step(id,name,path,purpose,process_id) VALUES ('t','Finish','/west/review/finish','Finish','p');
    INSERT INTO pf_flow(id,flow_key,source_step,target_step) VALUES ('f','finish','s','t');
    INSERT INTO pf_phase(id,name,path,process_id,phase_order) VALUES ('ph','Review','/west/review/phase','p',1);
    UPDATE pf_step SET phase_id='ph', form_fields=2 WHERE id='s';
  `)
  using prepared = Database.deserialize(
    Effect.runSync(prepareSystemDatabase(input)),
  )
  expect(
    prepared.query("SELECT source_step,target_step FROM pf_flow").values(),
  ).toEqual([["s", "t"]])
  expect(
    prepared
      .query("SELECT phase_id,form_fields FROM pf_step WHERE id='s'")
      .values(),
  ).toEqual([["ph", 2]])

  db.exec("UPDATE pf_step SET process_id='q' WHERE id='t'")
  expect(db.query("PRAGMA foreign_key_check").values()).toEqual([])
  expect(() => Effect.runSync(prepareSystemDatabase(input))).toThrow(
    "System database preparation failed",
  )

  db.exec(
    "UPDATE pf_step SET process_id='p' WHERE id='t'; UPDATE pf_phase SET process_id='q'",
  )
  expect(db.query("PRAGMA foreign_key_check").values()).toEqual([])
  expect(() => Effect.runSync(prepareSystemDatabase(input))).toThrow(
    "System database preparation failed",
  )
})

it("refuses a weaker organisation policy even with current migrations", async () => {
  const input = await fixture()
  const policy = input.extensions[SYSTEM_MASKING_EXTENSION]
  const field = policy.rules
    .find((rule) => rule.table === "pf_provider_user")!
    .fields.find((field) => field.name === "email")!
  expect(field).toMatchObject({ classification: "Email", strategy: "email" })
  field.strategy = "keep"
  const error = Effect.runSync(Effect.flip(prepareSystemDatabase(input)))
  expect(error.reason).toBe("System policy mismatch")
})

it("keeps unexpected driver errors and snapshot paths out of diagnostics", async () => {
  const input = await fixture()
  const snapshot = join(input.orgRoot, "PRIVATE-missing.sqlite")
  const error = Effect.runSync(
    Effect.flip(prepareSystemDatabase({ ...input, snapshot })),
  )
  expect(error.reason).toBe("Unexpected preparation failure")
  expect(JSON.stringify(error)).not.toContain("PRIVATE-")
})

it.each([
  "DROP TABLE pf_secret_generation_ancestor",
  "DROP VIEW pf_process_its_start_step",
  "DROP TRIGGER pf_org_unit_updated_at_trigger",
  `DROP TRIGGER pf_org_unit_updated_at_trigger;
   CREATE TRIGGER pf_org_unit_updated_at_trigger AFTER UPDATE ON "pf_org_unit"
   FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at BEGIN
     UPDATE "pf_org_unit" SET updated_at = julianday('n ow') WHERE id = NEW.id;
   END`,
  "ALTER TABLE pf_process ADD COLUMN unclassified TEXT",
  "ALTER TABLE pf_process_state ADD COLUMN unclassified TEXT",
  "CREATE TABLE unexpected(data TEXT)",
  "UPDATE __drizzle_migrations_pf SET hash='PRIVATE-stale'",
  "DELETE FROM __drizzle_migrations_org",
  "UPDATE pf_step SET form_fields='PRIVATE-secret'",
  "UPDATE pf_org_unit SET _deleted=1 WHERE id='two'",
  "INSERT INTO pf_process_state(id,process_id,start_step,state) VALUES ('st','p','s','PRIVATE-state')",
])("fails without a file or source diagnostics: %s", async (sql) => {
  const input = await fixture(true)
  using db = new Database(input.snapshot)
  db.exec(sql)
  const result = Effect.runSync(Effect.flip(prepareSystemDatabase(input)))
  expect(result.message).toBe("System database preparation failed")
  expect(JSON.stringify(result)).not.toContain("PRIVATE-")
})
