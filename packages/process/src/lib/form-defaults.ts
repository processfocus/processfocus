import { Effect, Option, Schema, type SchemaAST } from "effect"
import {
  CurrentProviderUser,
  FLATTEN_SYMBOL,
  FormDefault,
  STRUCTURAL_ONLY_SYMBOL,
  fieldAnnotation,
  fieldInputAst,
} from "@pf/form-schema"
import { mergeFormDefaults } from "@pf/form-submission-schema"
import { BoundDefault } from "./form-decoration"

export { mergeFormDefaults }

/** Read encoded container keys without stripping annotations from transformed children. */
export const nestedInputFields = (
  ast: SchemaAST.AST,
  includeRows = false,
): Schema.Struct.Fields | undefined => {
  const encoded = ast.encoding?.at(-1)
  if (encoded) return nestedInputFields(encoded.to, includeRows)
  if (ast._tag === "Union" || (includeRows && ast._tag === "Arrays")) {
    for (const type of ast._tag === "Union" ? ast.types : ast.rest) {
      const nested = nestedInputFields(type, includeRows)
      if (nested) return nested
    }
  }
  if (ast._tag !== "Objects") return undefined
  return Object.fromEntries(
    ast.propertySignatures.map((property) => [
      property.name,
      Schema.make(property.type),
    ]),
  )
}

/** Collect only explicit child overrides, never UI placeholders or sibling schema defaults. */
const boundChildDefaults = (
  fields: Schema.Struct.Fields,
  base: Record<string, unknown>,
  currentProviderUser?: string,
): Record<string, unknown> => {
  const result: Record<string, unknown> = {}
  for (const [name, field] of Object.entries(fields)) {
    const ast = fieldInputAst(field)
    const value = fieldAnnotation(ast, BoundDefault)
      ? fieldAnnotation(ast, FormDefault)
      : undefined
    const actual = value === CurrentProviderUser ? currentProviderUser : value
    const flat = fieldAnnotation(ast, FLATTEN_SYMBOL)
    const existing = flat ? base : base[name]
    if (actual !== undefined) {
      result[name] = applyChildBindings(ast, actual, currentProviderUser)
    } else if (Array.isArray(existing)) {
      result[name] = applyChildBindings(ast, existing, currentProviderUser)
    } else {
      const nested = nestedInputFields(ast)
      if (!nested) continue
      const children = boundChildDefaults(
        nested,
        isPlainRecord(existing) ? existing : {},
        currentProviderUser,
      )
      if (flat) Object.assign(result, children)
      else if (Object.keys(children).length) result[name] = children
    }
  }
  return result
}

const applyChildBindings = (
  ast: SchemaAST.AST,
  value: unknown,
  currentProviderUser?: string,
): unknown => {
  if (!isPlainRecord(value) && !Array.isArray(value)) return value
  const fields = nestedInputFields(ast, true)
  if (!fields) return value
  // Intrinsic records and rows yield to explicit child bindings.
  // Bound records and rows keep their explicit values. Only bound rows also
  // inherit missing intrinsic fields from the same template used by Add Row.
  const bound = fieldAnnotation(ast, BoundDefault)
  const rowDefaults =
    bound && Array.isArray(value) && value.length > 0
      ? Effect.runSync(resolveFormFieldDefaults(fields, currentProviderUser))
      : undefined
  const merge = (record: Record<string, unknown>) => {
    const overrides =
      rowDefaults ?? boundChildDefaults(fields, record, currentProviderUser)
    return bound
      ? mergeFormDefaults(overrides, record)
      : mergeFormDefaults(record, overrides)
  }
  return Array.isArray(value)
    ? value.map((row) => (isPlainRecord(row) ? merge(row) : row))
    : merge(value)
}

/** Authoritative annotated defaults only: never initialization placeholders. */
export const resolveFormFieldDefaults = (
  fields: Schema.Struct.Fields,
  currentProviderUser?: string,
): Effect.Effect<Record<string, unknown>, never> =>
  Effect.gen(function* () {
    const defaults: Record<string, unknown> = {}
    for (const [name, field] of Object.entries(fields)) {
      const ast = fieldInputAst(field)
      if (fieldAnnotation(ast, STRUCTURAL_ONLY_SYMBOL)) continue
      const value = fieldAnnotation(ast, FormDefault)
      if (value !== undefined) {
        const resolved =
          typeof value === "function"
            ? yield* Effect.try(() => value()).pipe(
                Effect.tapError((error) =>
                  Effect.logWarning(
                    `Failed to resolve default for field "${name}"`,
                    { error },
                  ),
                ),
                Effect.option,
              )
            : Option.some(value)
        if (Option.isSome(resolved)) {
          const actual =
            resolved.value === CurrentProviderUser
              ? currentProviderUser
              : resolved.value
          if (actual === undefined) continue
          defaults[name] = applyChildBindings(ast, actual, currentProviderUser)
        }
        continue
      }
      const nested = nestedInputFields(ast)
      if (nested) {
        const children = yield* resolveFormFieldDefaults(
          nested,
          currentProviderUser,
        )
        if (fieldAnnotation(ast, FLATTEN_SYMBOL))
          Object.assign(defaults, children)
        else if (Object.keys(children).length) defaults[name] = children
      }
    }
    return defaults
  })

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null)
