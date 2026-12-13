import type { PathLike, RmOptions } from "node:fs"

export const cleanupTempPathsLocally: boolean
export function registerCdkTestCleanup(
  assembly: { cleanupTemporaryDirectories(): void },
  afterSuite: (cleanup: () => void) => void,
): void
export function cleanupTempPathSync(path: PathLike, options?: RmOptions): void
export function cleanupTempPath(
  path: PathLike,
  options?: RmOptions,
): Promise<void>
