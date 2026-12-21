// Browser-safe field for positive prices in a currency with two decimal places.
// Check the typed digits before converting to a number. If an amount would
// change during arithmetic, JSON storage or display, ask for a smaller one.
import { Schema as S } from "effect"
import { NumberFieldFrom, NumberFromString } from "processfocus/forms"

function decimal(text: string) {
  const [whole = "", fraction = ""] = text.split(".")
  return `${whole.replace(/^0+/, "") || "0"}.${fraction.padEnd(2, "0")}`
}

function exactCents(text: string) {
  const amount = Number(text)
  const original = decimal(text)
  const expected = Number(original.replace(".", ""))
  return (
    (Number.isSafeInteger(expected) &&
      expected === cents(amount) &&
      original === amount.toFixed(2) &&
      original === decimal(String(amount))) ||
    "Enter a smaller amount that preserves every cent"
  )
}

const price = S.String.check(
  S.isPattern(/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/, {
    message: "Enter dollars and cents, for example 19.95",
  }),
  S.makeFilter(exactCents),
)
  .pipe(S.decodeTo(NumberFromString))
  .check(
    S.isFinite(),
    S.isGreaterThan(0, { message: "Enter an amount greater than zero" }),
  )

export function positivePrice(label: string, description?: string) {
  return NumberFieldFrom(price, { label, description, required: true })
}

// Apply only to a validated price. Compare thresholds and multiply in
// integer cents. Check Number.isSafeInteger on totals before accepting them.
export const cents = (value: number) => Math.round(value * 100)
