import { rmSync } from "node:fs"
import { rm } from "node:fs/promises"

// Ephemeral CI runners discard the whole filesystem. Only use these for
// disposable fixtures, never for resetting shared state or releasing locks.
export const cleanupTempPathsLocally = process.env.CI === undefined

export function registerCdkTestCleanup(assembly, afterSuite) {
  if (cleanupTempPathsLocally) {
    // Bun does not reliably run CDK's process exit hook.
    afterSuite(assembly.cleanupTemporaryDirectories)
  } else {
    // CDK's own exit listener also calls this static method in the test process.
    assembly.cleanupTemporaryDirectories = () => {}
  }
}

const directory = { recursive: true, force: true }

export function cleanupTempPathSync(path, options = directory) {
  if (cleanupTempPathsLocally) rmSync(path, options)
}

export async function cleanupTempPath(path, options = directory) {
  if (cleanupTempPathsLocally) await rm(path, options)
}
