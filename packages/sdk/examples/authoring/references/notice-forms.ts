// Browser module. Separate keys preserve both reviewers' decisions in history.
import { Schema as S } from "effect"
import {
  RadioField,
  ReadOnly,
  TextField,
  TextFieldFrom,
  withFormRules,
} from "processfocus/forms"

export const notice = S.Struct({
  headline: TextFieldFrom(S.Trim.check(S.isNonEmpty()), { label: "Headline" }),
  audience: RadioField({
    label: "Audience",
    options: [
      { value: "team", label: "Internal" },
      { value: "public", label: "Public" },
    ],
  }),
})

const headlineText = ReadOnly(TextField({ label: "Headline" }))
const decision = RadioField({
  label: "Decision",
  options: [
    { value: "yes", label: "Release" },
    { value: "no", label: "Return" },
  ],
})
const note = S.optional(TextFieldFrom(S.Trim, { label: "Changes required" }))
const whenReturned = (value: string | undefined) => ({
  hidden: value !== "no",
  required: value === "no",
})

export const edit = withFormRules(
  S.Struct({ headlineText, editChoice: decision, editNote: note }),
  (v) => ({ editNote: whenReturned(v.editChoice) }),
)
export const legal = withFormRules(
  S.Struct({ headlineText, legalChoice: decision, legalNote: note }),
  (v) => ({ legalNote: whenReturned(v.legalChoice) }),
)
export const result = S.Struct({
  headlineText,
  verdict: ReadOnly(TextField({ label: "Outcome" })),
})
