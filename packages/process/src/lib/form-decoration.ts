import { Data, Effect, Option, Schema, type SchemaAST } from "effect"
import {
  CurrentProviderUser,
  FormAutoComplete,
  FormCalendarSlotInput,
  FormDefault,
  FormDescription,
  FormLabel,
  FormLookupInput,
  FormProviderUserInput,
  FormStaticText,
  LINK_TEXT_SYMBOL,
  LINK_URL_SYMBOL,
  STRUCTURAL_ONLY_SYMBOL,
  TEXTBLOCK_CONTENT_SYMBOL,
  fieldAnnotation,
} from "@pf/form-schema"

// Distinguish request overrides from intrinsic child defaults inside a container.
export const BoundDefault = Symbol.for("pf/form/annotation/BoundDefault")

export class FormDecorationError extends Data.TaggedError(
  "FormDecorationError",
)<{
  readonly path: string
  readonly message: string
}> {}

const fail = (path: string, message: string): never => {
  throw new FormDecorationError({ path, message: `${path}: ${message}` })
}

export const record = (
  value: unknown,
  path: string,
): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fail(path, "expected a decoration object")
  }
  if (Object.getOwnPropertySymbols(value).length)
    fail(path, "symbol operations are not supported")
  return value as Record<string, unknown>
}

const lookupResult = Schema.Array(
  Schema.Struct({
    value: Schema.String,
    label: Schema.String,
    searchText: Schema.optionalKey(Schema.String),
  }),
)
const calendarResult = Schema.Array(
  Schema.Struct({
    value: Schema.String,
    startsAt: Schema.String,
    endsAt: Schema.String,
    label: Schema.optional(Schema.String),
  }),
)

export const decorateAst = (
  original: SchemaAST.AST,
  value: unknown,
  path: string,
): SchemaAST.AST => {
  const operations = record(value, path)
  const annotations: Record<symbol, unknown> = {}
  for (const [key, operation] of Object.entries(operations)) {
    if (operation === undefined) continue
    switch (key) {
      case "text":
        if (typeof operation !== "string") fail(path, "text must be text")
        annotations[FormStaticText] = operation
        annotations[TEXTBLOCK_CONTENT_SYMBOL] = operation
        annotations[LINK_TEXT_SYMBOL] = operation
        break
      case "href":
        if (typeof operation !== "string") fail(path, "href must be text")
        annotations[LINK_URL_SYMBOL] = operation
        break
      case "label":
      case "description":
      case "autoComplete": {
        if (typeof operation !== "string") fail(path, `${key} must be text`)
        annotations[
          key === "label"
            ? FormLabel
            : key === "description"
              ? FormDescription
              : FormAutoComplete
        ] = operation
        break
      }
      case "default": {
        if (fieldAnnotation(original, STRUCTURAL_ONLY_SYMBOL))
          fail(path, "structural fields cannot have defaults")
        // Validate encoded defaults, without executing transformations, services, or refinements here.
        // Full business validation still runs through the submission Effect schema.
        const input = Schema.toEncoded(
          Schema.make<Schema.Codec<unknown>>(original),
        )
        if (
          !(
            operation === CurrentProviderUser &&
            fieldAnnotation(original, FormProviderUserInput) === true
          ) &&
          Option.isNone(
            Schema.decodeUnknownOption(input, { disableChecks: true })(
              operation,
            ),
          )
        )
          fail(path, "default does not match the declared input type")
        annotations[BoundDefault] = true
        annotations[FormDefault] = operation
        break
      }
      case "query": {
        if (typeof operation !== "function")
          fail(path, "query must be a function")
        const query = operation as (...args: unknown[]) => unknown
        const lookup = fieldAnnotation(original, FormLookupInput)
        const calendar = fieldAnnotation(original, FormCalendarSlotInput)
        if (!lookup && !calendar)
          fail(path, "query requires a declared lookup or calendar field")
        const metadata = lookup ?? calendar
        if (typeof metadata !== "object" || metadata === null)
          fail(path, "invalid query declaration")
        annotations[lookup ? FormLookupInput : FormCalendarSlotInput] = {
          ...(metadata as object),
          query: (...args: unknown[]) =>
            Effect.suspend(() => {
              const result = query(...args)
              if (!Effect.isEffect(result))
                return Effect.fail(
                  new FormDecorationError({
                    path,
                    message: "query must return an Effect",
                  }),
                )
              return result.pipe(
                Effect.flatMap(
                  (items): Effect.Effect<unknown, unknown> =>
                    lookup
                      ? Schema.decodeUnknownEffect(lookupResult)(items)
                      : Schema.decodeUnknownEffect(calendarResult)(items),
                ),
              )
            }),
        }
        break
      }
      default:
        fail(path, `unsupported operation ${key}`)
    }
  }
  const decorated = Schema.make<Schema.Top>(
    Object.assign(Object.create(Object.getPrototypeOf(original)), original, {
      annotations: { ...original.annotations, ...annotations },
    }),
  ).annotate(annotations)
  // Property annotations take precedence over field annotations.
  return original.context?.annotations
    ? decorated.annotateKey(annotations).ast
    : decorated.ast
}

/** Preserve property transformations and exact field types during safe resolution. */
export const mapFormFields = <Fields extends Schema.Struct.Fields>(
  fields: Fields,
  map: (ast: SchemaAST.AST, name: string) => SchemaAST.AST,
): Fields => {
  const resolved = Object.fromEntries(
    Object.entries(fields).map(([name, original]) => [
      name,
      schemaFromAst(map(original.ast, name), original),
    ]),
  )
  // The whitelist preserves every value schema and property contract in Fields.
  return resolved as unknown as Fields
}

const sourceStructFields = (
  source: Schema.Struct.Fields[string] | undefined,
): Schema.Struct.Fields | undefined => {
  if (!source || !("fields" in source)) return undefined
  const fields = source.fields
  if (typeof fields !== "object" || fields === null) return undefined
  const result: Record<string, Schema.Struct.Fields[string]> = {}
  for (const [name, field] of Object.entries(fields)) {
    if (!Schema.isSchema(field)) return undefined
    result[name] = field
  }
  return result
}

function schemaFromAst(
  ast: SchemaAST.AST,
  source?: Schema.Struct.Fields[string],
): Schema.Top {
  const sourceFields = sourceStructFields(source)
  if (ast._tag !== "Objects") return Schema.make<Schema.Top>(ast)
  const fields = Object.fromEntries(
    ast.propertySignatures.map((property) => [
      property.name,
      schemaFromAst(property.type, sourceFields?.[property.name]),
    ]),
  )
  return Object.assign(Schema.make<Schema.Top>(ast), { fields })
}
