import { DataClass, classifyTable } from "processfocus/classification"
import { order } from "./order-tables.js"

const fields = {
  id: DataClass.RecordId,
  customerEmail: DataClass.Email,
  createdAt: DataClass.CreatedAt,
  updatedAt: DataClass.UpdatedAt,
  _deleted: DataClass.SoftDelete,
}
// @ts-expect-error audit column is required
classifyTable(order, fields)
const complete = { ...fields, createdBy: DataClass.RecordId }
const extra = { ...complete, oldEmail: DataClass.Email }
// @ts-expect-error stale keys must fail even through a variable
classifyTable(order, extra)
// @ts-expect-error misspelled property
classifyTable(order, { ...fields, created_by: DataClass.RecordId })
// @ts-expect-error an integer cannot take the email strategy
classifyTable(order, { ...complete, id: DataClass.Email })
// @ts-expect-error a timestamp cannot take an identifier strategy
classifyTable(order, { ...complete, updatedAt: DataClass.RecordId })
// @ts-expect-error a boolean is not a timestamp
classifyTable(order, { ...complete, _deleted: DataClass.CreatedAt })
// @ts-expect-error a text column cannot be treated as a soft-delete marker
classifyTable(order, { ...complete, customerEmail: DataClass.SoftDelete })
