import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { Schema } from "effect"
import { readGitPlatform, selectionHelp } from "./git-platform"
import { installedSdkVersion } from "./installed-sdk-version"

const LegacyPlatform = Schema.Struct({
  org: Schema.Struct({
    platformRef: Schema.optional(Schema.Unknown),
    platformSource: Schema.optional(Schema.Unknown),
  }),
})

async function readPlatform(orgPath: string) {
  const sourcePath = join(orgPath, "src/index.ts")
  const { org } = Schema.decodeUnknownSync(LegacyPlatform)(
    await import(pathToFileURL(sourcePath).href),
  )

  const git = await readGitPlatform(orgPath, org)
  if (git) return git
  const processfocusVersion = installedSdkVersion(orgPath)
  if (processfocusVersion) return { platform: { processfocusVersion } }
  throw new Error(`Expected exactly one platform selection. ${selectionHelp}`)
}

try {
  const orgPath = process.argv[2]
  if (!orgPath || !process.send) {
    throw new Error("Expected an organisation path and a pfcli deploy parent")
  }
  process.send(await readPlatform(orgPath))
} catch (cause) {
  if (!process.send) throw cause
  process.send({
    error: cause instanceof Error ? cause.message : String(cause),
  })
}
