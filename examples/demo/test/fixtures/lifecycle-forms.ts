import { Schema } from "effect"
import { DataClass, classifiedAs } from "@pf/form-schema"

export const controlForm = Schema.Struct({
  control: Schema.String.pipe(classifiedAs(DataClass.FreeText)),
})
export const dateForm = Schema.Struct({
  date: Schema.String.pipe(classifiedAs(DataClass.FreeText)),
})
export const emptyForm = Schema.Struct({})
