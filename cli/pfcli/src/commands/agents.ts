import { appendFileSync, lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Effect } from "effect"
import { CliError } from "../errors"

const hasProcessFocusSection = (markdown: string): boolean => {
  // Keep only matching headings that survive their enclosing block.
  const skip = () => ""
  const headings = Bun.markdown.render(markdown, {
    heading(text, { level }) {
      const title = text.replace(/<!--.*?-->/gs, "").trim()
      return level === 2 && title === "Process Focus" ? title : ""
    },
    blockquote: skip,
    list: skip,
    paragraph: skip,
    code: skip,
    html: skip,
    table: skip,
    hr: skip,
  })
  return headings.includes("Process Focus")
}

export const setupAgents = (
  directory: string,
): Effect.Effect<"created" | "extended" | "already configured", CliError> =>
  Effect.try({
    try: () => {
      const template = readFileSync(
        Bun.resolveSync("processfocus/templates/AGENTS.md", directory),
        "utf8",
      )
      if (!hasProcessFocusSection(template))
        throw new Error("Missing ## Process Focus section")
      return template
    },
    catch: (cause) =>
      new CliError({
        message: `Cannot load processfocus/templates/AGENTS.md. Install or update processfocus in ${directory} and retry.`,
        cause,
      }),
  }).pipe(
    Effect.flatMap((template) =>
      Effect.try({
        try: () => {
          const file = join(directory, "AGENTS.md")
          const stat = lstatSync(file, { throwIfNoEntry: false })
          if (!stat) {
            writeFileSync(file, template, { flag: "wx" })
            return "created" as const
          }
          if (!stat.isFile()) throw new Error(`${file} is not a regular file`)
          const current = readFileSync(file, "utf8")
          if (hasProcessFocusSection(current))
            return "already configured" as const

          const newline = current.includes("\r\n") ? "\r\n" : "\n"
          const spacing =
            !current || /\r?\n\r?\n$/.test(current)
              ? ""
              : current.endsWith("\n")
                ? newline
                : newline.repeat(2)
          let addition = spacing + template
          if (!hasProcessFocusSection(current + addition)) {
            // An open fence or comment can consume the rest of the document.
            // Only append a terminator if it makes the section visible.
            const fences = current.match(/`{3,}|~{3,}/g) ?? []
            const closer = ["-->", ...new Set(fences)].find((end) =>
              hasProcessFocusSection(
                current + spacing + end + newline.repeat(2) + template,
              ),
            )
            if (!closer)
              throw new Error(
                "Close the open Markdown block in AGENTS.md and retry.",
              )
            addition = spacing + closer + newline.repeat(2) + template
          }
          appendFileSync(file, addition)
          return "extended" as const
        },
        catch: (cause) =>
          new CliError({
            message: `Cannot update AGENTS.md in ${directory}: ${String(cause)}`,
            cause,
          }),
      }),
    ),
  )
