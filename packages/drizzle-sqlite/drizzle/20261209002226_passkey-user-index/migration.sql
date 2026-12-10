-- Xplain index declarations target both SQLite and PostgreSQL. This index is
-- SQLite-only for the Turso query plan. Recreate it if this table is rebuilt.
CREATE INDEX `pf_passkey_credential_active_user_idx`
  ON `pf_passkey_credential` (`user_id`) WHERE `_deleted` = 0;
