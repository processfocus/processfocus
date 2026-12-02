import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { CloudDeploySchema, readCloudDeploy } from "@processfocus/cloud-deploy"
import { Schema } from "effect"
import { installedSdkVersion } from "./installed-sdk-version"

const migration =
  "Move Organisation.platformRef/platformSource to src/cloud-deploy.ts."
const selectionHelp =
  'Install processfocus from the npm registry with Bun, npm, pnpm, or Yarn with node_modules, or set platformRef in src/cloud-deploy.ts to a branch or exact commit and optionally set platformSource to "private" or "public".'

const LegacyPlatform = Schema.Struct({
  org: Schema.Struct({
    platformRef: Schema.optional(Schema.Unknown),
    platformSource: Schema.optional(Schema.Unknown),
  }),
})

async function readPlatform(orgPath: string) {
  const configPath = join(orgPath, "src/cloud-deploy.ts")
  const hasConfig = existsSync(configPath)
  const sourcePath = join(orgPath, "src/index.ts")
  const { org } = Schema.decodeUnknownSync(LegacyPlatform)(
    await import(pathToFileURL(sourcePath).href),
  )

  const hasLegacyConfig =
    org.platformRef !== undefined || org.platformSource !== undefined
  if (hasConfig && hasLegacyConfig) {
    throw new Error(
      "Remove the deprecated Organisation.platformRef/platformSource settings when using src/cloud-deploy.ts.",
    )
  }

  const { platformRef, platformSource } = hasConfig
    ? readCloudDeploy(await import(pathToFileURL(configPath).href))
    : Schema.decodeUnknownSync(CloudDeploySchema)(org)

  if (platformRef) {
    return {
      platform: {
        platformRef,
        ...(platformSource === "public" && { platformSource }),
      },
      ...(hasLegacyConfig && {
        warning: `Organisation platform selection is deprecated. ${migration}`,
      }),
    }
  }
  if (hasConfig) {
    throw new Error(
      `Expected exactly one platform selection. src/cloud-deploy.ts is present but sets no platformRef. ${selectionHelp}`,
    )
  }
  if (!hasLegacyConfig) {
    const processfocusVersion = installedSdkVersion(orgPath)
    if (processfocusVersion) return { platform: { processfocusVersion } }
  }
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
