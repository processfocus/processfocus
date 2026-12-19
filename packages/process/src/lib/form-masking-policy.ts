import { Option, Schema, type SchemaAST } from "effect"
import {
  type Classification,
  DataClass,
  FormClassification,
  FormEmailInput,
  FormSensitivity,
  IdentifierMask,
  Mask,
  type MaskingPolicy,
  MaskingStrategy,
  OrganisationDataClass,
  Sensitivity,
  SimpleMask,
  SyntheticMask,
  defaultSensitivity,
  fieldAnnotation,
  permitsSensitivity,
} from "@pf/form-schema"
import { isStep } from "./brands"
import {
  FormPolicyError,
  allowed,
  retainedAnswer,
  strategyFor,
} from "./masking-strategy"
import { normalizePath } from "./org-utils"
import type { Organisation } from "./organisation"
import {
  type PhysicalColumn,
  TableRule,
  buildTableRules,
  validateTableRules,
} from "./table-masking-policy"

export { FormPolicyError } from "./masking-strategy"

export const MASKING_POLICY_EXTENSION = "processfocus/masking-policy"

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/))
const MigrationSets = Schema.Struct({
  system: digest,
  organisation: Schema.NullOr(digest),
})
export type MigrationSets = typeof MigrationSets.Type

const sensitivity = Schema.Enum(Sensitivity)
const classification = Schema.Union([
  Schema.Enum(DataClass),
  OrganisationDataClass,
])
const location = {
  processPath: Schema.String,
  stepPath: Schema.String,
  source: Schema.Literals(["form", "system", "item"]),
  // A null segment selects every element of a repeated value.
  path: Schema.NonEmptyArray(Schema.NullOr(Schema.String)),
  // Path depths where a struct or array itself may be null.
  nullableContainers: Schema.optionalKey(Schema.Array(Schema.Number)),
}
const field = {
  ...location,
  classification,
  sensitivity,
  valueType: Schema.Literals(["String", "Number", "Boolean"]),
  nullable: Schema.Boolean,
}
const Rule = Schema.Union([
  Schema.Struct({
    ...location,
    strategy: Schema.Literal("EmptyObject"),
    classification: Schema.Null,
    sensitivity: Schema.Null,
  }),
  Schema.Struct({ ...field, ...IdentifierMask.fields }),
  Schema.Struct({ ...field, ...SyntheticMask.fields }),
  Schema.Struct({ ...field, ...SimpleMask.fields }),
])
type Rule = typeof Rule.Type

const platformRevision = 4
const binding = {
  version: Schema.Literal(1),
  platformRevision: Schema.Literal(platformRevision),
  orgBundleSha256: digest,
  migrations: MigrationSets,
  rules: Schema.Array(Rule),
  formSteps: Schema.Array(
    Schema.Struct({ processPath: Schema.String, stepPath: Schema.String }),
  ),
  systemProcesses: Schema.Array(Schema.String),
}
const Policy = Schema.Union([
  Schema.Struct({ ...binding, coverage: Schema.Literal("forms-only") }),
  Schema.Struct({
    ...binding,
    coverage: Schema.Literal("forms-and-custom-tables"),
    tables: Schema.NonEmptyArray(TableRule),
    definitions: Schema.Array(Schema.String),
  }),
])
export type FormMaskingPolicy = typeof Policy.Type

const parentOf = (kind: Classification): DataClass =>
  typeof kind === "string" ? kind : kind.extends
const idOf = (kind: Classification): string =>
  typeof kind === "string" ? kind : kind.id
const levelOf = (kind: Classification): Sensitivity =>
  typeof kind === "string" ? defaultSensitivity[kind] : kind.sensitivity

const compatible = (parent: DataClass, type: string): boolean => {
  if (parent === DataClass.PaymentStatus) return type === "Boolean"
  if (parent === DataClass.Quantity) return type === "Number"
  if (parent === DataClass.Category)
    return type === "String" || type === "Number" || type === "Boolean"
  return type === "String"
}

const standardMask = (
  parent: DataClass,
  level: Sensitivity,
): MaskingStrategy => {
  if (retainedAnswer(parent, level)) return Mask.keep()
  switch (strategyFor(parent, level)) {
    case "SyntheticEmail":
      return Mask.syntheticEmail({ domain: "platform.email" })
    case "SyntheticName":
      return Mask.syntheticName({
        domain:
          parent === DataClass.PersonName
            ? "platform.person-name"
            : `platform.${parent}`,
      })
    case "PseudonymousIdentifier":
      return Mask.identifier({
        domain: `platform.${parent}`,
        prefix: "",
        length: 16,
      })
    case "Redact":
      return Mask.redact()
    case undefined:
      throw new FormPolicyError(`Missing masking strategy for ${parent}`)
  }
}

const registerDomain = (
  domains: Map<string, MaskingStrategy>,
  rule: MaskingStrategy,
): void => {
  if (!("domain" in rule)) return
  const previous = domains.get(rule.domain)
  if (
    previous &&
    (previous.strategy !== rule.strategy ||
      (previous.strategy === "PseudonymousIdentifier" &&
        rule.strategy === "PseudonymousIdentifier" &&
        (previous.prefix !== rule.prefix || previous.length !== rule.length)))
  )
    throw new FormPolicyError("Conflicting strategies for mapping domain")
  domains.set(rule.domain, rule)
}

// Retained platform identities participate even without a classified Form.
const mappingDomains = () =>
  new Map<string, MaskingStrategy>([
    ["platform.email", Mask.syntheticEmail({ domain: "platform.email" })],
    [
      "platform.person-name",
      Mask.syntheticName({ domain: "platform.person-name" }),
    ],
  ])

// Recheck the data-only plan at the manifest boundary as well as at build time.
const validateRules = (
  rules: readonly Rule[],
  tables: readonly (typeof TableRule.Type)[],
): void => {
  const classes = new Map<string, OrganisationDataClass>()
  const domains = mappingDomains()
  const registerClass = (kind: string | OrganisationDataClass) => {
    if (typeof kind !== "string") {
      const previous = classes.get(kind.id)
      if (
        previous &&
        (previous.extends !== kind.extends ||
          previous.sensitivity !== kind.sensitivity)
      )
        throw new FormPolicyError("Conflicting data class definitions")
      classes.set(kind.id, kind)
    }
  }
  const paths = new Set<string>()
  const writers = new Map<string, string>()
  for (const rule of rules) {
    const root = rule.path[0]
    const item = rule.source === "item"
    const writer = JSON.stringify([rule.processPath, item, root])
    if (
      root === null ||
      root === "_completionIdentity" ||
      root === "_internal" ||
      (item && root !== rule.stepPath) ||
      (writers.has(writer) && writers.get(writer) !== rule.stepPath)
    )
      throw new FormPolicyError("Ambiguous state writers")
    writers.set(writer, rule.stepPath)
    const target = JSON.stringify([rule.processPath, item, rule.path])
    if (paths.has(target))
      throw new FormPolicyError(
        "Conflicting masking rules for process state path",
      )
    paths.add(target)
    if (rule.strategy === "EmptyObject") continue
    const { classification: kind, sensitivity: level, strategy } = rule
    registerClass(kind)
    const parent = parentOf(kind)
    if (
      !permitsSensitivity(kind, level) ||
      !allowed(parent, level, strategy) ||
      (strategy === "Null" && !rule.nullable) ||
      !compatible(parent, rule.valueType) ||
      (rule.valueType !== "String" && strategy === "Redact")
    )
      throw new FormPolicyError(
        `Invalid Form masking policy: rule strategy mismatch at ${rule.stepPath}.${rule.path.join(".")}: ${strategy} is incompatible with ${idOf(kind)} (${level}, ${rule.nullable ? "nullable " : ""}${rule.valueType})`,
      )
    registerDomain(domains, rule)
  }
  validateTableRules(tables)
  for (const table of tables)
    if (table.rows === "masked")
      for (const column of table.columns) {
        registerClass(column.classification)
        registerDomain(domains, column)
      }
}

const resolver = (policy: MaskingPolicy) => {
  const classes = new Map<string, OrganisationDataClass>()
  const overrides = new Map<string, MaskingStrategy>()
  const domains = mappingDomains()
  const register = (kind: Classification) => {
    if (typeof kind === "string") return
    const previous = classes.get(kind.id)
    if (previous && previous !== kind)
      throw new FormPolicyError("Duplicate data class ID")
    classes.set(kind.id, kind)
  }
  for (const { classification: kind, treatment } of policy) {
    if (!Schema.is(classification)(kind))
      throw new FormPolicyError("Invalid masking rule classification")
    register(kind)
    const checked = Option.getOrUndefined(
      Schema.decodeUnknownOption(MaskingStrategy)(treatment, {
        onExcessProperty: "error",
      }),
    )
    if (!checked || !allowed(parentOf(kind), levelOf(kind), checked.strategy))
      throw new FormPolicyError("Unsupported or incompatible masking strategy")
    if (overrides.has(idOf(kind)))
      throw new FormPolicyError("Conflicting masking rules")
    registerDomain(domains, checked)
    overrides.set(idOf(kind), checked)
  }
  return (kind: Classification, level: Sensitivity): MaskingStrategy => {
    register(kind)
    const parent = parentOf(kind)
    return (
      overrides.get(idOf(kind)) ??
      overrides.get(parent) ??
      standardMask(parent, level)
    )
  }
}

/** Read partial model coverage. Even a current fragment cannot authorise a download. */
export const readFormMaskingPolicy = (
  manifest: {
    readonly extensions: Readonly<Record<string, unknown>>
    readonly orgBundleSha256: string
  },
  expectedMigrations?: MigrationSets,
): FormMaskingPolicy | undefined => {
  const raw = manifest.extensions[MASKING_POLICY_EXTENSION]
  if (raw === undefined) return undefined
  const policy = Option.getOrUndefined(
    Schema.decodeUnknownOption(Policy)(raw, { onExcessProperty: "error" }),
  )
  if (!policy)
    throw new FormPolicyError("Invalid Form masking policy schema or revision")
  if (policy.orgBundleSha256 !== manifest.orgBundleSha256)
    throw new FormPolicyError(
      "Stale Form masking policy: organisation bundle mismatch. Rebuild the organisation.",
    )
  if (
    expectedMigrations &&
    expectedMigrations.system !== policy.migrations.system
  )
    throw new FormPolicyError(
      "Stale Form masking policy: system migrations mismatch. Check the pfcli and platform versions and rebuild.",
    )
  if (
    expectedMigrations &&
    expectedMigrations.organisation !== policy.migrations.organisation
  )
    throw new FormPolicyError(
      "Stale Form masking policy: organisation migrations mismatch. Rebuild the organisation.",
    )
  validateRules(
    policy.rules,
    policy.coverage === "forms-and-custom-tables" ? policy.tables : [],
  )
  return policy
}

const valueMembers = (ast: SchemaAST.AST): SchemaAST.AST[] => {
  if (ast._tag === "Union") return ast.types.flatMap(valueMembers)
  return ast._tag === "Undefined" || ast._tag === "Null" ? [] : [ast]
}

// Ignore optional/nullable wrappers around a choice. fieldAnnotation searches
// union members in order, so branch annotations could silently govern siblings.
const hasClassifiedChoiceBranch = (ast: SchemaAST.AST): boolean => {
  if (ast._tag !== "Union") return false
  const choices = ast.types.filter(
    (member) => member._tag !== "Undefined" && member._tag !== "Null",
  )
  if (choices.length === 1 && choices[0])
    return hasClassifiedChoiceBranch(choices[0])
  return choices.some(
    (member) =>
      fieldAnnotation(member, FormClassification) !== undefined ||
      fieldAnnotation(member, FormSensitivity) !== undefined,
  )
}

const nullable = (ast: SchemaAST.AST): boolean =>
  ast._tag === "Null" || (ast._tag === "Union" && ast.types.some(nullable))

const collectRules = (
  resolve: ReturnType<typeof resolver>,
  processPath: string,
  stepPath: string,
  origin: Rule["source"],
  rules: Rule[],
) => {
  const visit = (
    source: SchemaAST.AST,
    path: Rule["path"],
    parents: readonly number[] = [],
  ): void => {
    const location = `${stepPath}.${path.join(".")}`
    const members = valueMembers(source)
    const ast = members[0]
    const stringOptions =
      origin === "form" &&
      members.every(
        (member) =>
          member._tag === "Literal" && typeof member.literal === "string",
      )
    if (!ast || (members.length !== 1 && !stringOptions))
      throw new FormPolicyError(
        `Expected a single non-null value type at ${location}`,
      )
    if (stringOptions && hasClassifiedChoiceBranch(source))
      throw new FormPolicyError(
        `Ambiguous choice classification at ${location}. Classify the whole choice instead.`,
      )
    const containers =
      origin !== "form" &&
      (ast._tag === "Objects" || ast._tag === "Arrays") &&
      nullable(source)
        ? [...parents, path.length]
        : parents
    const nullability = containers.length
      ? { nullableContainers: containers }
      : {}
    const kind = fieldAnnotation(source, FormClassification)
    const override = fieldAnnotation(source, FormSensitivity)
    if (kind === undefined) {
      if (override !== undefined)
        throw new FormPolicyError(`Missing classification at ${location}`)
      if (ast._tag === "Objects" && !ast.indexSignatures.length) {
        if (!ast.propertySignatures.length) {
          rules.push({
            processPath,
            stepPath,
            source: origin,
            path,
            ...nullability,
            strategy: "EmptyObject",
            classification: null,
            sensitivity: null,
          })
        }
        for (const child of ast.propertySignatures)
          visit(child.type, [...path, String(child.name)], containers)
        return
      }
      if (
        ast._tag === "Arrays" &&
        ast.elements.length === 0 &&
        ast.rest.length === 1 &&
        ast.rest[0]
      ) {
        visit(ast.rest[0], [...path, null], containers)
        return
      }
      throw new FormPolicyError(`Missing classification at ${location}`)
    }
    // Decoded DateTime.Utc values persist as ISO strings regardless of the input codec.
    const representation = ast.annotations?.["representation"]
    const isDate =
      origin === "form" &&
      ast._tag === "Declaration" &&
      typeof representation === "object" &&
      representation !== null &&
      "id" in representation &&
      representation.id === "effect/schema/DateTimeUtc"
    const valueType = stringOptions || isDate ? "String" : ast._tag
    if (
      (valueType !== "String" &&
        valueType !== "Number" &&
        valueType !== "Boolean") ||
      !Schema.is(classification)(kind) ||
      !compatible(parentOf(kind), valueType) ||
      (fieldAnnotation(source, FormEmailInput) === true &&
        parentOf(kind) !== DataClass.Email)
    )
      throw new FormPolicyError(`Incompatible classification at ${location}`)
    const level = override === undefined ? levelOf(kind) : override
    if (!Schema.is(sensitivity)(level))
      throw new FormPolicyError(`Invalid sensitivity at ${location}`)
    if (!permitsSensitivity(kind, level))
      throw new FormPolicyError(`Incompatible sensitivity at ${location}`)
    rules.push({
      processPath,
      stepPath,
      source: origin,
      path,
      classification:
        typeof kind === "string"
          ? kind
          : {
              id: kind.id,
              extends: kind.extends,
              sensitivity: kind.sensitivity,
            },
      sensitivity: level,
      valueType,
      ...nullability,
      nullable: nullable(source),
      ...resolve(kind, level),
    })
  }

  return visit
}

export const buildFormMaskingPolicy = (
  org: Organisation,
  orgBundleSha256: string,
  migrations: MigrationSets | undefined,
  physicalColumns?: readonly PhysicalColumn[],
  definitions: readonly string[] = [],
): FormMaskingPolicy => {
  if (
    !Schema.is(MigrationSets)(migrations) ||
    !Schema.is(digest)(orgBundleSha256)
  )
    throw new FormPolicyError("Missing or invalid masking policy binding")
  if (migrations.organisation !== null && !physicalColumns)
    throw new FormPolicyError(
      "Missing physical schema for organisation migrations",
    )
  if (migrations.organisation === null && physicalColumns?.length)
    throw new FormPolicyError(
      "Missing organisation migrations for custom tables",
    )
  const rules: Rule[] = []
  const resolve = resolver(org.maskingPolicy ?? [])
  // State patches merge at the top level, even when a submitted value is a struct.
  const writers = new Set<string>()
  // Empty and read-only forms can still write completion identities.
  const formSteps: Array<{ processPath: string; stepPath: string }> = []
  const systemProcesses = new Set<string>()
  for (const step of org.node.findAll()) {
    if (!isStep(step) || (!step.isForm && !step.isSystemStep)) continue
    const processPath = normalizePath(step.process.node.path)
    const stepPath = normalizePath(step.node.path)
    if (step.isForm) formSteps.push({ processPath, stepPath })
    if (step.isSystemStep) systemProcesses.add(processPath)
    const root = (step.isForm ? step.submissionEffectSchema : step.outputSchema)
      ?.ast
    if (root?._tag !== "Objects")
      throw new FormPolicyError(`Unsupported output at ${stepPath}`)
    const claim = (key: string) => {
      const id = JSON.stringify([processPath, key])
      if (
        writers.has(id) ||
        key === "_completionIdentity" ||
        key === "_internal"
      )
        throw new FormPolicyError(
          `Ambiguous state writers at ${stepPath}.${key}`,
        )
      writers.add(id)
    }
    if (step.hasForEach) {
      claim(step.stepKey)
      // The Todo input is independent of the array of completed outputs.
      if (step.itemSchema) {
        const visitItem = collectRules(
          resolve,
          processPath,
          stepPath,
          "item",
          rules,
        )
        visitItem(step.itemSchema.ast, [stepPath])
      } else if (step.isSystemStep) {
        throw new FormPolicyError(`Missing forEach.itemSchema at ${stepPath}`)
      }
    }
    // Completed repetitions append to an array. Deferred patches always merge at the root.
    const visit = collectRules(
      resolve,
      processPath,
      stepPath,
      step.isForm ? "form" : "system",
      rules,
    )
    if (step.hasForEach) visit(root, [step.stepKey, null])
    if (!step.hasForEach || step.canWriteDeferredState) {
      for (const field of root.propertySignatures) {
        const key = String(field.name)
        claim(key)
        visit(field.type, [key])
      }
    }
  }
  const tables = buildTableRules(
    org.tableClassifications ?? [],
    physicalColumns ?? [],
    resolve,
  )
  validateRules(rules, tables)
  const base = {
    version: 1,
    platformRevision,
    orgBundleSha256,
    migrations: {
      system: migrations.system,
      organisation: migrations.organisation,
    },
    rules,
    formSteps,
    systemProcesses: [...systemProcesses],
  } as const
  const [first, ...rest] = tables
  return first
    ? {
        ...base,
        coverage: "forms-and-custom-tables",
        definitions,
        tables: [first, ...rest],
      }
    : { ...base, coverage: "forms-only" }
}
