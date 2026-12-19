import { Schema } from "effect"
import {
  BooleanField,
  DataClass,
  LookupField,
  NumberFieldFrom,
  NumberFromString,
  TextField,
  TextFieldFrom,
  Wrapper,
} from "@pf/form-schema"

/** Public executable definition; database checks belong in purchase-request.ts. */
export const purchaseRequestForm = Schema.Struct({
  referenceOrderId: Schema.optional(
    LookupField({
      classification: DataClass.RecordId,
      label: "Reference purchase order",
      mode: "server",
    }),
  ),
  request: Wrapper({
    item: TextFieldFrom(
      Schema.Trim.check(
        Schema.isMinLength(1, { message: "Enter an item to purchase" }),
      ),
      { classification: DataClass.FreeText, label: "Item" },
    ),
    value: NumberFieldFrom(
      NumberFromString.check(
        Schema.isGreaterThan(0, { message: "Value must be greater than zero" }),
      ),
      { classification: DataClass.Quantity, label: "Value" },
    ),
  }),
})

export const purchaseApprovalForm = Schema.Struct({
  item: TextField({
    classification: DataClass.FreeText,
    label: "Item to approve",
    readOnly: true,
  }),
  cost: TextField({
    classification: DataClass.FreeText,
    label: "Cost",
    readOnly: true,
  }),
  check: BooleanField({
    classification: DataClass.Category,
    label: "I approve",
    required: true,
  }),
})
