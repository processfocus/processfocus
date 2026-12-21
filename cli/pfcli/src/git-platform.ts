import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { CloudDeploySchema, readCloudDeploy } from "@processfocus/cloud-deploy"
import { Schema } from "effect"

declare const PFCLI_DISTRIBUTION_BUILD: boolean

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
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" }
  // Git hooks can export repository paths that override discovery even with -C.
  if (typeof PFCLI_DISTRIBUTION_BUILD === "undefined") {
    delete env["GIT_DIR"]
    delete env["GIT_COMMON_DIR"]
    delete env["GIT_WORK_TREE"]
    delete env["GIT_INDEX_FILE"]
    delete env["GIT_OBJECT_DIRECTORY"]
    delete env["GIT_ALTERNATE_OBJECT_DIRECTORIES"]
  }
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", ...args], {
      cwd: orgPath,
      env,
      stderr: "ignore",
    })
  if (git("check-ref-format", branch).exitCode !== 0)
    throw new Error(`Invalid platform branch: ${ref}`)
  const ssh = `git@github.com:${repository}.git`
  const https = `https://github.com/${repository}.git`
  // Pin the checkout supplying Cedar, which may be separate from the organisation.
  if (typeof PFCLI_DISTRIBUTION_BUILD === "undefined") {
    const checkout = (...args: string[]) =>
      git("-C", import.meta.dir, ...args)
        .stdout.toString()
        .trim()
    const platformRemotes = checkout("remote")
      .split("\n")
      .filter((remote) => {
        if (!remote) return false
        const url = checkout("config", "--get", `remote.${remote}.url`)
          .toLowerCase()
          .replace(/\/$/, "")
          .replace(/\.git$/, "")
        if (url === `git@github.com:${repository}`) return true
        const parsed = URL.parse(url)
        return (
          parsed !== null &&
          (parsed.protocol === "https:" || parsed.protocol === "ssh:") &&
          parsed.hostname === "github.com" &&
          parsed.pathname === `/${repository}`
        )
      })
    if (platformRemotes.length) {
      const head = checkout("rev-parse", "--verify", "HEAD")
      if (!sha.test(head))
        throw new Error(`Cannot resolve HEAD of the ${repository} checkout.`)
      const refs = platformRemotes.map((remote) => `refs/remotes/${remote}/`)
      if (checkout("for-each-ref", "--contains", head, "--count=1", ...refs))
        return head

      // A newly added upstream may have no tracking refs. Check fetchability
      // outside the source checkout so the probe cannot change its history.
      const probe = mkdtempSync(join(tmpdir(), "pfcli-platform-"))
      try {
        const bare = `--git-dir=${probe}`
        if (git(bare, "init", "--bare", "-q").exitCode === 0) {
          // Keep checkout-local URL rewrites and authentication in the temporary repo.
          const config = checkout(
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "config",
          )
          for (const remote of platformRemotes) {
            if (
              git(
                bare,
                "-c",
                `include.path=${config}`,
                "-c",
                "core.bare=true",
                "fetch",
                "--no-tags",
                "--depth=1",
                "--filter=tree:0",
                "--",
                remote,
                head,
              ).exitCode === 0
            )
              return head
          }
        }
      } finally {
        rmSync(probe, { recursive: true, force: true })
      }
    }
  }
  const origin = git("remote", "get-url", "origin").stdout.toString().trim()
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
