import { DataClass, type MaskingStrategy, Sensitivity } from "@pf/form-schema"

export class FormPolicyError extends Error {
  readonly _tag = "FormPolicyError"
}

export const retainedAnswer = (parent: DataClass, level: Sensitivity) =>
  level === Sensitivity.Internal &&
  (parent === DataClass.ProductCode ||
    parent === DataClass.Quantity ||
    parent === DataClass.PaymentStatus)

export const allowed = (
  parent: DataClass,
  level: Sensitivity,
  strategy: MaskingStrategy["strategy"],
): boolean => {
  if (strategy === "Redact" || strategy === "Null") return true
  if (strategy === "Keep")
    return (
      retainedAnswer(parent, level) ||
      (parent === DataClass.Category && level === Sensitivity.Internal)
    )
  return strategyFor(parent, level) === strategy
}

export { defaultSensitivity as defaults } from "@pf/form-schema"

export const strategyFor = (
  kind: DataClass,
  level: Sensitivity,
): Exclude<MaskingStrategy["strategy"], "Keep" | "Null"> | undefined => {
  if (level === Sensitivity.Confidential || level === Sensitivity.Sensitive)
    return "Redact"
  switch (kind) {
    case DataClass.Email:
      return "SyntheticEmail"
    case DataClass.PersonalIdentifier:
    case DataClass.RecordId:
    case DataClass.BusinessReference:
      return "PseudonymousIdentifier"
    case DataClass.FirstName:
    case DataClass.LastName:
    case DataClass.PersonName:
      return level === Sensitivity.Personal ? "SyntheticName" : undefined
    case DataClass.Quantity:
    case DataClass.PaymentStatus:
    case DataClass.ProductCode:
    case DataClass.Category:
    case DataClass.HealthInformation:
      return undefined
    case DataClass.StreetAddress:
    case DataClass.City:
    case DataClass.Postcode:
    case DataClass.FreeText:
      return level === Sensitivity.Personal ? "Redact" : undefined
  }
}
