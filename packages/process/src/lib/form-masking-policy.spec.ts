import { customType, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Effect, Schema } from "effect"
import {
  DataClass,
  EmailField,
  Mask,
  type MaskingPolicy,
  type MaskingStrategy,
  NumberField,
  Sensitivity,
  TextField,
  classifiedAs,
  defineDataClass,
  defineMaskingPolicy,
  mask,
} from "@pf/form-schema"
import { Form } from "./form"
import {
  MASKING_POLICY_EXTENSION,
  readFormMaskingPolicy,
} from "./form-masking-policy"
import { NodeStep } from "./node_step"
import { OrgUnit } from "./org-unit"
import { Organisation } from "./organisation"
import {
  buildOrganisationDeployManifest,
  parseOrganisationDeployManifest,
} from "./organisation-deploy-manifest"
import { Process } from "./process"
import { Role } from "./role"
import {
  type TableClassification,
  classifyTable,
  excludeTable,
} from "./table-classification"
import { expect, it } from "bun:test"

const migrations = { system: "a".repeat(64), organisation: "b".repeat(64) }
const shop = (maskingPolicy: MaskingPolicy = []) => {
  const org = new Organisation({
    name: "Shop",
    requireDataClassification: true,
    maskingPolicy,
  })
  const sales = new OrgUnit(org, "sales", { name: "Sales" })
  const role = new Role(sales, "staff")
  const orders = new Process(sales, "orders", {
    name: "Orders",
    purpose: "Test",
  })
  const build = () =>
    buildOrganisationDeployManifest({
      org,
      orgBundleSha256: "c".repeat(64),
      migrations,
      physicalColumns: [],
    })
  return { role, orders, sales, build }
}

it("resolves a classified value through optional and nullable wrappers", () => {
  const { role, orders, build } = shop()
  new Form(orders, "capture", {
    role,
    form: () => ({
      name: Schema.optional(
        Schema.NullOr(TextField({ classification: DataClass.PersonName })),
      ),
    }),
  })
  expect(readFormMaskingPolicy(build())?.rules).toMatchObject([
    { path: ["name"], classification: "PersonName", strategy: "SyntheticName" },
  ])
})

it("masks form dates and string choices using their stored string values", () => {
  const { role, orders, build } = shop()
  new Form(orders, "capture", {
    role,
    form: () => ({
      date: Schema.DateTimeUtcFromString.pipe(classifiedAs(DataClass.FreeText)),
      choice: Schema.optional(
        Schema.Literals(["yes", "no"]).pipe(classifiedAs(DataClass.FreeText)),
      ),
    }),
  })
  expect(readFormMaskingPolicy(build())?.rules).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: ["date"],
        valueType: "String",
        strategy: "Redact",
      }),
      expect.objectContaining({
        path: ["choice"],
        valueType: "String",
        strategy: "Redact",
      }),
    ]),
  )
})

it("does not inherit a Keep rule from the first choice of a mixed union", () => {
  const { role, orders, build } = shop([mask(DataClass.Category, Mask.keep())])
  new Form(orders, "capture", {
    role,
    form: () => ({
      choice: Schema.Union([
        Schema.Literal("standard").pipe(classifiedAs(DataClass.Category)),
        Schema.Literal("medical-leave").pipe(classifiedAs(DataClass.FreeText)),
      ]),
    }),
  })
  expect(build).toThrow(/Ambiguous choice classification at .*capture.choice/)
})

it("rejects an unclassified permission-controlled field without reporting its default", () => {
  const { role, orders, build } = shop()
  new Form(orders, "capture", {
    role,
    form: () => ({
      email: TextField({
        permission: { modify: role },
        default: "private@example.org",
      }),
    }),
  })
  expect(build).toThrow(
    /^Missing classification at \/sales\/orders\/capture\.email$/,
  )
})

it.each([
  Schema.DateTimeUtcFromMillis.pipe(classifiedAs(DataClass.Quantity)),
  NumberField({ classification: DataClass.PersonName }),
  EmailField({ classification: DataClass.BusinessReference }),
  TextField({
    classification: DataClass.PersonName,
    sensitivity: Sensitivity.Internal,
  }),
])(
  "rejects a declaration incompatible with the field or protection floor",
  (field) => {
    const { role, orders, build } = shop()
    new Form(orders, "capture", { role, form: () => ({ contact: field }) })
    expect(build).toThrow(
      /Incompatible .* at \/sales\/orders\/capture\.contact/,
    )
  },
)

it("scopes writers by process and rejects a second writer to the same state key", () => {
  const { role, orders, sales, build } = shop()
  const returns = new Process(sales, "returns", {
    name: "Returns",
    purpose: "Test",
  })
  const form = () => ({ contact: EmailField() })
  new Form(orders, "capture", { role, form })
  new Form(returns, "capture", { role, form })
  expect(
    readFormMaskingPolicy(build())?.rules.map((r) => r.processPath),
  ).toEqual(["/sales/orders", "/sales/returns"])
  new Form(orders, "review", { role, form })
  expect(build).toThrow(
    "Ambiguous state writers at /sales/orders/review.contact",
  )
})

it("rejects competing System Step writers only within their owning Process", () => {
  const { orders, sales, build } = shop()
  const returns = new Process(sales, "returns", {
    name: "Returns",
    purpose: "Test",
  })
  const props = {
    input: () => Effect.succeed({}),
    output: { contact: Schema.String.pipe(classifiedAs(DataClass.Email)) },
    execute: () => Effect.succeed({ contact: "private@example.org" }),
  }
  new NodeStep(orders, "send", props)
  new NodeStep(returns, "send", props)
  expect(
    readFormMaskingPolicy(build())?.rules.map((r) => r.processPath),
  ).toEqual(["/sales/orders", "/sales/returns"])
  new NodeStep(orders, "again", props)
  expect(build).toThrow(
    /^Ambiguous state writers at \/sales\/orders\/again.contact$/,
  )
})

it("rejects stale bundle, migration and platform bindings and non-policy configuration", () => {
  const { role, orders, build } = shop()
  new Form(orders, "capture", { role, form: () => ({ contact: EmailField() }) })
  const manifest = build()
  const policy = readFormMaskingPolicy(manifest, migrations)
  expect(() =>
    parseOrganisationDeployManifest({
      ...manifest,
      orgBundleSha256: "d".repeat(64),
    }),
  ).toThrow("bundle")
  for (const change of [{ system: "d".repeat(64) }, { organisation: null }]) {
    expect(() =>
      readFormMaskingPolicy(manifest, { ...migrations, ...change }),
    ).toThrow("migrations")
  }
  expect(() =>
    parseOrganisationDeployManifest({
      ...manifest,
      extensions: {
        [MASKING_POLICY_EXTENSION]: {
          ...policy,
          rules: policy?.rules.map((rule) => ({
            ...rule,
            strategy: "SyntheticName",
          })),
        },
      },
    }),
  ).toThrow("strategy")
  for (const change of [
    { platformRevision: 2 },
    { coverage: "complete" },
    { secret: "unexpected" },
    { rules: undefined },
  ]) {
    expect(() =>
      parseOrganisationDeployManifest({
        ...manifest,
        extensions: { [MASKING_POLICY_EXTENSION]: { ...policy, ...change } },
      }),
    ).toThrow("Invalid")
  }
})

it("rechecks custom column coverage, storage and competing declarations at build time", () => {
  const table = sqliteTable("orders", {
    id: integer("id").primaryKey(),
    author: text("created_by").notNull().default("private@example.org"),
  })
  const physicalColumns = [
    { tableName: "orders", name: "id", type: "integer", nullable: false },
    { tableName: "orders", name: "created_by", type: "text", nullable: false },
  ]
  const build =
    (
      tableClassifications: readonly TableClassification[],
      columns = physicalColumns,
    ) =>
    () =>
      buildOrganisationDeployManifest({
        org: new Organisation({
          name: "Shop",
          requireDataClassification: true,
          tableClassifications,
        }),
        orgBundleSha256: "c".repeat(64),
        migrations,
        physicalColumns: columns,
      })
  const columns = { id: DataClass.RecordId, author: DataClass.Email }
  const retained = classifyTable(table, columns)
  const money = customType<{ data: number; driverData: number }>({
    dataType: () => "real",
  })
  const payroll = sqliteTable("payroll", { salary: money("salary") })
  expect(
    build(
      [{ table: payroll, rows: "masked", columns: { salary: "CreatedAt" } }],
      [{ tableName: "payroll", name: "salary", type: "real", nullable: true }],
    ),
  ).toThrow(/^Incompatible classification at payroll.salary$/)
  expect(build([retained, excludeTable(table)])).toThrow(
    /conflicting table classification for orders/,
  )
  expect(
    build([{ table, rows: "masked", columns: { id: DataClass.RecordId } }]),
  ).toThrow(/^Missing or invalid classification at orders.created_by$/)
  expect(
    build([
      {
        table,
        rows: "masked",
        columns: { ...columns, oldAuthor: DataClass.Email },
      },
    ]),
  ).toThrow(/^Unknown classification at orders.oldAuthor$/)
  expect(
    build([
      { table, rows: "masked", columns: { ...columns, id: DataClass.Email } },
    ]),
  ).toThrow(/^Incompatible classification at orders.id$/)
  expect(
    build(
      [retained],
      physicalColumns.map((c) => ({ ...c, nullable: c.name === "created_by" })),
    ),
  ).toThrow(/^Physical schema mismatch at orders.created_by$/)
})

const customer = defineDataClass({
  id: "shop.customer",
  extends: DataClass.PersonalIdentifier,
})
const customerRef = TextField({ classification: customer })

it("resolves class before parent before platform and keeps mapping identity separate", () => {
  const supplier = defineDataClass({
    id: "shop.supplier",
    extends: DataClass.PersonalIdentifier,
  })
  const address = defineDataClass({
    id: "shop.address",
    extends: DataClass.Email,
    sensitivity: Sensitivity.Internal,
  })
  const { role, orders, build } = shop(
    defineMaskingPolicy([
      mask(DataClass.PersonalIdentifier, Mask.redact()),
      mask(
        customer,
        Mask.identifier({ domain: "shared.accounts", length: 10, prefix: "C" }),
      ),
    ]),
  )
  new Form(orders, "capture", {
    role,
    form: () => ({
      customer: customerRef,
      supplier: TextField({ classification: supplier }),
      address: EmailField({ classification: address }),
    }),
  })
  expect(readFormMaskingPolicy(build())?.rules).toMatchObject([
    {
      classification: { id: "shop.customer" },
      sensitivity: "Personal",
      strategy: "PseudonymousIdentifier",
      domain: "shared.accounts",
    },
    { sensitivity: "Personal", strategy: "Redact" },
    { path: ["address"], sensitivity: "Internal", strategy: "SyntheticEmail" },
  ])
})

it("permits null only for nullable values, not merely optional ones", () => {
  const { role, orders, build } = shop([mask(customer, Mask.null())])
  new Form(orders, "capture", {
    role,
    form: () => ({ customer: Schema.NullOr(customerRef) }),
  })
  expect(readFormMaskingPolicy(build())?.rules[0]?.strategy).toBe("Null")
  new Form(orders, "update", {
    role,
    form: () => ({ other: Schema.optional(customerRef) }),
  })
  expect(build).toThrow(/strategy mismatch at .*update.other/)
})

it("rejects invalid class identities, unknown parents and weakened refinements", () => {
  for (const id of ["local", "processfocus.class", "pf.class", "school..year"])
    expect(() => defineDataClass({ id, extends: DataClass.Category })).toThrow(
      "namespaced",
    )
  expect(() =>
    // @ts-expect-error Organisation bundles also need runtime validation.
    defineDataClass({ ...customer, extends: "Unknown" }),
  ).toThrow("parent")
  expect(() =>
    defineDataClass({ ...customer, sensitivity: Sensitivity.Internal }),
  ).toThrow("sensitivity")
})

it("rejects distinct declarations with the same ID even across policy and Form", () => {
  const { role, orders, build } = shop([
    mask(defineDataClass(customer), Mask.redact()),
  ])
  new Form(orders, "capture", { role, form: () => ({ customer: customerRef }) })
  expect(build).toThrow("Duplicate data class ID")
})

it("does not infer retention from a category or let a rule bypass a field's protection", () => {
  const category = defineDataClass({
    id: "shop.tier",
    extends: DataClass.Category,
  })
  const missing = shop()
  new Form(missing.orders, "capture", {
    role: missing.role,
    form: () => ({ tier: TextField({ classification: category }) }),
  })
  expect(missing.build).toThrow("Missing masking strategy")
  const { role, orders, build } = shop([mask(DataClass.Category, Mask.keep())])
  new Form(orders, "capture", {
    role,
    form: () => ({
      tier: TextField({
        classification: category,
        sensitivity: Sensitivity.Confidential,
      }),
    }),
  })
  expect(build).toThrow(
    "Keep is incompatible with shop.tier (Confidential, String)",
  )
})

it("rejects conflicting rules and invalid substitutions even before a class is used", () => {
  expect(
    shop([mask(customer, Mask.null()), mask(customer, Mask.redact())]).build,
  ).toThrow("Conflicting masking rules")
  const treatments: MaskingStrategy[] = [
    Mask.keep(),
    Mask.syntheticName({ domain: "people" }),
    Mask.identifier({ domain: "", prefix: "", length: 4 }),
    Mask.identifier({ domain: "people", prefix: "", length: 0 }),
    // @ts-expect-error An older compiler must reject unknown strategies.
    { strategy: "Unsupported" },
  ]
  for (const treatment of treatments)
    expect(shop([mask(customer, treatment)]).build).toThrow(
      "Unsupported or incompatible",
    )
})

it("rejects conflicting formats for one mapping domain even when one class is unused", () => {
  const identifier = (length: number) =>
    Mask.identifier({ prefix: "", domain: "parties", length })
  const { role, orders, build } = shop([
    mask(customer, identifier(6)),
    mask(DataClass.BusinessReference, identifier(8)),
  ])
  new Form(orders, "capture", {
    role,
    form: () => ({ customer: customerRef }),
  })
  expect(build).toThrow("mapping domain")
  expect(
    shop([
      mask(
        customer,
        Mask.identifier({ domain: "platform.email", length: 8, prefix: "" }),
      ),
    ]).build,
  ).toThrow("mapping domain")
})

it("rejects conflicting strategies for one process state path in a manifest", () => {
  const { role, orders, build } = shop([mask(DataClass.Category, Mask.keep())])
  new Form(orders, "capture", {
    role,
    form: () => ({ tier: TextField({ classification: DataClass.Category }) }),
  })
  const manifest = build()
  const policy = readFormMaskingPolicy(manifest)!
  const tier = policy.rules[0]!
  expect(() =>
    readFormMaskingPolicy({
      ...manifest,
      extensions: {
        [MASKING_POLICY_EXTENSION]: {
          ...policy,
          rules: [tier, { ...tier, strategy: "Redact" }],
        },
      },
    }),
  ).toThrow("Conflicting masking rules")
})
