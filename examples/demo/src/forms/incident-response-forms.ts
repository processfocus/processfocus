// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import { DataClass, classifiedAs } from "@pf/form-schema"

export const reportIncidentForm = ES.Struct({
  incident: ES.String.pipe(classifiedAs(DataClass.FreeText)),
})

export const coordinateResponseForm = ES.Struct({})
