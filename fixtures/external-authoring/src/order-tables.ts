import { customType, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { DateTime } from "effect"
import {
  DataClass,
  classifyTable,
  excludeTable,
} from "processfocus/classification"

export const student = sqliteTable("student", {
  id: text("id").primaryKey(),
  firstName: text("given").notNull(),
  lastName: text("surname").notNull(),
  email: text("email").notNull(),
})

export const studentClassification = classifyTable(student, {
  id: DataClass.RecordId,
  firstName: DataClass.FirstName,
  lastName: DataClass.LastName,
  email: DataClass.Email,
})

const effectDateTime = customType<{ data: DateTime.Utc; driverData: number }>({
  dataType: () => "real",
  toDriver: (value) => DateTime.toEpochMillis(value) / 86400000 + 2440587.5,
  fromDriver: (value) => DateTime.makeUnsafe((value - 2440587.5) * 86400000),
})
export const order = sqliteTable("sales_order", {
  id: integer("id").primaryKey(),
  customerEmail: text("dispatch_destination", { length: 255 }),
  createdBy: text("created_by").notNull(),
  createdAt: effectDateTime("created_at").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }),
  _deleted: integer("_deleted", { mode: "boolean" }).notNull(),
})
export const orderClassification = classifyTable(order, {
  id: DataClass.RecordId,
  customerEmail: DataClass.Email,
  createdBy: DataClass.RecordId,
  createdAt: DataClass.CreatedAt,
  updatedAt: DataClass.UpdatedAt,
  _deleted: DataClass.SoftDelete,
})

export const outbox = sqliteTable("outbox", { body: text("body") })
export const excluded = excludeTable(outbox)
