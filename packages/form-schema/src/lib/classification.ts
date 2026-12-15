import { Schema } from "effect"
import { FormClassification, FormSensitivity } from "./form-annotations"

/** Static model vocabulary. Export strategies belong to the policy compiler. */
export const DataClass = {
  StreetAddress: "StreetAddress",
  City: "City",
  Postcode: "Postcode",
  PaymentStatus: "PaymentStatus",
  ProductCode: "ProductCode",
  Quantity: "Quantity",
  RecordId: "RecordId",
  FirstName: "FirstName",
  LastName: "LastName",
  BusinessReference: "BusinessReference",
  PersonName: "PersonName",
  Email: "Email",
  FreeText: "FreeText",
  PersonalIdentifier: "PersonalIdentifier",
  Category: "Category",
  HealthInformation: "HealthInformation",
} as const
export type DataClass = (typeof DataClass)[keyof typeof DataClass]

export const Sensitivity = {
  Internal: "Internal",
  Personal: "Personal",
  Sensitive: "Sensitive",
  Confidential: "Confidential",
} as const
export type Sensitivity = (typeof Sensitivity)[keyof typeof Sensitivity]

export const defaultSensitivity = {
  StreetAddress: Sensitivity.Personal,
  City: Sensitivity.Personal,
  Postcode: Sensitivity.Personal,
  PaymentStatus: Sensitivity.Internal,
  ProductCode: Sensitivity.Internal,
  Quantity: Sensitivity.Internal,
  RecordId: Sensitivity.Internal,
  FirstName: Sensitivity.Personal,
  LastName: Sensitivity.Personal,
  BusinessReference: Sensitivity.Internal,
  PersonName: Sensitivity.Personal,
  Email: Sensitivity.Personal,
  FreeText: Sensitivity.Personal,
  PersonalIdentifier: Sensitivity.Personal,
  Category: Sensitivity.Internal,
  HealthInformation: Sensitivity.Sensitive,
} satisfies Record<DataClass, Sensitivity>

export const OrganisationDataClass = Schema.Struct({
  id: Schema.String.check(
    Schema.isPattern(
      /^(?!(?:pf|processfocus|platform|system)\.)[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/,
    ),
  ),
  extends: Schema.Enum(DataClass),
  sensitivity: Schema.Enum(Sensitivity),
}).check(
  Schema.makeFilter((kind) =>
    permitsSensitivity(kind.extends, kind.sensitivity),
  ),
)
export type OrganisationDataClass = typeof OrganisationDataClass.Type
export type Classification = DataClass | OrganisationDataClass

/** Attach static masking metadata without changing the schema's value type. */
export const classifiedAs =
  (kind: Classification, sensitivity?: Sensitivity) =>
  <S extends Schema.Top>(schema: S): S["Rebuild"] =>
    schema.annotate({
      [FormClassification]: kind,
      ...(sensitivity === undefined ? {} : { [FormSensitivity]: sensitivity }),
    })

const protection = {
  Internal: 0,
  Personal: 1,
  Sensitive: 2,
  Confidential: 3,
} satisfies Record<Sensitivity, number>

export const permitsSensitivity = (
  kind: Classification,
  level: Sensitivity,
): boolean => {
  // Standard Email also covers shared mailboxes. A derived class sets its own floor.
  const floor =
    typeof kind === "string"
      ? kind === DataClass.Email
        ? Sensitivity.Internal
        : defaultSensitivity[kind]
      : kind.sensitivity
  return protection[level] >= protection[floor]
}

export const defineDataClass = (definition: {
  readonly id: string
  readonly extends: DataClass
  readonly sensitivity?: Sensitivity
}): OrganisationDataClass => {
  const {
    id,
    extends: parent,
    sensitivity = defaultSensitivity[parent],
  } = definition
  const kind = { id, extends: parent, sensitivity }
  if (!Schema.is(OrganisationDataClass)(kind))
    throw new Error(
      "Invalid data class: expected a non-reserved namespaced ID, standard parent and compatible sensitivity",
    )
  return Object.freeze(kind)
}
