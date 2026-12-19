// Public executable definitions; runtime callbacks stay in the process module.
import { Schema as ES } from "effect"
import { DataClass, FormReadOnly, classifiedAs } from "@pf/form-schema"

export const purchaseOrdersForm = ES.Struct({
  id: ES.String.pipe(classifiedAs(DataClass.RecordId)).annotate({
    title: "ID",
    [FormReadOnly]: true,
  }),
  item: ES.String.pipe(classifiedAs(DataClass.FreeText)).annotate({
    title: "Item",
  }),
  price: ES.Number.pipe(classifiedAs(DataClass.Quantity)).annotate({
    title: "Price",
  }),
})
