import { Option, Predicate, Schema, type SchemaAST, SchemaIssue } from "effect"
import { FormPlatformMessage, fieldAnnotation } from "@pf/form-schema"
import { submissionSchemaSync } from "./form-submission-schema"

// Effect merges authored "expected" text into the same annotation as its
// default. Only claim wording that agrees with the underlying constraint.
function defaultExpectation({
  id,
  payload,
}: {
  readonly id: string
  readonly payload: Schema.Json
}) {
  if (id === "effect/schema/isInt") return "an integer"
  if (id === "effect/schema/isTrimmed")
    return "a string with no leading or trailing whitespace"
  if (!Predicate.isReadonlyObject(payload)) return undefined
  switch (id) {
    case "effect/schema/isUUID":
      return payload["version"] === null
        ? "a UUID"
        : `a UUID v${payload["version"]}`
    case "effect/schema/isGreaterThan":
      return `a value greater than ${payload["exclusiveMinimum"]}`
    case "effect/schema/isGreaterThanOrEqualTo":
      return `a value greater than or equal to ${payload["minimum"]}`
    case "effect/schema/isLessThan":
      return `a value less than ${payload["exclusiveMaximum"]}`
    case "effect/schema/isLessThanOrEqualTo":
      return `a value less than or equal to ${payload["maximum"]}`
    case "effect/schema/isBetween":
      return `a value between ${payload["minimum"]} and ${payload["maximum"]}`
    case "effect/schema/isMinLength":
      return `a value with a length of at least ${payload["minLength"]}`
    case "effect/schema/isMaxLength":
      return `a value with a length of at most ${payload["maxLength"]}`
    case "effect/schema/isMultipleOf":
      return `a value that is a multiple of ${payload["divisor"]}`
    case "effect/schema/isPattern":
      return `a string matching the RegExp ${payload["source"]}`
    default:
      return undefined
  }
}

/** Translate platform checks and Effect defaults; preserve explicit authored messages. */
function validationHooks(translate: (message: string) => string): {
  checkHook: SchemaIssue.CheckHook
  leafHook: SchemaIssue.LeafHook
} {
  return {
    checkHook(issue) {
      const message = SchemaIssue.defaultCheckHook(issue)
      const representation = issue.filter.annotations?.representation
      if (
        message === undefined &&
        issue.issue._tag === "InvalidValue" &&
        representation
      ) {
        const expected = defaultExpectation(representation)
        if (
          expected !== undefined &&
          issue.filter.annotations?.expected === expected
        )
          return translate(`Expected ${expected}`)
      }
      return message &&
        issue.filter.annotations &&
        FormPlatformMessage in issue.filter.annotations
        ? translate(message)
        : message
    },
    leafHook(issue) {
      const message = SchemaIssue.defaultLeafHook(issue)
      if (
        issue._tag === "InvalidType" &&
        issue.ast.annotations?.["message"] === undefined
      )
        return translate(message)
      if (
        issue._tag === "MissingKey" &&
        issue.annotations?.messageMissingKey === undefined
      )
        return translate(message)
      return issue._tag === "InvalidValue" &&
        issue.annotations &&
        FormPlatformMessage in issue.annotations
        ? translate(message)
        : message
    },
  }
}

// Effect formats an empty AnyOf directly, bypassing both formatter hooks.
// Inspect the union before formatting so authored errors keep their wording.
export function formatSubmissionIssues(
  error: Schema.SchemaError,
  translate: (message: string) => string,
) {
  const format = SchemaIssue.makeFormatterStandardSchemaV1(
    validationHooks(translate),
  )
  function visit(
    issue: SchemaIssue.Issue,
  ): ReturnType<typeof format>["issues"] {
    if (issue._tag === "Pointer")
      return visit(issue.issue).map((item) => ({
        ...item,
        path: [...issue.path, ...(item.path ?? [])],
      }))
    if (issue._tag === "Encoding") return visit(issue.issue)
    if (
      issue._tag === "Composite" ||
      (issue._tag === "AnyOf" && issue.issues.length > 0)
    )
      return issue.issues.flatMap(visit)
    const items = format(issue).issues
    if (
      issue._tag === "AnyOf" &&
      issue.ast.annotations?.["message"] === undefined &&
      issue.ast.annotations?.["expected"] === undefined &&
      issue.ast.types.every(
        (type) => type._tag === "Literal" && typeof type.literal === "string",
      )
    ) {
      return items.map((item) => ({
        ...item,
        message: translate(item.message),
      }))
    }
    return items
  }
  return visit(error.issue)
}

interface ValidationError {
  readonly field: string
  readonly message: string
}
const isKeyObject = (segment: unknown): segment is { key: PropertyKey } =>
  typeof segment === "object" &&
  segment !== null &&
  "key" in segment &&
  typeof segment.key !== "undefined"

/**
 * Extracts validation errors from an Effect Schema ParseError.
 * Field path is returned in dot notation (e.g., "address.city").
 */
export const extractValidationErrors = (
  parseError: Schema.SchemaError,
): ValidationError[] => {
  return toFieldErrors(
    SchemaIssue.makeFormatterStandardSchemaV1()(parseError.issue).issues,
  )
}

function toFieldErrors(
  formatted: ReturnType<typeof formatSubmissionIssues>,
): ValidationError[] {
  return formatted.map((issue) => ({
    field: (issue.path ?? [])
      .map((segment) =>
        isKeyObject(segment) ? String(segment.key) : String(segment),
      )
      .join("."),
    message: issue.message,
  }))
}

// Keep field diagnostics intact. Compare by position so even identical wording
// on the same field can be distinguished from an authored message.
export function submissionValidationFailure(error: Schema.SchemaError) {
  const errors = extractValidationErrors(error)
  const masked = toFieldErrors(formatSubmissionIssues(error, () => ""))
  // Keep the original diagnostics untranslated if the formatters disagree.
  const platformErrorIndexes: number[] = []
  if (errors.length !== masked.length) return { errors, platformErrorIndexes }
  for (const [index, { field, message }] of errors.entries()) {
    const item = masked[index]
    if (
      item?.field !== field ||
      (item.message !== "" && item.message !== message)
    )
      return { errors, platformErrorIndexes: [] }
    if (message !== item.message) platformErrorIndexes.push(index)
  }
  return { errors, platformErrorIndexes }
}

export const getSubmissionFields = (fields: Schema.Struct.Fields) =>
  submissionSchemaSync(Schema.Struct(fields)).fields

export const getSchemaAnnotationDeep = (
  schema: Schema.Struct.Fields[string],
  annotationId: symbol,
): Option.Option<unknown> => {
  const seen = new Set<SchemaAST.AST>()
  const visit = (ast: SchemaAST.AST): Option.Option<unknown> => {
    if (seen.has(ast)) return Option.none()
    seen.add(ast)
    const direct = fieldAnnotation(ast, annotationId)
    if (direct !== undefined) return Option.some(direct)
    const children: SchemaAST.AST[] = ast.encoding?.map((link) => link.to) ?? []
    switch (ast._tag) {
      case "Objects":
        children.push(
          ...ast.propertySignatures.map((property) => property.type),
        )
        for (const signature of ast.indexSignatures)
          children.push(signature.parameter, signature.type)
        break
      case "Arrays":
        children.push(...ast.elements, ...ast.rest)
        break
      case "Union":
        children.push(...ast.types)
        break
      case "Suspend":
        children.push(ast.thunk())
        break
    }
    for (const child of children) {
      const result = visit(child)
      if (Option.isSome(result)) return result
    }
    return Option.none()
  }
  return visit(schema.ast)
}
