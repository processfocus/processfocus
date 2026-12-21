// Two successive reviews with a single final task. Put both notice files in src/.
import { Effect } from "effect"
import { Form, type OrgUnit, Process, type Role } from "processfocus"
import { edit, legal, notice, result } from "./notice-forms"

const entrypoint = "src/notice-forms.ts"
const headline = (s: { headline: string }) => ({
  headlineText: { default: s.headline },
})

// Field state and server validation have separate entry points.
const requireNote = (choice: string, note?: string) =>
  Effect.succeed(
    choice === "no" && !note ? "Explain what needs to change" : undefined,
  )

// The second review may be absent at the join. The first one is always present.
// Test both paths: the state seen by the last Form is the accumulated flat record.
function verdict(s: {
  audience: string
  editChoice: string
  editNote?: string
  legalChoice?: string
  legalNote?: string
}) {
  if (s.editChoice === "no") return `Editor returned: ${s.editNote}`
  if (s.legalChoice === "no") return `Legal returned: ${s.legalNote}`
  if (
    s.editChoice === "yes" &&
    (s.audience === "team" || s.legalChoice === "yes")
  )
    return "Approved"
  return "Review incomplete"
}

export function addNotices(
  unit: OrgUnit,
  author: Role,
  editor: Role,
  counsel: Role,
) {
  const process = new Process(unit, "notices", {
    name: "Release notice",
    purpose: "Check public notices",
  })
  const submit = new Form(process, "submit", {
    name: "Propose notice",
    role: author,
    form: notice,
    browser: { entrypoint, exportName: "notice" },
  })
  const proposed = process.start(submit)
  const first = new Form(proposed, "edit", {
    name: "Editorial review",
    role: editor,
    form: edit,
    browser: { entrypoint, exportName: "edit" },
    validate: ({ editChoice, editNote }) => requireNote(editChoice, editNote),
    bindings: headline,
    summary: (s) => ({ Headline: s.headline, Audience: s.audience }),
  })
  const edited = proposed.next(first)
  const second = new Form(edited, "legal", {
    name: "Legal review",
    role: counsel,
    form: legal,
    browser: { entrypoint, exportName: "legal" },
    bindings: headline,
    validate: ({ legalChoice, legalNote }) =>
      requireNote(legalChoice, legalNote),
  })
  const outcome = new Form(edited, "result", {
    name: "Acknowledge result",
    role: author,
    form: result,
    browser: { entrypoint, exportName: "result" },
    assignee: (_, ctx) => ctx.process.startStep.providerUser.id,
    bindings: (s) => ({ ...headline(s), verdict: { default: verdict(s) } }),
  })
  const checked = edited.next(second, {
    condition: {
      fn: (s) => s.editChoice === "yes" && s.audience === "public",
      text: "Approved for public release",
    },
  })
  const joined = edited.elseNext(outcome)
  checked.next(outcome)
  joined.end()
  return { process, submit, first, second, outcome }
}
