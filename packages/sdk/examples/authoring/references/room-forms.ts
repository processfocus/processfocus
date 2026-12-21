import { Schema as S } from "effect"
import {
  BooleanField,
  LookupField,
  NumberFieldFrom,
  NumberFromString,
  RadioField,
  ReadOnly,
  TextField,
  TextFieldFrom,
  withFormRules,
} from "processfocus/forms"

export const roomDetails = S.Struct({
  code: ReadOnly(TextField({ label: "Code" })),
  title: ReadOnly(TextField({ label: "Room" })),
})
export const reservation = withFormRules(
  S.Struct({
    roomId: LookupField({ label: "Room", mode: "server" }),
    seats: NumberFieldFrom(
      NumberFromString.check(S.isInt(), S.isGreaterThan(0)),
      {
        label: "Seats",
        required: true,
      },
    ),
    layout: S.optional(TextFieldFrom(S.Trim, { label: "Setup instructions" })),
  }),
  (v) => {
    const large = v.seats !== undefined && v.seats > 20
    return { layout: { hidden: !large, required: large } }
  },
)

export const review = withFormRules(
  S.Struct({
    setupInstructions: ReadOnly(TextField({ label: "Room setup" })),
    requestedRoom: TextField({ label: "Requested room" }),
    choice: RadioField({
      label: "Decision",
      options: [
        { value: "ok", label: "Accept" },
        { value: "back", label: "Return" },
      ],
    }),
  }),
  () => ({ requestedRoom: { disabled: true } }),
)

export const receipt = S.Struct({
  referenceText: ReadOnly(TextField({ label: "Reference" })),
  confirmed: BooleanField({
    label: "I received the reference",
    required: true,
  }),
})

// Separate example: an editable directory. The detail struct and the update
// result must include every output column, including the hidden ID.
const title = TextFieldFrom(S.Trim.check(S.isNonEmpty()), { label: "Room" })
export const directoryEntry = S.Struct({
  code: TextFieldFrom(S.Trim.check(S.isNonEmpty()), { label: "Code" }),
  title,
})
export const directoryEdit = withFormRules(
  S.Struct({
    id: ReadOnly(TextField({ label: "ID" })),
    code: ReadOnly(TextField({ label: "Code" })),
    title,
  }),
  () => ({ id: { hidden: true } }),
)
