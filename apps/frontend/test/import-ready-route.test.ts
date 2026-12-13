import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"
import { expect, mock, test } from "bun:test"

mock.module("next/server", () => ({ connection: async () => {} }))

test("streams committed GraphQL revisions to a Dashboard opened before its first import", async () => {
  const { GET } = await import("../app/api/dev/import-events/route")
  const org = mkdtempSync(join(tmpdir(), "dashboard-ready-"))
  const previous = { ...process.env }
  const env = {
    NODE_ENV: "development",
    PF_ORG: org,
    PF_LOCAL_GRAPHQL_IMPORT: "1",
  }
  Object.assign(process.env, env)
  const directory = join(org, ".processfocus/local-graphql")
  const publish = (revision: string) => {
    writeFileSync(
      join(directory, "next"),
      JSON.stringify({
        revision,
        processPaths: ["/key-request"],
        formRevision: `forms-${revision}`,
      }),
    )
    renameSync(join(directory, "next"), join(directory, "ready.json"))
  }
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    const response = await GET(
      new Request("http://localhost/api/dev/import-events"),
    )
    reader = response.body!.getReader()
    const next = async () =>
      new TextDecoder().decode((await reader!.read()).value)
    expect(await next()).toContain(": connected")
    expect(await next()).toBe("event: import-failure\ndata: null\n\n")
    publish("first")
    expect(await next()).toBe(
      'id: first\ndata: {"processPaths":[],"formRevision":"forms-first"}\n\n',
    )
    const failurePath = join(directory, "import-failure.json")
    writeFileSync(
      join(directory, "next"),
      JSON.stringify("Invalid form definition"),
    )
    renameSync(join(directory, "next"), failurePath)
    const failure = 'event: import-failure\ndata: "Invalid form definition"\n\n'
    expect(await next()).toBe(failure)
    await reader.cancel()
    const reconnected = await GET(
      new Request("http://localhost/api/dev/import-events", {
        headers: { "Last-Event-ID": "first" },
      }),
    )
    reader = reconnected.body!.getReader()
    expect(await next()).toContain(": connected")
    expect(await next()).toBe(failure)
    publish("second")
    expect(await next()).toBe(
      'id: second\ndata: {"processPaths":["/key-request"],"formRevision":"forms-second"}\n\n',
    )
    rmSync(failurePath)
    expect(await next()).toBe("event: import-failure\ndata: null\n\n")
  } finally {
    await reader?.cancel()
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    cleanupTempPathSync(org)
  }
})
