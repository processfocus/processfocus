import type { DateTime } from "effect"
import { type Classification, DataClass as FieldClass } from "@pf/form-schema"

export const DataClass = {
  ...FieldClass,
  TodoId: "TodoId",
  CreatedAt: "CreatedAt",
  UpdatedAt: "UpdatedAt",
  SoftDelete: "SoftDelete",
} as const
export type DataClass = (typeof DataClass)[keyof typeof DataClass]

// Use Drizzle's type metadata without loading a database driver in the public SDK.
type DrizzleTable = {
  readonly _: {
    readonly brand: "Table"
    readonly columns: Record<string, { readonly dataType: string }>
  }
}
type ColumnClass<C> = C extends { dataType: "string" }
  ? Classification | "TodoId"
  : C extends { dataType: "number int53" }
    ? "RecordId"
    : C extends { dataType: "boolean" }
      ? "SoftDelete"
      : C extends
            | { dataType: "object date" }
            | {
                dataType: "custom"
                _: { data: DateTime.Utc; driverParam: number }
              }
        ? "CreatedAt" | "UpdatedAt"
        : never
type Classes<T extends DrizzleTable> = {
  [K in keyof T["_"]["columns"]]: ColumnClass<T["_"]["columns"][K]>
}

export type TableClassification =
  | { readonly table: DrizzleTable; readonly rows: "none" }
  | {
      readonly table: DrizzleTable
      readonly rows: "masked"
      readonly columns: Readonly<Record<string, DataClass | Classification>>
    }

export const classifyTable = <T extends DrizzleTable, C extends Classes<T>>(
  table: T,
  columns: C & Record<Exclude<keyof C, keyof Classes<T>>, never>,
): TableClassification => ({ table, rows: "masked", columns })

export const excludeTable = (table: DrizzleTable): TableClassification => ({
  table,
  rows: "none",
})
