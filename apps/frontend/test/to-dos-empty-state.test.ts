import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const toDosPageSource = readFileSync(
  join(import.meta.dir, "../app/(protected)/to-dos/to-dos-client.tsx"),
  "utf8",
)

describe("to-dos empty state", () => {
  test("does not include the placeholder illustration phrase", () => {
    expect(toDosPageSource).not.toContain("Empty state illustration")
    expect(toDosPageSource).not.toContain("illustrations.popsy.co")
  })
})
