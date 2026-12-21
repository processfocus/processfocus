import { Schema as S } from "effect"
import { LookupField } from "processfocus/forms"

// Both are server searches. No catalogue or service imports in the browser.
export const cartridgeRequest = S.Struct({
  model: LookupField({ label: "Printer model" }),
  cartridge: LookupField({ label: "Cartridge" }),
})
