import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { NxReleaseConfiguration } from "nx/src/config/nx-json"
import sdk from "../../packages/sdk/package.json" with { type: "json" }
import { PUBLISHABLE_PROJECTS } from "../project-boundaries/policy"

export const RELEASE_PACKAGES: readonly string[] = [
  "processfocus",
  "@processfocus/runtime",
  "@processfocus/runtime-local",
  "@processfocus/cli",
  "@processfocus/pforg",
  "@processfocus/hosting-contract",
  "@processfocus/cloud-deploy",
  "@processfocus/plugin-aws-lambda",
  "@processfocus/plugin-docker",
  "@processfocus/plugin-google-drive",
  "@processfocus/plugin-posthog",
  "@processfocus/plugin-resend",
  "@processfocus/plugin-resend-inbox",
  "@processfocus/plugin-xero",
]

export const stablePattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
export const prereleasePattern =
  /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))-next\.(0|[1-9]\d*)$/

export const releaseTag = (version: string): "latest" | "next" => {
  if (stablePattern.test(version)) return "latest"
  if (prereleasePattern.test(version)) return "next"
  throw new Error(`Expected an exact stable or next.N version: ${version}`)
}

export const releaseConfiguration = {
  groups: {
    public: {
      projects: [...RELEASE_PACKAGES],
      projectsRelationship: "fixed",
    },
  },
  version: {
    currentVersionResolver: "disk",
    versionPrefix: "",
    updateDependents: "never",
    // Source-only implementation dependencies are bundled by pack-check. They
    // must not be promoted into the release group to version a source manifest.
    preserveLocalDependencyProtocols: true,
    git: { commit: false, tag: false, push: false },
  },
  changelog: { workspaceChangelog: false, projectChangelogs: false },
} satisfies NxReleaseConfiguration

export const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const parseManifest = (content: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(content)
  if (!record(value)) throw new Error("Expected a manifest object")
  return value
}

type ReleasePin = { dependencies: Record<string, unknown>; name: string }

export const readReleaseGroup = (
  root: string,
): {
  version: string
  manifests: {
    path: string
    manifest: Record<string, unknown>
    config: Record<string, unknown>
    pins: ReleasePin[]
  }[]
} => {
  const roots = Object.entries(PUBLISHABLE_PROJECTS)
  const manifests = RELEASE_PACKAGES.map((name) => {
    const [directory] = roots.find(([, candidate]) => candidate === name) ?? []
    if (!directory) throw new Error(`No source package for ${name}`)
    const path = join(root, directory, "package.json")
    const manifest = parseManifest(readFileSync(path, "utf8"))
    if (manifest["name"] !== name)
      throw new Error(`Expected ${name} in ${path}`)
    const config = manifest["publishConfig"]
    if (!record(config)) throw new Error(`Missing publishConfig in ${path}`)
    const pins: ReleasePin[] = []
    for (const section of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "devDependencies",
    ]) {
      const dependencies = manifest[section]
      if (dependencies === undefined) continue
      if (!record(dependencies))
        throw new Error(`Invalid ${section} in ${path}`)
      for (const [dependency, pin] of Object.entries(dependencies)) {
        // Workspace links are resolved by the packer.
        if (RELEASE_PACKAGES.includes(dependency) && pin !== "workspace:*")
          pins.push({ dependencies, name: dependency })
      }
    }
    return { path, manifest, config, pins }
  })
  const version = manifests.find(
    ({ manifest }) => manifest["name"] === "processfocus",
  )?.manifest["version"]
  if (typeof version !== "string")
    throw new Error("Missing processfocus version")
  const tag = releaseTag(version)
  for (const { path, manifest, config, pins } of manifests) {
    if (manifest["version"] !== version)
      throw new Error(`Expected version ${version} in ${path}`)
    if (config["tag"] !== tag)
      throw new Error(`Expected publishConfig.tag ${tag} in ${path}`)
    for (const { dependencies, name } of pins)
      if (dependencies[name] !== version)
        throw new Error(`Expected ${name}@${version} in ${path}`)
  }
  return { version, manifests }
}

export const readReleaseVersion = (root = "."): string =>
  readReleaseGroup(root).version

export const RELEASE_TAG = releaseTag(sdk.version)

/** Validate the actual packed manifest, not just its source counterpart. */
export const assertReleaseManifest = (
  manifest: Record<string, unknown>,
  expectedName: string,
  expectedVersion = sdk.version,
): void => {
  if (
    !RELEASE_PACKAGES.includes(expectedName) ||
    manifest["name"] !== expectedName ||
    manifest["version"] !== expectedVersion ||
    manifest["private"] === true
  )
    throw new Error(`Not an initial release package: ${expectedName}`)
  const config = manifest["publishConfig"]
  const expectedTag = releaseTag(expectedVersion)
  if (
    !record(config) ||
    config["access"] !== "public" ||
    config["tag"] !== expectedTag
  )
    throw new Error(
      `Invalid public/${expectedTag} publish configuration: ${expectedName}`,
    )
  if (manifest["license"] !== "SEE LICENSE IN LICENSE.md")
    throw new Error(`Missing canonical license: ${expectedName}`)
  if (JSON.stringify(manifest).includes("workspace:"))
    throw new Error(`Packed workspace reference: ${expectedName}`)
  for (const section of [
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    const dependencies = manifest[section]
    if (dependencies === undefined) continue
    if (!record(dependencies)) throw new Error(`Invalid ${section}`)
    for (const [name, version] of Object.entries(dependencies)) {
      if (
        typeof version !== "string" ||
        /^(?:file:|link:|workspace:)/.test(version) ||
        name.startsWith("@pf/") ||
        ((name === "processfocus" || name.startsWith("@processfocus/")) &&
          (!RELEASE_PACKAGES.includes(name) || version !== expectedVersion))
      )
        throw new Error(`Unreleasable dependency ${expectedName} -> ${name}`)
    }
  }
}
