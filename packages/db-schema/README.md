# Database schema

The shared persistence model for organisations, process definitions, executions,
and related runtime data.

The source is [`xplain/schema.ddl`](./xplain/schema.ddl). SQLite and PostgreSQL
Drizzle schemas are generated from it.

See [`@pf/xplain-ddl`](../xplain-ddl/README.md) for an introduction to the schema
language.

## Upgrade note: December 2026 system migration squash

Before upgrading an existing database, finish migrating it with the pre-squash
release. Its `__drizzle_migrations_pf` ledger must include
`20261209002226_passkey-user-index` for SQLite/Turso or
`20261206214505_lean_mac_gargan` for PostgreSQL. A fully migrated database
skips the baseline and keeps its existing history. An empty database installs
the baseline once. Organisation migrations continue separately.
