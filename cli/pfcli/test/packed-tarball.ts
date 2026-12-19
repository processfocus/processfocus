import { readdirSync } from "node:fs"
import { join, resolve } from "node:path"

const WORKSPACE_ROOT = resolve(__dirname, "..", "..", "..")

export const findPackedTarball = (packagePrefix: string) => {
  const packageDirectory = join(WORKSPACE_ROOT, "dist/packages", packagePrefix)
  const tarballs = readdirSync(packageDirectory).filter(
    (file) => file.startsWith(`${packagePrefix}-`) && file.endsWith(".tgz"),
  )
  const tarball = tarballs.at(0)
  if (tarballs.length !== 1 || tarball === undefined) {
    throw new Error(
      `Expected one ${packagePrefix} tarball in ${packageDirectory}, found ${tarballs.length}`,
    )
  }
  return join(packageDirectory, tarball)
}
