import { Schema } from "effect"
import { DataClass, classifiedAs } from "@pf/form-schema"

export const deadlineStartForm = Schema.Struct({
  subject: Schema.String.pipe(classifiedAs(DataClass.FreeText)),
})
export const deadlineCompleteForm = Schema.Struct({
  acknowledged: Schema.Boolean.pipe(classifiedAs(DataClass.Category)),
})
export const deadlineManagerForm = Schema.Struct({
  managerDecision: Schema.String.pipe(classifiedAs(DataClass.FreeText)),
})
