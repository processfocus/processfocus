import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "yaml"
import sdk from "../packages/sdk/package.json" with { type: "json" }
import {
  RELEASE_PACKAGES,
  RELEASE_TAG,
  assertReleaseManifest,
  releaseConfiguration,
} from "../tools/public-release/policy"
import { hasCredential } from "./check-public-source"
import { assertExecutableBins, inventory } from "./public-release"
import { expect, test } from "bun:test"

const manifest = () => ({
  name: "processfocus",
  version: sdk.version,
  license: "SEE LICENSE IN LICENSE.md",
  publishConfig: { access: "public", tag: RELEASE_TAG },
  dependencies: { "@processfocus/runtime": sdk.version },
})

test("the fixed group contains the publication packages", () => {
  expect(RELEASE_PACKAGES).toEqual([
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
  ])
  expect(Object.keys(releaseConfiguration.groups)).toEqual(["public"])
  expect(releaseConfiguration.groups.public.projectsRelationship).toBe("fixed")
  expect(releaseConfiguration.groups.public.projects).toEqual([
    ...RELEASE_PACKAGES,
  ])
  assertReleaseManifest(manifest(), "processfocus")
})

test("packed manifests fail closed on nonmembers, tags, private packages and dependency leaks", () => {
  for (const patch of [
    { version: `${sdk.version}+wrong` },
    { private: true },
    {
      publishConfig: {
        access: "public",
        tag: String(RELEASE_TAG) === "next" ? "latest" : "next",
      },
    },
    { license: "MIT" },
    { dependencies: { "@pf/process": "1.0.0" } },
    { dependencies: { "@processfocus/runtime": "workspace:*" } },
    { peerDependencies: { "@processfocus/runtime": "^0.1.0" } },
    {
      optionalDependencies: {
        "@processfocus/not-in-release": sdk.version,
      },
    },
    { dependencies: { outside: "file:../outside" } },
  ])
    expect(() =>
      assertReleaseManifest({ ...manifest(), ...patch }, "processfocus"),
    ).toThrow()
  expect(() => assertReleaseManifest(manifest(), "@pf/process")).toThrow()
})

test("receipts detect byte and executable mode changes with stable file ordering", () => {
  const directory = mkdtempSync(join(tmpdir(), "pf-receipt-test-"))
  try {
    writeFileSync(join(directory, "b"), "script")
    writeFileSync(join(directory, "a"), "license")
    const before = inventory(directory)
    expect(before.map((file) => file.path)).toEqual(["a", "b"])
    chmodSync(join(directory, "b"), 0o755)
    writeFileSync(join(directory, "a"), "changed license")
    const after = inventory(directory)
    expect(after[0]?.sha256).not.toBe(before[0]?.sha256)
    expect(after[1]?.mode).toBe(0o755)
    expect(inventory(directory)).toEqual(after)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("bin validation checks both npm manifest forms against packed executable modes", () => {
  const directory = mkdtempSync(join(tmpdir(), "pf-bin-test-"))
  try {
    const path = join(directory, "cli.js")
    writeFileSync(path, "#!/usr/bin/env node\n", { mode: 0o644 })
    const packageName = "processfocus"
    for (const bin of ["./cli.js", { pfcli: "./cli.js" }]) {
      expect(() =>
        assertExecutableBins({ bin, files: inventory(directory), packageName }),
      ).toThrow("Missing executable bin")
    }
    chmodSync(path, 0o755)
    const files = inventory(directory)
    for (const bin of [undefined, "./cli.js", { pfcli: "./cli.js" }])
      expect(() =>
        assertExecutableBins({ bin, files, packageName }),
      ).not.toThrow()
    for (const bin of [
      "./missing.js",
      { pfcli: "./missing.js" },
      { pfcli: 42 },
    ])
      expect(() => assertExecutableBins({ bin, files, packageName })).toThrow(
        "Missing executable bin",
      )
    expect(() => assertExecutableBins({ bin: 42, files, packageName })).toThrow(
      "Invalid bin declaration",
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test("credential guard catches credential formats without flagging its own patterns", () => {
  for (const secret of [
    `AKIA${"A".repeat(16)}`,
    `npm_${"a".repeat(36)}`,
    `ghp_${"a".repeat(36)}`,
  ])
    expect(hasCredential(secret)).toBe(true)
  expect(
    hasCredential(readFileSync("scripts/check-public-source.ts", "utf8")),
  ).toBe(false)
})

test("PRs cannot reach OIDC and publication requires an explicit protected opt-in", () => {
  const ci = readFileSync(".github/workflows/public-source.yml", "utf8")
  const release = readFileSync(".github/workflows/public-release.yml", "utf8")
  expect(ci).not.toMatch(
    /pull_request_target|secrets\.|id-token: write|secrets: inherit/,
  )
  expect(release).toContain("environment: npm-next")
  expect(release).toContain(
    "is not on npm, so trusted publishing is not configured",
  )
  expect(release).toContain("github.ref == 'refs/heads/trunk'")
  expect(release).not.toContain("actions/checkout")
  expect(release).not.toContain("bun install")
  expect(release).not.toMatch(/secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/)
  const workflow = parse(release)
  expect(workflow).not.toHaveProperty("jobs.rehearse.environment")
  expect(workflow).not.toHaveProperty("jobs.rehearse.permissions.id-token")
  const rehearsalSteps: { run?: string }[] = workflow.jobs.rehearse.steps
  const rehearsalPublishCommands = rehearsalSteps.flatMap(
    ({ run }) => run?.match(/npm publish[^\n]+/g) ?? [],
  )
  expect(rehearsalPublishCommands.length).toBeGreaterThan(0)
  expect(
    rehearsalPublishCommands.every((command) => command.includes("--dry-run")),
  ).toBe(true)
  const promotion = workflow.jobs["promote-latest"]
  expect(JSON.parse(promotion.env.NPM_PACKAGES)).toEqual(RELEASE_PACKAGES)
  const promotionSteps: { run?: string }[] = promotion.steps
  const promotionCommands = promotionSteps.flatMap(
    ({ run }) => run?.match(/\bnpm (?:publish|dist-tag)[^;\n]+/g) ?? [],
  )
  expect(promotionCommands).toEqual([
    'npm dist-tag add "$spec" latest --registry=https://registry.npmjs.org/',
  ])
  expect(workflow).toMatchObject({
    on: {
      workflow_dispatch: {
        inputs: {
          mode: {
            type: "choice",
            default: "verify-oidc",
            options: ["verify-oidc", "rehearse", "publish", "promote-latest"],
          },
          version: { type: "string", required: false },
        },
      },
    },
    jobs: {
      "verify-trust": {
        if: "github.repository == 'processfocus/processfocus' && github.ref == 'refs/heads/trunk' && inputs.mode == 'verify-oidc'",
        environment: "npm-next",
        permissions: { contents: "read", "id-token": "write" },
        env: {
          NPM_PACKAGES: expect.any(String),
        },
      },
      prepare: {
        if: "github.repository == 'processfocus/processfocus' && github.ref == 'refs/heads/trunk' && (inputs.mode == 'rehearse' || inputs.mode == 'publish')",
      },
      rehearse: {
        needs: "prepare",
        if: "inputs.mode == 'rehearse'",
        permissions: { contents: "read" },
        steps: expect.arrayContaining([
          expect.objectContaining({
            name: "Verify reviewed bytes and dry-run publication",
            run: expect.stringContaining("--dry-run"),
          }),
        ]),
      },
      "reviewed-artifacts": {
        needs: "prepare",
        if: "inputs.mode == 'publish'",
        environment: "npm-next",
        permissions: { contents: "read", "id-token": "write" },
        steps: expect.arrayContaining([
          expect.objectContaining({
            run: expect.stringContaining(
              "assert.equal(receipt.sourceCommit, process.env.GITHUB_SHA)",
            ),
          }),
          expect.objectContaining({
            name: "Reject already published versions before any publication",
          }),
          expect.objectContaining({
            name: "Publish reviewed tarballs through npm trusted publishing",
          }),
        ]),
      },
      "promote-latest": {
        if: "github.repository == 'processfocus/processfocus' && github.ref == 'refs/heads/trunk' && inputs.mode == 'promote-latest'",
        environment: "npm-next",
        permissions: { contents: "read", "id-token": "write" },
        env: { NPM_PACKAGES: expect.any(String) },
      },
    },
  })
  const packageList = release.match(/NPM_PACKAGES: >-\n((?: {8}.+\n)+)/)?.[1]
  expect(packageList).toBeDefined()
  expect(JSON.parse(packageList ?? "null")).toEqual(RELEASE_PACKAGES)
  expect(release.match(/npm publish[^\n]+/g)).toEqual([
    'npm publish "$package" --dry-run --ignore-scripts --access public --tag "$tag"',
    'npm publish "$package" --ignore-scripts --access public --tag "$tag" --provenance',
  ])
})
