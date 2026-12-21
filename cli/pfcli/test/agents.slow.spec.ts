import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cleanupTempPathSync } from "../../../scripts/test-temp.mjs"
import { findPackedTarball } from "./packed-tarball"
import { expect, it } from "bun:test"

const run = (cwd: string, ...args: string[]) => {
  const result = spawnSync("bun", args, { cwd, encoding: "utf8" })
  return { status: result.status, output: result.stdout + result.stderr }
}

it.each(["isolated", "hoisted"])(
  "configures only the current app with the %s linker",
  (linker) => {
    const root = mkdtempSync(join(tmpdir(), "pfcli-agents-"))
    try {
      const app = join(root, "apps/pf")
      const sibling = join(root, "apps/other")
      mkdirSync(app, { recursive: true })
      mkdirSync(sibling)
      const packed = (name: string) => `file:${findPackedTarball(name)}`
      const dependencies = {
        processfocus: packed("processfocus"),
        "@processfocus/cli": packed("processfocus-cli"),
      }
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({
          private: true,
          workspaces: ["apps/*"],
          overrides: {
            ...dependencies,
            "@processfocus/runtime": packed("processfocus-runtime"),
            "@processfocus/cloud-deploy": packed("processfocus-cloud-deploy"),
            "@processfocus/hosting-contract": packed(
              "processfocus-hosting-contract",
            ),
          },
        }),
      )
      writeFileSync(
        join(app, "package.json"),
        JSON.stringify({ name: "pf", dependencies }),
      )
      const install = run(root, "install", "--linker", linker)
      expect(install.status, install.output).toBe(0)

      const file = join(app, "AGENTS.md")
      const others = [root, sibling].map((dir) => join(dir, "AGENTS.md"))
      for (const path of others) writeFileSync(path, "# Keep")
      const init = () => {
        const result = run(app, "run", "pfcli", "agents", "init")
        expect(result.status, result.output).toBe(0)
        return result.output
      }
      const template = readFileSync(
        Bun.resolveSync("processfocus/templates/AGENTS.md", app),
        "utf8",
      )
      expect(init()).toContain("created")
      expect(readFileSync(file, "utf8")).toBe(template)
      const guideCommand = template.match(/`bun -p '([^']+)'`/)?.[1]
      expect(guideCommand).toBeDefined()
      const guide = run(app, "-p", guideCommand!)
      expect(guide.output.trim()).toBe(
        Bun.resolveSync("processfocus/AGENTS.md", app),
      )

      for (const { local, closing = "" } of [
        { local: "# Local\n\n```md\n## Process Focus\n```" },
        { local: "> ## Process Focus\n\n- ## Process Focus" },
        { local: "````sh\necho hello", closing: "````\n\n" },
        { local: "<!-- Local note", closing: "-->\n\n" },
      ]) {
        writeFileSync(file, local)
        expect(init()).toContain("extended")
        const extended = readFileSync(file, "utf8")
        expect(extended).toBe(`${local}\n\n${closing}${template}`)
        expect(init()).toContain("already configured")
        expect(readFileSync(file, "utf8")).toBe(extended)
      }
      for (const heading of [
        "## Process Focus ##",
        "## Process Focus <!-- customised -->",
      ]) {
        const edited = `# Local\n\n${heading}\n\nCustom instructions`
        writeFileSync(file, edited)
        expect(init()).toContain("already configured")
        expect(readFileSync(file, "utf8")).toBe(edited)
      }
      for (const path of others)
        expect(readFileSync(path, "utf8")).toBe("# Keep")

      const external = mkdtempSync(join(tmpdir(), "pfcli-no-sdk-"))
      try {
        const cli = join(
          Bun.resolveSync("@processfocus/cli/package.json", app),
          "../dist/main.mjs",
        )
        const existing = join(external, "AGENTS.md")
        writeFileSync(existing, "# Keep")
        const sdk = join(external, "node_modules/processfocus")
        for (const missing of ["sdk", "template"]) {
          if (missing === "template") {
            mkdirSync(sdk, { recursive: true })
            writeFileSync(join(sdk, "package.json"), '{"name":"processfocus"}')
          }
          const result = run(external, cli, "agents", "init")
          expect(result.status, result.output).toBe(1)
          expect(result.output).toContain("Install or update processfocus")
          expect(readFileSync(existing, "utf8")).toBe("# Keep")
        }
      } finally {
        cleanupTempPathSync(external)
      }
    } finally {
      cleanupTempPathSync(root)
    }
  },
)
