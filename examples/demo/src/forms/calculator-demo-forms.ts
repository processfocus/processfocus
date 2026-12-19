// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import {
  DataClass,
  NumberFieldFrom,
  NumberFromString,
  TextField,
} from "@pf/form-schema"

export const enterNumbersForm = ES.Struct({
  email: TextField({ classification: DataClass.Email, label: "Email" }),
  a: NumberFieldFrom(NumberFromString, {
    classification: DataClass.Quantity,
    label: "First number",
    required: true,
  }),
  b: NumberFieldFrom(NumberFromString, {
    classification: DataClass.Quantity,
    label: "Second number",
    required: true,
  }),
})

export const showResultForm = ES.Struct({
  firstNumber: TextField({
    classification: DataClass.FreeText,
    label: "First number",
    readOnly: true,
  }),
  secondNumber: TextField({
    classification: DataClass.FreeText,
    label: "Second number",
    readOnly: true,
  }),
  sum: TextField({
    classification: DataClass.FreeText,
    label: "Sum",
    readOnly: true,
  }),
})
