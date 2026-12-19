// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import { BooleanField, DataClass, classifiedAs } from "@pf/form-schema"

export const submitTimeOffRequestForm = ES.Struct({
  dates: ES.String.pipe(classifiedAs(DataClass.FreeText)),
})

export const approveTimeOffForm = ES.Struct({
  approved: BooleanField({
    classification: DataClass.Category,
    label: "I approve",
    required: true,
  }),
})

export const notifyEmployeeForm = ES.Struct({})
