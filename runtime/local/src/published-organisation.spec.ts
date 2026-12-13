import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { NodeFileSystem } from "@effect/platform-node"
import { Effect } from "effect"
import { OrganisationProvider } from "@pf/process"
import { cleanupTempPath } from "../../../scripts/test-temp.mjs"
import { loadPublishedOrganisation } from "./published-organisation"
import { expect, it } from "bun:test"

it("loads only the published organisation while edited source and the inactive slot are broken", async () => {
  const org = await mkdtemp(join(tmpdir(), "published-org-"))
  const directory = join(org, ".processfocus/local-graphql")
  const processSdk = fileURLToPath(import.meta.resolve("@pf/process"))
  try {
    await mkdir(join(org, "src"))
    await mkdir(join(directory, "a"), { recursive: true })
    await mkdir(join(directory, "b"))
    await writeFile(
      join(org, "src/index.ts"),
      "throw new Error('broken source')",
    )
    await writeFile(join(directory, "a/org.js"), "throw new Error('inactive')")
    await writeFile(
      join(directory, "b/org.js"),
      `import { Organisation } from ${JSON.stringify(processSdk)};
       export const org = new Organisation({ name: "Last good" });
       export const Configuration = { version: 1, groups: [] };`,
    )
    const load = Effect.gen(function* () {
      const published = yield* loadPublishedOrganisation(org)
      return yield* OrganisationProvider.pipe(
        Effect.provide(published.provider),
      )
    }).pipe(Effect.provide(NodeFileSystem.layer))

    await expect(Effect.runPromise(load)).rejects.toThrow()
    await writeFile(join(directory, "active.json"), '"b"')
    const provider = await Effect.runPromise(load)
    expect(provider.organisation.name).toBe("Last good")
    expect(provider.orgPath).toBe(org)
  } finally {
    await cleanupTempPath(org)
  }
})
