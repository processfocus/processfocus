import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import ts from "typescript"
import {
  PRIVATE_SOURCE_PROJECT_ROOTS,
  PUBLIC_SOURCE_PROJECT_ROOTS,
  PUBLISHABLE_PROJECTS,
} from "../tools/project-boundaries/policy"
import { assertDashboardPackageFile } from "./dashboard-package-policy"
import { cleanupTempPath } from "./test-temp.mjs"

const packageName = process.argv[2]
if (!packageName) throw new Error("Package name is required")

const packageRoots = new Map<string, string>(
  Object.entries(PUBLISHABLE_PROJECTS).map(([root, name]) => [name, root]),
)

const EXTRA_PACKED_PREFIXES: Record<string, readonly string[]> = {
  processfocus: ["AGENTS.md", "templates/AGENTS.md", "examples/"],
  "@processfocus/plugin-docker": ["assets/"],
  "@processfocus/plugin-google-drive": ["styles.css"],
}

const SOURCE_TEST_SUPPORT_FILES = new Set([
  // Host for cli/pfcli/test/deployment-artifact.test.ts.
  "runtime/local/src/graphql-api/artifact-roundtrip.host.ts",
])

const unpublishedImplementationImport =
  /(?:from|import|require)\s*\(?\s*["']@pf\//
const PUBLIC_INTERNAL_TAG_PREFIX = "processfocus:internal-tag/"

const isTypeScriptImplementation = (path: string): boolean =>
  /\.[cm]?tsx?$/.test(path) && !/\.d\.[cm]?ts$/.test(path)

const isPluginPackage = (name: string): boolean =>
  name.startsWith("@processfocus/plugin-")
const packageRoot = packageRoots.get(packageName)
if (!packageRoot)
  throw new Error(`No package root configured for ${packageName}`)
const packageFilePrefix = packageName.replace("@", "").replace("/", "-")
const inspectedPackageRoot = `dist/package-inspection/${packageName.replace("/", "-")}/package`

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const normalizePublishedImplementationIdentifiers = async (
  directory: string,
): Promise<void> => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      await normalizePublishedImplementationIdentifiers(path)
      continue
    }
    if (!/\.(?:(?:c|m)?js|d\.[cm]?ts)$/.test(path)) continue

    const content = await readFile(path, "utf8")
    if (unpublishedImplementationImport.test(content)) {
      throw new Error(
        `${path} imports an unpublished @pf/* implementation package`,
      )
    }
    if (content.includes("@pf/")) {
      await writeFile(
        path,
        content.replaceAll("@pf/", PUBLIC_INTERNAL_TAG_PREFIX),
      )
    }
  }
}

const projectConfiguration: unknown = JSON.parse(
  await readFile(resolve(packageRoot, "project.json"), "utf8"),
)
if (!isRecord(projectConfiguration)) {
  throw new Error(`${packageRoot}/project.json must contain an object`)
}
const targets = projectConfiguration["targets"]
const publishTarget = isRecord(targets)
  ? targets["nx-release-publish"]
  : undefined
const publishOptions = isRecord(publishTarget)
  ? publishTarget["options"]
  : undefined
if (
  !isRecord(publishTarget) ||
  publishTarget["executor"] !== "@nx/js:release-publish" ||
  !isRecord(publishOptions) ||
  publishOptions["packageRoot"] !== inspectedPackageRoot
) {
  throw new Error(
    `${packageName} must publish the inspected package from ${inspectedPackageRoot}`,
  )
}

const outputDirectory = resolve("dist/packages", packageFilePrefix)
await rm(outputDirectory, { recursive: true, force: true })
await mkdir(outputDirectory, { recursive: true })

type ExportTarget = string | Record<string, string>
type PackageManifest = {
  readonly name: string
  readonly version: string
  private?: boolean
  files: string[]
  exports: Record<string, ExportTarget>
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

const manifestPath = resolve(packageRoot, "package.json")
const manifest = JSON.parse(
  await readFile(manifestPath, "utf8"),
) as PackageManifest
if (
  !Array.isArray(manifest.files) ||
  manifest.files.some((file) => typeof file !== "string")
) {
  throw new Error(`${packageRoot}/package.json must specify a files array`)
}
const sourceFiles = new Set<string>()
const stagingDirectory = await mkdtemp(join(tmpdir(), "processfocus-package-"))
try {
  await cp(resolve(packageRoot, "dist"), join(stagingDirectory, "dist"), {
    recursive: true,
  })
  const sourceGlob = new Bun.Glob("src/**/*.{ts,tsx,mts,cts}")
  for await (const file of sourceGlob.scan({ cwd: packageRoot })) {
    if (
      /(?:\/(?:tests?|__tests__|fixtures)\/|\.(?:spec|test)\.[cm]?tsx?$)/.test(
        file,
      ) ||
      SOURCE_TEST_SUPPORT_FILES.has(join(packageRoot, file))
    ) {
      continue
    }
    const destination = join(stagingDirectory, file)
    await mkdir(dirname(destination), { recursive: true })
    await cp(resolve(packageRoot, file), destination)
    sourceFiles.add(file)
  }
  if (sourceFiles.size === 0) {
    throw new Error(`${packageName} has no TypeScript source in src/`)
  }
  manifest.files = ["src", ...manifest.files.filter((file) => file !== "src")]
  if (isPluginPackage(packageName)) {
    const finalize = Bun.spawnSync(
      [
        "bun",
        resolve("scripts/finalize-plugin-distribution.ts"),
        join(stagingDirectory, "dist"),
      ],
      { stdout: "pipe", stderr: "pipe" },
    )
    if (finalize.exitCode !== 0) {
      throw new Error(finalize.stderr.toString() || finalize.stdout.toString())
    }
  }
  await normalizePublishedImplementationIdentifiers(
    join(stagingDirectory, "dist"),
  )
  for (const file of ["README.md", "LICENSE.md"]) {
    await cp(resolve(packageRoot, file), join(stagingDirectory, file))
  }
  for (const extra of EXTRA_PACKED_PREFIXES[packageName] ?? []) {
    await cp(resolve(packageRoot, extra), join(stagingDirectory, extra), {
      recursive: extra.endsWith("/"),
    })
  }

  for (const [subpath, target] of Object.entries(manifest.exports)) {
    if (typeof target === "string") continue
    const next = Object.fromEntries(
      Object.entries(target).filter(
        ([, path]) => !isTypeScriptImplementation(path),
      ),
    )
    if (Object.keys(next).length === 0) delete manifest.exports[subpath]
    else manifest.exports[subpath] = next
  }
  if (isPluginPackage(packageName)) {
    delete manifest.private
    const publicDependencies: Record<string, string> = {}
    for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
      if (name.startsWith("@pf/") || version.startsWith("workspace:")) continue
      publicDependencies[name] = version
    }
    const publicPeerDependencies = Object.fromEntries(
      Object.entries(manifest.peerDependencies ?? {}).filter(
        ([name, version]) =>
          !name.startsWith("@pf/") && !version.startsWith("workspace:"),
      ),
    )
    manifest.peerDependencies = {
      ...publicPeerDependencies,
      processfocus: manifest.version,
      ...(packageName === "@processfocus/plugin-google-drive" ||
      packageName === "@processfocus/plugin-resend" ||
      packageName === "@processfocus/plugin-resend-inbox"
        ? {
            "@processfocus/runtime": manifest.version,
          }
        : {}),
    }
    manifest.dependencies = publicDependencies
  } else {
    manifest.dependencies = Object.fromEntries(
      Object.entries(manifest.dependencies ?? {}).map(([name, version]) => [
        name,
        version.startsWith("workspace:") && packageRoots.has(name)
          ? manifest.version
          : version,
      ]),
    )
  }
  delete manifest.devDependencies
  await writeFile(
    join(stagingDirectory, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )

  const pack = Bun.spawnSync(
    ["bun", "pm", "pack", "--destination", outputDirectory, "--ignore-scripts"],
    { cwd: stagingDirectory, stdout: "pipe", stderr: "pipe" },
  )
  if (pack.exitCode !== 0) {
    throw new Error(pack.stderr.toString())
  }
} finally {
  await cleanupTempPath(stagingDirectory)
}

const tarballName = (await readdir(outputDirectory)).find(
  (file) => file === `${packageFilePrefix}-${manifest.version}.tgz`,
)
if (!tarballName) throw new Error(`No tarball was produced for ${packageName}`)
const tarball = join(outputDirectory, tarballName)
const unpacked = resolve(
  "dist/package-inspection",
  packageName.replace("/", "-"),
)
await rm(unpacked, { recursive: true, force: true })
await mkdir(unpacked, { recursive: true })

const extract = Bun.spawnSync(["tar", "-xzf", tarball, "-C", unpacked], {
  stdout: "pipe",
  stderr: "pipe",
})
if (extract.exitCode !== 0) throw new Error(extract.stderr.toString())

const packageDirectory = join(unpacked, "package")
const files: string[] = []
const walk = async (directory: string): Promise<void> => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await walk(path)
    else files.push(path.slice(packageDirectory.length + 1))
  }
}
await walk(packageDirectory)

const packedFiles = new Set(files)
for (const required of [
  "package.json",
  "README.md",
  "LICENSE.md",
  ...sourceFiles,
]) {
  if (!packedFiles.has(required)) throw new Error(`${required} is missing`)
}
const extraPrefixes = EXTRA_PACKED_PREFIXES[packageName] ?? []
const unexpected = files.filter(
  (file) =>
    !["package.json", "README.md", "LICENSE.md"].includes(file) &&
    !file.startsWith("dist/") &&
    !sourceFiles.has(file) &&
    !extraPrefixes.some((prefix) => file === prefix || file.startsWith(prefix)),
)
if (unexpected.length > 0) {
  throw new Error(`Unexpected packed files: ${unexpected.join(", ")}`)
}

for (const file of files) {
  assertDashboardPackageFile(
    file,
    /\.(?:json|[cm]?[jt]sx?)$/.test(file)
      ? await readFile(join(packageDirectory, file), "utf8")
      : undefined,
  )
}

const commonForbiddenReferences = [
  resolve("."),
  '"sourcesContent":',
  "processfocus/internal/",
  ...PRIVATE_SOURCE_PROJECT_ROOTS,
]
const distributionOnlyForbiddenReferences = ["../packages/", "../runtime/"]
const unpublishedImport = /(?:from|import)\s*\(?\s*["']@pf\//
// The reference source retains aliases to public-source workspace packages.
// Only the compiled distribution is expected to run outside the workspace.
const publicWorkspaceNames = new Set(
  (
    await Promise.all(
      PUBLIC_SOURCE_PROJECT_ROOTS.map(async (root) => {
        const file = Bun.file(resolve(root, "package.json"))
        if (!(await file.exists())) return undefined
        const value: unknown = await file.json()
        return isRecord(value) ? value["name"] : undefined
      }),
    )
  ).filter((name) => typeof name === "string"),
)
const workspaceDependency = /"[^"]+"\s*:\s*"workspace:/
for (const file of files.filter((path) =>
  /\.(?:json|map|[cm]?[jt]sx?|md|css)$/.test(path),
)) {
  const content = await readFile(join(packageDirectory, file), "utf8")
  const isReferenceSource = sourceFiles.has(file)
  if (workspaceDependency.test(content)) {
    throw new Error(`${file} contains a workspace dependency`)
  }
  for (const pattern of isReferenceSource
    ? commonForbiddenReferences
    : [...commonForbiddenReferences, ...distributionOnlyForbiddenReferences]) {
    if (content.includes(pattern)) {
      throw new Error(`${file} contains forbidden reference ${pattern}`)
    }
  }
  if (
    content.includes('Context.Tag("./') ||
    content.includes('Context.Service("./')
  ) {
    throw new Error(
      `${file} rewrote an Effect service identifier to a file path`,
    )
  }
  if (file.startsWith("dist/internal/")) {
    throw new Error(`${file} vendors an unpublished host or workspace module`)
  }
  if (file.startsWith("dist/") && content.includes("@pf/")) {
    throw new Error(`${file} contains a private @pf/ implementation identifier`)
  }
  if (isReferenceSource) {
    for (const { fileName } of ts.preProcessFile(content, true, true)
      .importedFiles) {
      if (
        fileName.startsWith("@pf/") &&
        !publicWorkspaceNames.has(fileName.split("/", 2).join("/"))
      ) {
        throw new Error(
          `${file} imports a non-public workspace package: ${fileName}`,
        )
      }
      if (/^\.{1,2}(?:\/|$)/.test(fileName)) {
        const target = join(packageRoot, dirname(file), fileName)
        if (
          !PUBLIC_SOURCE_PROJECT_ROOTS.some(
            (root) => target === root || target.startsWith(`${root}/`),
          )
        ) {
          throw new Error(`${file} imports outside public source: ${fileName}`)
        }
      }
    }
  } else if (unpublishedImport.test(content)) {
    throw new Error(`${file} contains unpublished @pf/ import`)
  }
}

const packedManifest = JSON.parse(
  await readFile(join(packageDirectory, "package.json"), "utf8"),
) as { exports: Record<string, string | Record<string, string>> }
for (const [subpath, target] of Object.entries(packedManifest.exports)) {
  const targets = typeof target === "string" ? [target] : Object.values(target)
  for (const path of targets) {
    const file = path.replace(/^\.\//, "")
    if (file.startsWith("src/") || isTypeScriptImplementation(path)) {
      throw new Error(`${subpath} exports TypeScript source ${path}`)
    }
    if (!packedFiles.has(file)) {
      throw new Error(`${subpath} export target ${path} is missing`)
    }
  }
}

console.log(tarball)
