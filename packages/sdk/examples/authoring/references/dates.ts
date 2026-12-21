// Browser-safe. Copy into the app and use calendarDate("Start date") in a Struct.
import { DateTime, Option, Schema as S } from "effect"
import { DateField } from "processfocus/forms"

// DateField can turn a non-leap February 29 into March 1 before Form.validate.
// Check the original text, retaining DateField's picker and UTC decoding.
// Accept a calendar day or its UTC midnight representation after persistence.
export function calendarDate(label: string) {
  return S.String.check(
    S.makeFilter((text) => {
      const parsed = DateTime.make(text)
      if (Option.isSome(parsed)) {
        const day = DateTime.formatIsoDateUtc(parsed.value)
        if (
          text === day ||
          text === `${day}T00:00:00.000Z` ||
          text === `${day}T00:00:00Z`
        )
          return true
      }
      return "Enter a valid calendar date"
    }),
  ).pipe(S.decodeTo(DateField({ label })))
}

// Form.validate sees DateTime.Utc. Later tasks can get ISO strings from saved
// JSON even when the SDK infers DateTime.Utc. Use for known valid inputs only.
export const dateText = (value: DateTime.Utc | string) =>
  DateTime.formatIsoDateUtc(DateTime.makeUnsafe(value))
