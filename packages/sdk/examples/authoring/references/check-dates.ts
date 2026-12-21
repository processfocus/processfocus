// Run with Bun. Adapt the examples to the registered downstream Forms too.
import assert from "node:assert/strict"
import { DateTime, Effect, Schema as S } from "effect"
import { FormDateInput, fieldAnnotation } from "processfocus/forms"
import { calendarDate, dateText } from "./dates"

const schedule = S.Struct({
  installed: calendarDate("Installed"),
  nextService: calendarDate("Next service"),
})

// Use this check in the Form's validate callback, after decoding.
const validate = ({ installed, nextService }: typeof schedule.Type) =>
  Effect.succeed(
    DateTime.isLessThan(nextService, installed)
      ? "Service must be on or after installation"
      : undefined,
  )

const decode = S.decodeUnknownSync(schedule)
const input = { installed: "2028-02-29", nextService: "2028-03-01" }
const decoded = decode(input)
assert.equal(
  fieldAnnotation(schedule.fields.installed.ast, FormDateInput),
  true,
)
assert.throws(() => decode({ ...input, installed: "2027-02-29" }))
assert.equal(await Effect.runPromise(validate(decoded)), undefined)
assert(
  await Effect.runPromise(
    validate(decode({ ...input, nextService: "2028-02-28" })),
  ),
)

const stored = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      installed: S.String,
      nextService: S.String,
    }),
  ),
)(JSON.stringify(decoded))
assert.equal(dateText(decoded.nextService), input.nextService)
assert.equal(dateText(stored.nextService), input.nextService)
assert.equal(dateText(decode(stored).installed), input.installed)
// In application tests, pass the saved record to the actual downstream
// resolveDefaults, getSummary and resolveOriginalValues callbacks.
console.log("Date picker, leap year, ordering and JSON round-trip passed.")
