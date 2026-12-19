// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import { DataClass, FormLabel, classifiedAs } from "@pf/form-schema"

export const reportBugForm = ES.Struct({
  short_description: ES.String.pipe(classifiedAs(DataClass.FreeText)).annotate({
    [FormLabel]: "Summary",
  }),
  full_description: ES.String.pipe(classifiedAs(DataClass.FreeText)).annotate({
    [FormLabel]: "Description",
  }),
  urgency: ES.String.pipe(classifiedAs(DataClass.FreeText)),
})

export const reviewBugForm = ES.Struct({})
