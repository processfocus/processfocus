import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"

export default function setupPasskeyDevices() {
  const directory = mkdtempSync(join(tmpdir(), "pf-dashboard-passkeys-"))
  process.env["FRONTEND_E2E_PASSKEY_DIRECTORY"] = directory
  return () => cleanupTempPathSync(directory)
}
