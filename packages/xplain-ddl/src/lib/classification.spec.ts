import { Effect } from "effect"
import { parse } from "./xplain-ddl.js"
import { expect, it } from "bun:test"

it("keeps classification keywords usable as identifiers", async () => {
  const program = await Effect.runPromise(
    parse(`base as (A10).
base classify (A10).
type thing = as, classify.
type known as "ka" = as.
classify base as as "Label".
classify thing its classify as "Category".`),
  )
  expect(program.types[0]?.attributes).toMatchObject([
    { name: "as", classification: "Label" },
    { name: "classify", classification: "Category" },
  ])
})

it("reports unknown and conflicting classification targets at each offending declaration", async () => {
  const errors = await Effect.runPromise(
    Effect.flip(
      parse(`base email (A320).
type contact = billing_email.
classify base email as "Email".
classify contact its billing_email as "BillingEmail".
  classify base missing as "Email".
  classify company its email as "Email".
  classify contact its email as "Email".
  classify base email as "Credential".
  classify contact its billing_email as "Other".`),
    ),
  )

  expect(errors).toMatchObject([
    { line: 5, column: 3, message: expect.stringContaining("missing") },
    { line: 6, column: 3, message: expect.stringContaining("company") },
    { line: 7, column: 3, message: expect.stringContaining("email") },
    { line: 8, column: 3, message: expect.stringContaining("Conflicting") },
    { line: 9, column: 3, message: expect.stringContaining("Conflicting") },
  ])
})
