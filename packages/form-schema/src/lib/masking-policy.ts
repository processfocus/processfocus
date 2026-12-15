import { Schema } from "effect"
import type { Classification } from "./classification"

const domain = Schema.String.check(Schema.isPattern(/\S/))
export const IdentifierMask = Schema.Struct({
  strategy: Schema.Literal("PseudonymousIdentifier"),
  domain,
  prefix: Schema.String,
  length: Schema.Int.check(Schema.isGreaterThan(0)),
})
export const SyntheticMask = Schema.Struct({
  strategy: Schema.Literals(["SyntheticEmail", "SyntheticName"]),
  domain,
})
export const SimpleMask = Schema.Struct({
  strategy: Schema.Literals(["Keep", "Redact", "Null"]),
})
export const MaskingStrategy = Schema.Union([
  IdentifierMask,
  SyntheticMask,
  SimpleMask,
])
export type MaskingStrategy = typeof MaskingStrategy.Type

export const Mask = {
  identifier: (
    options: Omit<typeof IdentifierMask.Type, "strategy">,
  ): MaskingStrategy => ({
    strategy: "PseudonymousIdentifier",
    domain: options.domain,
    prefix: options.prefix,
    length: options.length,
  }),
  syntheticEmail: ({
    domain,
  }: {
    readonly domain: string
  }): MaskingStrategy => ({ strategy: "SyntheticEmail", domain }),
  syntheticName: ({
    domain,
  }: {
    readonly domain: string
  }): MaskingStrategy => ({ strategy: "SyntheticName", domain }),
  keep: (): MaskingStrategy => ({ strategy: "Keep" }),
  redact: (): MaskingStrategy => ({ strategy: "Redact" }),
  null: (): MaskingStrategy => ({ strategy: "Null" }),
}

interface MaskingRule {
  readonly classification: Classification
  readonly treatment: MaskingStrategy
}
export type MaskingPolicy = readonly MaskingRule[]

export const mask = (
  classification: Classification,
  treatment: MaskingStrategy,
): MaskingRule => ({ classification, treatment })
export const defineMaskingPolicy = (rules: MaskingPolicy): MaskingPolicy =>
  Object.freeze([...rules])
