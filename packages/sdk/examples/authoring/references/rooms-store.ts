// Optional server-only example for a local Bun app. Pass a fresh temporary path
// when testing. A connection belongs to one process; close it at shutdown.

import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { Database } from "bun:sqlite"

type Room = { id: string; code: string; title: string }
type NewRoom = Pick<Room, "code" | "title">
type Stored = Room & { op: string | null }
type Addition =
  | { ok: true; id: string }
  | { ok: false; field: keyof NewRoom; message: string }

export function openRooms(
  path = join(
    process.env.PF_RUNTIME_ROOT ?? process.cwd(),
    "db",
    "rooms.sqlite",
  ),
) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new Database(path, { create: true, strict: true })
  // Keep the default journal. Switching a new store to WAL concurrently
  // can fail with SQLITE_BUSY even with a busy timeout.
  db.run("PRAGMA busy_timeout = 5000")
  db.run(`CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY, code TEXT NOT NULL, codeKey TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL, op TEXT UNIQUE
  ) STRICT`)
  const byId = db.query<Room, [string]>(
    "SELECT id, code, title FROM rooms WHERE id=?",
  )
  const byOperation = db.query<Stored, [string]>(
    "SELECT * FROM rooms WHERE op=?",
  )
  const put = db.query<
    { id: string },
    [string, string, string, string, string | null]
  >(
    `INSERT INTO rooms (id, code, codeKey, title, op) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(codeKey) DO NOTHING RETURNING id`,
  )
  const insert = db.transaction(
    (input: NewRoom, op: string | null): Addition => {
      const code = input.code.trim()
      const title = input.title.trim()
      if (!code) return { ok: false, field: "code", message: "Enter a code" }
      if (!title) return { ok: false, field: "title", message: "Enter a title" }
      if (op !== null) {
        if (!op.trim()) throw new Error("Missing operation key")
        const previous = byOperation.get(op)
        if (previous) {
          if (previous.code !== code)
            throw new Error("Operation reused for a different room")
          return { ok: true, id: previous.id }
        }
      }
      const row = put.get(
        randomUUID(),
        code,
        code.toUpperCase().normalize("NFC"),
        title,
        op,
      )
      return row
        ? { ok: true, id: row.id }
        : { ok: false, field: "code", message: "Code already used" }
    },
  )
  const rename = db.query<Room, [string, string]>(
    "UPDATE rooms SET title=? WHERE id=? RETURNING id, code, title",
  )
  // Filter before counting and slicing. An empty filter matches every row.
  const where = "WHERE instr(upper(code || ' ' || title), upper(?)) > 0"
  const count = db.query<{ n: number }, [string]>(
    `SELECT count(*) AS n FROM rooms ${where}`,
  )
  const rows = db.query<Room, [string, number, number]>(
    `SELECT id, code, title FROM rooms ${where} ORDER BY codeKey, id LIMIT ? OFFSET ?`,
  )
  const page = db.transaction(
    (filter: string, page: number, limit: number) => ({
      items: rows.all(filter.trim(), limit, (page - 1) * limit),
      totalCount: count.get(filter.trim())?.n ?? 0,
    }),
  )
  return {
    page,
    add: (room: NewRoom, op: string | null = null) =>
      insert.immediate(room, op),
    find: (id: string) => byId.get(id),
    // The List's update callback has already validated the nonblank title.
    rename: (id: string, title: string) => rename.get(title.trim(), id),
    close: () => db.close(),
  }
}
