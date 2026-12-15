import { Schema } from "effect"
import { Sensitivity as SharedSensitivity } from "processfocus/classification"
import {
  DataClass,
  EmailField,
  Sensitivity,
  TextArea,
  TextBlock,
  TextField,
  Wrapper,
} from "processfocus/forms"

export const captureOrderForm = Schema.Struct({
  orderNumber: TextField({
    label: "Order number",
    classification: DataClass.BusinessReference,
  }),
  customerName: TextField({
    label: "Customer name",
    autoComplete: "name",
    classification: DataClass.PersonName,
  }),
  customerEmail: EmailField({ label: "Customer email" }),
  deliveryInstructions: Schema.optional(
    TextArea({
      label: "Delivery instructions",
      classification: DataClass.FreeText,
      sensitivity: Sensitivity.Confidential,
    }),
  ),
})

export const wrappedOrderForm = Schema.Struct({
  order: Wrapper(captureOrderForm.fields),
  help: TextBlock("Enter the order"),
  preview: TextField({ readOnly: true }),
  team: Schema.Struct({
    mailbox: EmailField({ sensitivity: SharedSensitivity.Internal }),
  }),
})
