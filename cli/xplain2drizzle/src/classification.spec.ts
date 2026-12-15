import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { getColumns, getTableName, isTable } from "drizzle-orm"
import { Effect } from "effect"
import { parse } from "@pf/xplain-ddl"
import * as postgres from "./generator.postgres.js"
import * as sqlite from "./generator.sqlite.js"
import { expect, it } from "bun:test"

const fixture = `base email (A320).
base secret verifier (A64).
base name (A128).
base active (B).
base state (J).
base item data (J).
base audit details (J).
type provider user = email, name, secret verifier.
type external participant = email, backup_email, active.
type process = name, owner_provider user.
type process state = process, state.
type to do = process state, item data.
type audit event = audit details.
classify base name as "Name".
classify base active as "Active".
classify base email as "Email".
classify base secret verifier as "Credential".
classify provider user its name as "PersonName".
classify process its name as "ProcessName".
classify process state its state as "ProcessState".
classify to do its item data as "StepItemData".
classify audit event its audit details as "AuditDetails".`

for (const [dialect, generator] of Object.entries({ sqlite, postgres })) {
  it(`resolves classifications against generated ${dialect} tables without changing DDL`, async () => {
    // Load generated modules beside the dialect's runtime dependencies.
    const dir = await mkdtemp(
      join(import.meta.dir, `../../../packages/drizzle-${dialect}/.fixture-`),
    )
    const build = async (source: string, file: string) => {
      const program = await Effect.runPromise(parse(source))
      const schema = await Effect.runPromise(
        generator.generateDrizzleSchema(program, "test.ddl", "test_"),
      )
      const triggers = generator.generateTriggerSQL(
        program,
        "test.ddl",
        "test_",
      )
      const path = join(dir, file)
      await Bun.write(path, schema)
      const generated = await import(path)
      const fields = isTable(generated.fieldClassifications)
        ? generated.$fieldClassifications
        : generated.fieldClassifications
      const tables = Object.values(generated).filter(isTable)
      expect(Object.keys(fields).sort()).toEqual(
        tables.map(getTableName).sort(),
      )
      for (const table of tables) {
        const columns = Object.values(getColumns(table)).map(
          (column) => column.name,
        )
        expect(Object.keys(fields[getTableName(table)]).sort()).toEqual(
          columns.sort(),
        )
      }
      return { fields, schema, triggers }
    }
    try {
      const { fields, schema, triggers } = await build(fixture, "before.ts")
      expect(fields.test_provider_user).toMatchObject({
        id: { classification: "RecordId" },
        name: { classification: "PersonName" },
        email: { kind: "scalar", classification: "Email" },
        secret_verifier: { classification: "Credential" },
        created_at: { classification: "CreatedAt" },
        updated_at: { classification: "UpdatedAt" },
        created_by: { classification: "CreatedBy" },
        updated_by: { classification: "UpdatedBy" },
        _deleted: { classification: "SoftDelete" },
      })
      expect(fields.test_external_participant).toMatchObject({
        email: { classification: "Email" },
        backup_email: { classification: "Email" },
      })
      expect(fields.test_process).toMatchObject({
        name: { classification: "ProcessName" },
        owner_provider_user: {
          kind: "reference",
          classification: "ReferenceKey",
          table: "test_provider_user",
        },
      })
      expect(fields.test_process_state.process_id.table).toBe("test_process")
      expect(fields.test_process_state.state).toEqual({
        kind: "structured",
        classification: "ProcessState",
      })
      expect(fields.test_to_do.item_data).toEqual({
        kind: "structured",
        classification: "StepItemData",
      })
      expect(fields.test_audit_event.audit_details).toEqual({
        kind: "structured",
        classification: "AuditDetails",
      })

      const edited = await build(
        fixture.replace("PersonName", "DisplayName"),
        "after.ts",
      )
      expect(edited.fields.test_provider_user.name.classification).toBe(
        "DisplayName",
      )
      expect(edited.schema).toBe(schema.replace("PersonName", "DisplayName"))
      expect(edited.triggers).toBe(triggers)

      const collision = await build(
        `${fixture}
type platform fields = active.
type field classifications = name.`,
        "collision.ts",
      )
      expect(collision.fields.test_platform_fields.active.classification).toBe(
        "Active",
      )
      expect(
        collision.fields.test_field_classifications.name.classification,
      ).toBe("Name")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
