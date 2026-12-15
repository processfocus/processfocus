import { getColumns, getTableName, isTable } from "drizzle-orm"
import { DateTime, Schema } from "effect"
import {
  type Classification,
  IdentifierMask,
  type MaskingStrategy,
  OrganisationDataClass,
  Sensitivity,
  SimpleMask,
  SyntheticMask,
} from "@pf/form-schema"
import { FormPolicyError, allowed, defaults } from "./masking-strategy"
import { DataClass, type TableClassification } from "./table-classification"

export interface PhysicalColumn {
  readonly tableName: string
  readonly name: string
  readonly type: string
  readonly nullable: boolean
}

const classificationSchema = Schema.Union([
  Schema.Enum(DataClass),
  OrganisationDataClass,
])
const columnFields = {
  name: Schema.String,
  type: Schema.String.check(
    Schema.isPattern(/^(?:text(?:\(\d+\))?|integer|real)$/),
  ),
  nullable: Schema.Boolean,
  classification: classificationSchema,
  sensitivity: Schema.Enum(Sensitivity),
}
const ColumnRule = Schema.Union([
  Schema.Struct({ ...columnFields, ...IdentifierMask.fields }),
  Schema.Struct({ ...columnFields, ...SyntheticMask.fields }),
  Schema.Struct({ ...columnFields, ...SimpleMask.fields }),
])
export const TableRule = Schema.Union([
  Schema.Struct({ table: Schema.String, rows: Schema.Literal("none") }),
  Schema.Struct({
    table: Schema.String,
    rows: Schema.Literal("masked"),
    columns: Schema.NonEmptyArray(ColumnRule),
  }),
])
type TableRule = typeof TableRule.Type

// Drizzle erases the custom column's data type. Check the decoder with a
// synthetic Julian day (Unix epoch), never a value from the organisation.
const decodesUtc = (column: {
  mapFromDriverValue(value: number): unknown
}): boolean => {
  try {
    const value = column.mapFromDriverValue(2440587.5)
    return DateTime.isDateTime(value) && DateTime.isUtc(value)
  } catch {
    return false
  }
}

// Both the build and the manifest reader check the physical storage type.
// Only the build also has Drizzle's logical type (e.g. boolean vs integer).
const columnPolicy = (
  classification: DataClass | Classification,
  type: string,
  dataType?: string,
) => {
  const matches = (logical: string) =>
    dataType === undefined || dataType === logical
  switch (classification) {
    case DataClass.TodoId:
      if (!/^text(?:\(\d+\))?$/.test(type) || !matches("string"))
        return undefined
      return {
        sensitivity: Sensitivity.Internal,
        fixedStrategy: "Keep",
      } as const
    case DataClass.CreatedAt:
    case DataClass.UpdatedAt:
      if (
        !(type === "integer" && matches("object date")) &&
        !(type === "real" && matches("custom"))
      )
        return undefined
      return {
        sensitivity: Sensitivity.Internal,
        fixedStrategy: "Redact",
      } as const
    case DataClass.SoftDelete:
      if (type !== "integer" || !matches("boolean")) return undefined
      return {
        sensitivity: Sensitivity.Internal,
        fixedStrategy: "Keep",
      } as const
    default: {
      const text = /^text(?:\(\d+\))?$/.test(type) && matches("string")
      const integerId =
        type === "integer" &&
        matches("number int53") &&
        classification === DataClass.RecordId
      if (!text && !integerId) return undefined
      return {
        sensitivity:
          typeof classification === "string"
            ? defaults[classification]
            : classification.sensitivity,
        fixedStrategy: undefined,
        classification,
      } as const
    }
  }
}

export const validateTableRules = (tables: readonly TableRule[]): void => {
  const names = new Set<string>()
  for (const { table, ...rule } of tables) {
    if (names.has(table))
      throw new FormPolicyError(`Conflicting classifications for ${table}`)
    names.add(table)
    if (rule.rows === "none") continue
    const seen = new Set<string>()
    for (const column of rule.columns) {
      const { classification, sensitivity, strategy, type, name } = column
      const policy = columnPolicy(classification, type)
      if (
        seen.has(name) ||
        policy?.sensitivity !== sensitivity ||
        (policy.fixedStrategy
          ? strategy !== policy.fixedStrategy
          : !allowed(
              typeof policy.classification === "string"
                ? policy.classification
                : policy.classification.extends,
              sensitivity,
              strategy,
            )) ||
        (strategy === "Null" && !column.nullable) ||
        (type === "integer" &&
          !policy.fixedStrategy &&
          (column.strategy !== "PseudonymousIdentifier" ||
            column.prefix !== "" ||
            column.length !== 16))
      )
        throw new FormPolicyError(`Invalid masking rule at ${table}.${name}`)
      seen.add(name)
    }
  }
}

export const buildTableRules = (
  declarations: readonly TableClassification[],
  physical: readonly PhysicalColumn[],
  resolve: (kind: Classification, level: Sensitivity) => MaskingStrategy,
): TableRule[] => {
  const remaining = new Map<string, Map<string, PhysicalColumn>>()
  for (const column of physical) {
    const columns =
      remaining.get(column.tableName) ?? new Map<string, PhysicalColumn>()
    columns.set(column.name, column)
    remaining.set(column.tableName, columns)
  }
  const rules: TableRule[] = []
  for (const declaration of declarations) {
    const { table } = declaration
    if (!isTable(table)) throw new FormPolicyError("Expected a Drizzle table")
    const name = getTableName(table)
    const schema = remaining.get(name)
    if (!schema)
      throw new FormPolicyError(
        `Unknown or conflicting table classification for ${name}`,
      )
    remaining.delete(name)
    if (declaration.rows === "none") {
      if ("columns" in declaration)
        throw new FormPolicyError(`Conflicting classifications for ${name}`)
      rules.push({ table: name, rows: "none" })
      continue
    }
    if (declaration.rows !== "masked" || !declaration.columns)
      throw new FormPolicyError(`Invalid classification for ${name}`)
    const columns = getColumns(table)
    for (const key of Object.keys(declaration.columns))
      if (!Object.hasOwn(columns, key))
        throw new FormPolicyError(`Unknown classification at ${name}.${key}`)
    const resolved = Object.entries(columns).map(
      ([key, column]): typeof ColumnRule.Type => {
        const location = `${name}.${column.name}`
        const actual = schema.get(column.name)
        if (
          !actual ||
          actual.type !== column.getSQLType().toLowerCase() ||
          actual.nullable !== !column.notNull
        )
          throw new FormPolicyError(`Physical schema mismatch at ${location}`)
        schema.delete(column.name)
        const classification = declaration.columns[key]
        if (
          !Object.hasOwn(declaration.columns, key) ||
          !Schema.is(classificationSchema)(classification)
        )
          throw new FormPolicyError(
            `Missing or invalid classification at ${location}`,
          )
        const type = actual.type
        const policy = columnPolicy(classification, type, column.dataType)
        if (!policy || (column.dataType === "custom" && !decodesUtc(column)))
          throw new FormPolicyError(
            `Incompatible classification at ${location}`,
          )
        return {
          name: column.name,
          type,
          nullable: actual.nullable,
          classification,
          sensitivity: policy.sensitivity,
          ...(policy.fixedStrategy
            ? { strategy: policy.fixedStrategy }
            : resolve(policy.classification, policy.sensitivity)),
        }
      },
    )
    for (const missing of schema.keys())
      throw new FormPolicyError(`Missing classification at ${name}.${missing}`)
    const [first, ...rest] = resolved
    if (!first) throw new FormPolicyError(`Missing columns for ${name}`)
    rules.push({ table: name, rows: "masked", columns: [first, ...rest] })
  }
  for (const name of remaining.keys())
    throw new FormPolicyError(`Missing classification for table ${name}`)
  return rules
}
