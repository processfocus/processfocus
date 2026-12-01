import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

// Playwright runs on Node. Only fixture setup/cleanup uses the local Turso layer.
export function runSchoolFixtureSql(
  code: string,
  args: readonly string[],
): void {
  const base = new URL(process.env["BASE_URL"] ?? "http://invalid")
  const marker = process.env["SCHOOL_E2E_RUNTIME_FILE"]
  if (!marker || !["localhost", "127.0.0.1"].includes(base.hostname)) {
    throw new Error("School fixtures require the disposable local runtime")
  }
  const org = readFileSync(marker, "utf8")
  if (!org.startsWith(join(tmpdir(), "pf-temp-org-school-"))) {
    throw new Error("Refusing to seed a non-disposable school database")
  }
  execFileSync(
    "bun",
    [
      "-e",
      `
        import { Effect } from "effect";
        import { SqlClient } from "effect/sql/SqlClient";
        import { makeTursoLive } from "./packages/layer-turso-local/src/index.ts";
        const [file, ...args] = process.argv.slice(1);
        process.env.SQLITE_DATABASE_PATH = file;
        await Effect.runPromise(Effect.gen(function* () {
          const db = yield* SqlClient;
          ${code}
        }).pipe(Effect.provide(makeTursoLive({ busy_timeout: 5000 }))));
      `,
      resolve(org, "db/pf.db"),
      ...args,
    ],
    { timeout: 10_000, cwd: resolve(__dirname, "../../../..") },
  )
}
