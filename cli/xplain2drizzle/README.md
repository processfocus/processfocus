# xplain2drizzle

Converts Xplain DDL into Drizzle ORM schemas for PostgreSQL or SQLite.

## Usage

From the workspace root:

```bash
bun cli/xplain2drizzle/src/main.ts schema.ddl src/db/schema.ts --database postgres
bun cli/xplain2drizzle/src/main.ts schema.ddl src/db/schema.ts --database sqlite --prefix pf_
```

The generator writes the schema to the supplied path and `triggers.sql` beside
it. Without an output path, it displays the schema in the terminal.

Generated tables include the platform's audit and soft-delete fields. The
optional prefix namespaces SQL objects when sharing a database.

For case-insensitive text, PostgreSQL needs the `citext` extension; SQLite uses
ASCII-only `NOCASE` collation. Review the generated schema and trigger SQL as
part of preparing database migrations.

## Field classifications

Both generated modules export `fieldClassifications`, keyed by physical table
and column names. If a table already exports `fieldClassifications`, the metadata
is exported as `$fieldClassifications` instead. For example, with `--prefix=pf_`,
`fieldClassifications.pf_provider_user.email.classification` is `"Email"`.
IDs, references (including the target table), audit columns and soft-delete
markers have platform defaults. Unclassified ordinary columns are omitted.

`kind` distinguishes scalar, reference and structured values. `ProcessState`,
`StepItemData` and `AuditDetails` identify payloads requiring interpretation.
Classification describes meaning only; it never permits copying a payload or
selects a masking strategy.
