import { existsSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { CloudDeploySchema, readCloudDeploy } from "@processfocus/cloud-deploy"
import { Schema } from "effect"

const migration =
  "Move Organisation.platformRef/platformSource to src/cloud-deploy.ts."
export const selectionHelp =
  'Install processfocus from the npm registry with Bun, npm, pnpm, or Yarn with node_modules, or set platformRef in src/cloud-deploy.ts to a branch or exact commit and optionally set platformSource to "private" or "public".'

function resolvePlatformRef(
  orgPath: string,
  ref: string,
  source = "private",
): string {
  const sha = /^[0-9a-f]{40}$/i
  if (sha.test(ref)) return ref
  const repository =
    source === "public" ? "processfocus/processfocus" : "processfocus/monorepo"
  const branch = `refs/heads/${ref}`
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], {
      cwd: orgPath,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stderr: "ignore",
    })
  if (git("check-ref-format", branch).exitCode !== 0)
    throw new Error(`Invalid platform branch: ${ref}`)
  const origin = git("remote", "get-url", "origin").stdout.toString().trim()
  const ssh = `git@github.com:${repository}.git`
  const https = `https://github.com/${repository}.git`
  const preferSsh = origin === ssh || origin === `git@github.com:${repository}`
  const lookup = (url: string) =>
    git("ls-remote", "--refs", "--exit-code", url, branch)
  let result = lookup(preferSsh ? origin : https)
  // A separate organisation checkout need not use the platform's Git transport.
  // Exit 2 means Git reached the repository but the branch does not exist.
  if (source === "private" && result.exitCode !== 0 && result.exitCode !== 2)
    result = lookup(preferSsh ? https : ssh)
  const [commit, name] = result.stdout.toString().trim().split("\t")
  if (result.exitCode !== 0 || !commit || !sha.test(commit) || name !== branch)
    throw new Error(
      `Cannot resolve branch ${ref} in ${repository}. Check Git access and the branch name or specify a full commit SHA.`,
    )
  return commit
}

export async function readGitPlatform(
  orgPath: string,
  org: { readonly platformRef?: unknown; readonly platformSource?: unknown },
): Promise<
  | {
      platform: { platformRef: string; platformSource?: "public" }
      warning?: string
    }
  | undefined
> {
  const configPath = join(orgPath, "src/cloud-deploy.ts")
  const hasConfig = existsSync(configPath)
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
        platformRef: resolvePlatformRef(orgPath, platformRef, platformSource),
        ...(platformSource === "public" && { platformSource }),
      },
      ...(hasLegacyConfig && {
        warning: `Organisation platform selection is deprecated. ${migration}`,
      }),
    }
  }
  if (hasConfig || hasLegacyConfig) {
    throw new Error(
      `Expected exactly one platform selection. src/cloud-deploy.ts is present but sets no platformRef. ${selectionHelp}`,
    )
  }
  return undefined
}
