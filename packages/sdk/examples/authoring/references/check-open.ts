// Open one fresh database from two Bun processes and replay a single write.
// Run through check-store.ts, which owns and removes the temporary directory.
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { openRooms } from "./rooms-store"

async function writeRoom(path: string): Promise<void> {
  process.stdout.write("!")
  const { value } = await Bun.stdin.stream().getReader().read()
  assert.equal(new TextDecoder().decode(value), "+", "Missing start signal")
  const rooms = openRooms(path)
  try {
    const result = rooms.add(
      { code: "R2", title: "Garden" },
      "visit-22/register",
    )
    if (!result.ok) throw Error(result.message)
    console.log(result.id)
  } finally {
    rooms.close()
  }
}

if (import.meta.main) {
  const [, , mode, path] = process.argv
  assert(
    mode === "--worker" && path,
    "Run check-store.ts to use a fresh database.",
  )
  await writeRoom(path)
}

function worker(path: string) {
  return Bun.spawn({
    cmd: [
      process.execPath,
      "--no-env-file",
      import.meta.path,
      "--worker",
      path,
    ],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
    timeout: 15_000,
  })
}

export async function checkFirstOpen(path: string): Promise<void> {
  assert(!existsSync(path), "Only run against a fresh path")
  const children: ReturnType<typeof worker>[] = []
  try {
    for (let i = 0; i < 2; i++) children.push(worker(path))
    // Wait for both workers to load the module before either opens SQLite.
    const readers = children.map((child) => child.stdout.getReader())
    await Promise.all(
      readers.map(async (reader) => {
        const { value } = await reader.read()
        assert.equal(new TextDecoder().decode(value), "!")
      }),
    )
    for (const child of children) {
      child.stdin.write("+")
      child.stdin.end()
    }
    const ids = await Promise.all(
      children.map(async (child, index) => {
        // The remaining output is a single ASCII UUID followed by a newline.
        const reader = readers[index]
        assert(reader)
        let text = ""
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          text += new TextDecoder().decode(value)
        }
        const id = text.trim()
        assert.equal(await child.exited, 0, "A database worker failed")
        assert(id)
        return id
      }),
    )
    const rooms = openRooms(path)
    try {
      const page = rooms.page("", 1, 10)
      assert.equal(page.totalCount, 1)
      assert.deepEqual(ids, [page.items[0]?.id, page.items[0]?.id])
    } finally {
      rooms.close()
    }
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill()
    await Promise.allSettled(children.map((child) => child.exited))
  }
}
