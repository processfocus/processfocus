import { Schema } from "effect"
import { DataClass, LookupField } from "@pf/form-schema"

export const dependentLookupsForm = Schema.Struct({
  region: LookupField({
    classification: DataClass.RecordId,
    label: "Region",
    mode: "local",
    maxItems: 2,
  }),
  depot: LookupField({
    classification: DataClass.RecordId,
    label: "Depot",
    mode: "local",
    maxItems: 30,
  }),
  recipient: LookupField({
    classification: DataClass.RecordId,
    label: "Recipient",
    mode: "server",
  }),
})
