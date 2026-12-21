import { access, rm } from "node:fs/promises"
import { join, relative, resolve } from "node:path"
import { $ } from "bun"
import ts from "typescript"

// Select every library source, including subpath exports unreachable from
// index.ts. Each build writes only its own package's distribution.
const config = ts.getParsedCommandLineOfConfigFile(
  resolve("tsconfig.lib.json"),
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(error) {
      throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"))
    },
  },
)
if (!config || config.errors.length) {
  throw new Error(
    config?.errors
      .map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n"))
      .join("\n") ?? "Cannot read tsconfig.lib.json",
  )
}

const sources = config.fileNames.filter((file) => !file.endsWith(".d.ts"))
for (const file of sources) {
  if (!relative(".", file).startsWith("src/")) {
    throw new Error(`Distribution source outside src/: ${file}`)
  }
  if (/\.(?:spec|test)\.[cm]?tsx?$/.test(file)) {
    throw new Error(`Exclude test source from tsconfig.lib.json: ${file}`)
  }
}
await rm("dist", { recursive: true, force: true })
await $`bun build --target bun --no-bundle --dts --tsconfig-override=tsconfig.lib.json --root src --outdir dist ${sources}`

// Catch incomplete emits before Nx caches them or starts dependent builds.
for (const source of sources) {
  const stem = relative("src", source).replace(/\.tsx?$/, "")
  await access(join("dist", `${stem}.js`))
  await access(join("dist", `${stem}.d.ts`))
}
