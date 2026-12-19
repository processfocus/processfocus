// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import { BooleanField, DataClass } from "@pf/form-schema"

export const procurementApprovalForm = ES.Struct({
  procurementApproved: BooleanField({
    classification: DataClass.Category,
    label: "LGTM",
    required: true,
  }),
})

export const purchaseForm = ES.Struct({
  completed: BooleanField({
    classification: DataClass.Category,
    label: "I confirm the purchase has been made",
  }),
})
