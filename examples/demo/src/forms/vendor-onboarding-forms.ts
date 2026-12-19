// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import { DataClass, classifiedAs } from "@pf/form-schema"

export const submitVendorForm = ES.Struct({
  vendor_name: ES.String.pipe(classifiedAs(DataClass.FreeText)),
})

export const approveVendorForm = ES.Struct({})
