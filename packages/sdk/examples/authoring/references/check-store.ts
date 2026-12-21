// Run an editable List on a throwaway organisation with a private store.

import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { Organisation, Role } from "processfocus"
import { checkFirstOpen } from "./check-open"
import { addDirectory } from "./editable"
import { run } from "./flow-test"
import { openRooms } from "./rooms-store"

const root = mkdtempSync(join(tmpdir(), "rooms-"))
try {
  await checkFirstOpen(join(root, "first.sqlite"))
  const path = join(root, "db", "rooms.sqlite")
  const rooms = openRooms(path)
  const room = { code: "N-42", title: "North Hall" }
  const operation = "booking-06/register"
  const org = new Organisation({ name: "Studio" })
  const editor = new Role(org, "Editor", { name: "Editor" })
  const list = addDirectory(org, editor, () => rooms)
  const create = (code: string, title: string) =>
    list.executeCreate({ code, title })
  let id: string
  try {
    // Drive the registered List. An automated task writes to the same store.
    const entryId = await run(create("S-01", "South Hall"))
    const duplicate = await run(Effect.flip(create("s-01", "Duplicate")))
    assert.equal(duplicate._tag, "ListCreateError")
    assert.equal(duplicate.field, "code")
    const added = rooms.add(room, operation)
    assert(added.ok)
    id = added.id
    const second = await run(
      list.executeQuery({ page: 2, limit: 1, filter: "hall" }),
    )
    assert.equal(second.totalCount, 2)
    assert.equal(second.items[0]?.id, entryId)
    const invalid = await run(
      Effect.flip(list.executeUpdate(id, { title: "   " })),
    )
    assert.equal(invalid._tag, "ListUpdateValidationError")
    assert.equal(invalid.field, "title")
    const changes = { title: "North Studio", code: "Replace me" }
    const updated = await run(list.executeUpdate(id, changes))
    assert.deepEqual(updated, { id, code: "N-42", title: "North Studio" })
    assert.deepEqual(await run(list.executeItemQuery(id)), updated)
    const filtered = await run(
      list.executeQuery({ page: 1, limit: 10, filter: "studio" }),
    )
    assert.equal(filtered.totalCount, 1)
    assert.equal(filtered.items[0]?.id, id)
  } finally {
    rooms.close()
  }

  // A different Bun process reads the existing record and retries the same
  // operation. Bun can inherit the original environment of the test runner.
  // Pass the scratch root explicitly and confirm it before opening the store.
  const child = Bun.spawnSync({
    cmd: [
      process.execPath,
      "--no-env-file",
      "-e",
      `
      import assert from "node:assert/strict"
      import { openRooms } from "./rooms-store"
      const [root, id, input, operation] = process.argv.slice(1)
      assert(root && process.env.PF_RUNTIME_ROOT === root)
      const rooms = openRooms()
      try {
        assert.deepEqual(rooms.find(id), { id, code: "N-42", title: "North Studio" })
        const replay = rooms.add(JSON.parse(input), operation)
        assert(replay.ok && replay.id === id)
        assert.deepEqual(rooms.find(id), { id, code: "N-42", title: "North Studio" })
      } finally {
        rooms.close()
      }
    `,
      root,
      id,
      JSON.stringify(room),
      operation,
    ],
    env: { PF_RUNTIME_ROOT: root },
    cwd: import.meta.dir,
    stdout: "pipe",
    stderr: "pipe",
  })
  assert.equal(child.exitCode, 0, child.stderr.toString())
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(
  "Editable List passed: simultaneous first open, create, duplicate, paging, edit, reopen and retry.",
)
