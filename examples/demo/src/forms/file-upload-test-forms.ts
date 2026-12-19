import { Schema } from "effect"
import { DataClass, FileField } from "@pf/form-schema"

export const testDocumentsId = "test-documents"
export const uploadDocumentForm = Schema.Struct({
  fileId: FileField({
    classification: DataClass.RecordId,
    label: "Document",
    documentStore: { node: { path: `/${testDocumentsId}` } },
  }),
})
