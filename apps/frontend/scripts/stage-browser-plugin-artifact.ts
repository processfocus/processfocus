import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs"
import { resolve, sep } from "node:path"

export const stageVerifiedBrowserPluginArtifact = (options: {
  readonly identity: string
  readonly artifactPath: string
  readonly artifactPathField: "path" | "preparation.path"
  readonly artifactRoot: string
  readonly expectedSha256: string
  readonly outputDirectory: string
  readonly realArtifactRoot: string
  readonly stagedExtension: ".css" | ".js"
}): string => {
  const resolvedArtifactPath = resolve(
    options.artifactRoot,
    options.artifactPath,
  )
  if (!resolvedArtifactPath.startsWith(`${options.artifactRoot}${sep}`)) {
    throw new Error(
      `browser plugin "${options.identity}" ${options.artifactPathField} escapes the artifact root: ${options.artifactPath}`,
    )
  }
  if (!existsSync(resolvedArtifactPath)) {
    const artifactKind =
      options.artifactPathField === "path" ? "file" : "preparation file"
    throw new Error(
      `browser plugin "${options.identity}" ${artifactKind} is missing: ${options.artifactPath}`,
    )
  }

  const realArtifactPath = realpathSync(resolvedArtifactPath)
  if (!realArtifactPath.startsWith(`${options.realArtifactRoot}${sep}`)) {
    throw new Error(
      `browser plugin "${options.identity}" ${options.artifactPathField} escapes the artifact root through a symbolic link: ${options.artifactPath}`,
    )
  }
  if (!statSync(realArtifactPath).isFile()) {
    throw new Error(
      `browser plugin "${options.identity}" ${options.artifactPathField} is not a file: ${options.artifactPath}`,
    )
  }

  const actualSha256 = createHash("sha256")
    .update(readFileSync(realArtifactPath))
    .digest("hex")
  if (actualSha256 !== options.expectedSha256) {
    const artifactKind =
      options.artifactPathField === "path" ? "" : "preparation "
    throw new Error(
      `browser plugin "${options.identity}" ${artifactKind}integrity mismatch for ${options.artifactPath}: expected ${options.expectedSha256}, got ${actualSha256}`,
    )
  }

  mkdirSync(options.outputDirectory, { recursive: true })
  const stagedPath = resolve(
    options.outputDirectory,
    `${options.expectedSha256}${options.stagedExtension}`,
  )
  // A watched organisation build usually leaves most form artifacts unchanged.
  // Avoid needlessly invalidating Next's compiled modules for those files.
  if (
    !existsSync(stagedPath) ||
    createHash("sha256").update(readFileSync(stagedPath)).digest("hex") !==
      options.expectedSha256
  ) {
    copyFileSync(realArtifactPath, stagedPath)
  }
  return stagedPath
}
