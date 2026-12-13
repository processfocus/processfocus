import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"

export const cleanupTestDatabase = (dbPath: string): void => {
  for (const suffix of ["", "-wal", "-shm", "-tshm", "-twal"]) {
    cleanupTempPathSync(`${dbPath}${suffix}`, { force: true })
  }
}
