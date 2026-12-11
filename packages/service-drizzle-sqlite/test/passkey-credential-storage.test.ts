import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { DatabaseTest } from "../src/lib/database-test"
import { expect, it } from "bun:test"

it("preserves full-width passkey counters as text and advances the audit timestamp", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO pf_user (id, provider, sub)
        VALUES ('user', 'passkey', 'handle')`
      yield* sql`INSERT INTO pf_passkey_credential
        (id, user_id, passkey_credential_id, passkey_public_key, signature_counter, updated_at)
        VALUES ('cred', 'user', 'credential', 'public-key', '18446744073709551614', 1)`
      yield* sql`UPDATE pf_passkey_credential SET signature_counter = '18446744073709551615'
        WHERE id = 'cred'`
      expect(
        yield* sql`SELECT signature_counter, typeof(signature_counter) AS storage,
        updated_at > 1 AS advanced FROM pf_passkey_credential`,
      ).toEqual([
        {
          signature_counter: "18446744073709551615",
          storage: "text",
          advanced: 1,
        },
      ])
    }).pipe(Effect.provide(DatabaseTest)),
  ))
