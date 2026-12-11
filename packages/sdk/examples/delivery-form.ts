import { Schema } from "effect"
import { RadioField, TextField, withFormRules } from "processfocus/forms"

export const deliveryForm = withFormRules(
  Schema.Struct({
    method: RadioField({
      label: "Fulfilment method",
      options: [
        { value: "pickup", label: "Pickup" },
        { value: "delivery", label: "Delivery" },
      ],
    }),
    address: Schema.optional(TextField({ label: "Delivery address" })),
  }),
  ({ method }) => ({
    address: {
      hidden: method !== "delivery",
      required: method === "delivery",
    },
  }),
)
