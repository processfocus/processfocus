import { Result, Schema } from "effect"
import { GraphQLError } from "graphql"
import { ClientError } from "graphql-request"
import { validationMessage } from "@pf/form"
import { EmailField, NumberField, RadioField } from "@pf/form-schema"
import {
  formatSubmissionIssues,
  submissionValidationFailure,
} from "@pf/form-submission-schema"
import {
  getDisplayErrorMessage,
  submissionErrors,
} from "../lib/errors/get-display-error-message"
import {
  createPlatformTranslations,
  getPlatformTranslator,
} from "../lib/platform-translations"
import { expect, test } from "bun:test"

test("process state translates fetch failures but retains other diagnostics", () => {
  const t = getPlatformTranslator({ organisationLocale: "nl-BE" })
  const display = (error: Error) =>
    getDisplayErrorMessage(error, t("Unknown error"), t, "processState")
  expect(display(new TypeError("Failed to fetch"))).toBe(
    "Kan de gegevens niet ophalen. Controleer je verbinding en probeer het opnieuw.",
  )
  expect(display(new Error("Request interrupted: 42"))).toBe(
    "Request interrupted: 42",
  )
})

test("falls back per message from a partial reader catalog", () => {
  const getTranslator = createPlatformTranslations({
    fr: { translation: { Submit: "Envoyer" } },
    nl: { translation: { "Start options": "Startopties" } },
    de: { translation: { Cancel: "Abbrechen" } },
  })
  const t = getTranslator({
    readerLocale: "fr-CA",
    browserLocales: ["nl-BE"],
    organisationLocale: "de",
  })

  expect(t("Submit")).toBe("Envoyer")
  expect(t("Start options")).toBe("Startopties")
  expect(t("Cancel")).toBe("Abbrechen")
  expect(t("Start without waiting")).toBe("Start without waiting")
})

test("binds each reader independently and skips missing catalogs", async () => {
  const dutch = getPlatformTranslator({
    browserLocales: ["nl-NL"],
    organisationLocale: "en",
  })
  const english = getPlatformTranslator({
    readerLocale: "de",
    browserLocales: ["en-GB", "nl"],
    organisationLocale: "nl",
  })
  const englishReader = getPlatformTranslator({
    readerLocale: "en-US",
    browserLocales: ["nl-BE"],
    organisationLocale: "nl-NL",
  })
  const organisationDefault = getPlatformTranslator({
    organisationLocale: "nl-NL",
  })

  const results = await Promise.all(
    [dutch, english, organisationDefault, englishReader].map(async (t) => {
      const submit = t("Submit")
      await Promise.resolve()
      return [submit, t("Start options")]
    }),
  )

  expect(results).toEqual([
    ["Verzenden", "Startopties"],
    ["Submit", "Start options"],
    ["Verzenden", "Startopties"],
    ["Submit", "Start options"],
  ])
})

function validationError(failure: Schema.SchemaError) {
  const details = submissionValidationFailure(failure)
  return new ClientError(
    {
      status: 200,
      body: "",
      headers: new Headers(),
      errors: [
        new GraphQLError("Validation failed", {
          extensions: { code: "InputValidationError", ...details },
        }),
      ],
    },
    { query: "mutation Submit" },
  )
}

test("client and server translate default expectations but preserve differing expectations and explicit messages", async () => {
  const original = "must be a valid email address"
  const limitMessage = "Expected a value greater than 0"
  const schema = Schema.Struct({
    answer: RadioField({
      options: [
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ],
    }),
    name: Schema.String.check(Schema.isTrimmed()),
    items: Schema.Array(Schema.String),
    id: Schema.String.check(Schema.isUUID()),
    precision: NumberField().check(
      Schema.isGreaterThan(0, { expected: "a value greater than 0.00" }),
    ),
    code: Schema.String.check(Schema.isPattern(/^[a-z]+$/)),
    pairs: NumberField().check(Schema.isMultipleOf(2)),
    amount: NumberField().check(Schema.isGreaterThan(0)),
    matchingDefault: NumberField().check(
      Schema.isGreaterThan(0, { expected: "a value greater than 0" }),
    ),
    custom: NumberField().check(
      Schema.isGreaterThan(0, { message: limitMessage }),
    ),
    email: EmailField(),
    other: Schema.String.check(
      Schema.makeFilter(() => false, { message: original }),
    ),
  })
  const values = {
    answer: "old",
    name: " a ",
    items: 3,
    id: "bad",
    precision: -1,
    code: "ABC",
    pairs: 3,
    amount: -1,
    matchingDefault: -1,
    custom: -1,
    email: "invalid",
    other: "authored",
  }
  const decoded = Schema.decodeUnknownResult(schema, { errors: "all" })(values)
  if (Result.isSuccess(decoded)) throw new Error("Expected rejected submission")
  const error = validationError(decoded.failure)
  await Promise.all(
    ["nl-BE", "en"].map(async (readerLocale) => {
      const t = getPlatformTranslator({ readerLocale })
      const expected =
        readerLocale === "en" ? original : "Vul een geldig e-mailadres in"
      const limit =
        readerLocale === "en" ? limitMessage : "Vul een waarde groter dan 0 in"
      const id =
        readerLocale === "en" ? "Expected a UUID" : "Vul een geldige UUID in"
      const answer =
        readerLocale === "en"
          ? 'Expected "yes" | "no"'
          : 'Kies een van de volgende opties: "yes" | "no"'
      const name =
        readerLocale === "en"
          ? "Expected a string with no leading or trailing whitespace"
          : "Verwijder de witruimte aan het begin en einde van de tekst."
      const items =
        readerLocale === "en"
          ? "Expected array"
          : "Vul een lijst met waarden in"
      const precision = "Expected a value greater than 0.00"
      const pattern =
        readerLocale === "en"
          ? "Expected a string matching the RegExp ^[a-z]+$"
          : "Vul tekst in die voldoet aan het patroon ^[a-z]+$"
      const multiple =
        readerLocale === "en"
          ? "Expected a value that is a multiple of 2"
          : "Vul een veelvoud van 2 in"
      const client = formatSubmissionIssues(decoded.failure, (message) =>
        validationMessage(message, t),
      )
      expect(client.map((issue) => issue.message)).toEqual([
        answer,
        name,
        items,
        id,
        precision,
        pattern,
        multiple,
        limit,
        limit,
        limitMessage,
        expected,
        original,
      ])
      expect(submissionErrors(error, "fallback", t)).toEqual([
        { field: "answer", message: answer },
        { field: "name", message: name },
        { field: "items", message: items },
        { field: "id", message: id },
        { field: "precision", message: precision },
        { field: "code", message: pattern },
        { field: "pairs", message: multiple },
        { field: "amount", message: limit },
        { field: "matchingDefault", message: limit },
        { field: "custom", message: limitMessage },
        { field: "email", message: expected },
        { field: "other", message: original },
      ])
    }),
  )
  expect(error.response.errors?.[0]?.extensions).toMatchObject({
    code: "InputValidationError",
    errors: [
      { field: "answer", message: 'Expected "yes" | "no"' },
      {
        field: "name",
        message: "Expected a string with no leading or trailing whitespace",
      },
      { field: "items", message: "Expected array" },
      { field: "id", message: "Expected a UUID" },
      { field: "precision", message: "Expected a value greater than 0.00" },
      {
        field: "code",
        message: "Expected a string matching the RegExp ^[a-z]+$",
      },
      { field: "pairs", message: "Expected a value that is a multiple of 2" },
      { field: "amount", message: limitMessage },
      { field: "matchingDefault", message: limitMessage },
      { field: "custom", message: limitMessage },
      { field: "email", message: original },
      { field: "other", message: original },
    ],
  })
})

test("Dutch submission errors keep nested authored choices aligned with generated constraints", () => {
  const choices = Schema.Literals(["yes", "no"])
  const authored = 'Expected "yes" | "no"'
  const schema = Schema.Struct({
    rows: Schema.Array(
      Schema.Struct({
        choice: choices,
        custom: choices.annotate({ message: authored }),
        quantity: Schema.NumberFromString.check(Schema.isInt()),
      }),
    ),
    minimum: Schema.Number.check(Schema.isGreaterThanOrEqualTo(2)),
    maximum: Schema.Number.check(Schema.isLessThanOrEqualTo(2)),
    below: Schema.Number.check(Schema.isLessThan(2)),
    range: Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
    short: Schema.String.check(Schema.isMinLength(2)),
    long: Schema.String.check(Schema.isMaxLength(2)),
    id: Schema.String.check(Schema.isUUID(4)),
  })
  const decoded = Schema.decodeUnknownResult(schema, { errors: "all" })({
    rows: [{ choice: "old", custom: "old", quantity: "1.5" }],
    minimum: 1,
    maximum: 3,
    below: 2,
    range: 4,
    short: "",
    long: "abc",
    id: "bad",
  })
  if (Result.isSuccess(decoded)) throw new Error("Expected rejected submission")
  const error = validationError(decoded.failure)
  const t = getPlatformTranslator({ readerLocale: "nl" })
  expect(submissionErrors(error, "fallback", t)).toEqual([
    {
      field: "rows.0.choice",
      message: 'Kies een van de volgende opties: "yes" | "no"',
    },
    { field: "rows.0.custom", message: authored },
    { field: "rows.0.quantity", message: "Vul een geheel getal in" },
    { field: "minimum", message: "Vul een waarde van minimaal 2 in" },
    { field: "maximum", message: "Vul een waarde van maximaal 2 in" },
    { field: "below", message: "Vul een waarde kleiner dan 2 in" },
    { field: "range", message: "Vul een waarde tussen 1 en 3 in" },
    { field: "short", message: "De minimale lengte is 2" },
    { field: "long", message: "De maximale lengte is 2" },
    { field: "id", message: "Vul een geldige UUID v4 in" },
  ])
})

test("submission conflicts retain the execution ID and unknown server messages stay actionable", () => {
  const t = getPlatformTranslator({ readerLocale: "nl" })
  const failure = (code: string, message: string) =>
    new ClientError(
      {
        status: 200,
        headers: new Headers(),
        body: "",
        errors: [
          new GraphQLError(message, {
            extensions: { code, executionId: "pex-42" },
          }),
        ],
      },
      { query: "mutation Submit" },
    )
  expect(
    submissionErrors(
      failure(
        "ExecutionIdConflictError",
        "executionId is already used for a different process start: pex-42",
      ),
      "fallback",
      t,
    )[0]?.message,
  ).toBe(
    "Deze uitvoerings-ID is al gebruikt om een ander proces te starten: pex-42",
  )
  expect(
    submissionErrors(
      failure("OrganisationError", "Select a different account"),
      "fallback",
      t,
    )[0]?.message,
  ).toBe("Select a different account")
})

test.each([
  [
    "NotAuthorized",
    "User is not authorized to act on behalf of pat@example.com",
    "Je mag niet namens pat@example.com handelen.",
  ],
  [
    "NotAuthorized",
    "Provider user target for field approver is not authorized",
    "De gekozen gebruiker voor het veld approver is niet bevoegd.",
  ],
  [
    "NotAuthorized",
    "User is not authorized to modify field salary",
    "Je mag het veld salary niet wijzigen.",
  ],
  [
    "NotAuthorized",
    "Provider user field approver requires a non-empty value",
    "Kies een gebruiker voor het veld approver.",
  ],
  [
    "NotAuthorized",
    "Only the assigned reviewer can sign",
    "Only the assigned reviewer can sign",
  ],
  [
    "NotAuthorized",
    "You do not have permission to access this form.",
    "Je hebt geen toegang tot dit formulier.",
  ],
  [
    "NotAuthorized",
    "User pat is not authorized to create list orders",
    "Gebruiker pat mag geen records aan de lijst orders toevoegen.",
  ],
  [
    "NotAuthorized",
    "User pat is not authorized to update list sales/orders",
    "Gebruiker pat mag geen records in de lijst sales/orders wijzigen.",
  ],
  [
    "NotAuthorized",
    "User pat is not authorized to access list orders",
    "Gebruiker pat heeft geen toegang tot de lijst orders.",
  ],
  [
    "NotAuthorized",
    "User pat is not authorized to delete from list orders",
    "Gebruiker pat mag geen records uit de lijst orders verwijderen.",
  ],
  [
    "NotAuthorized",
    "Process start is not available",
    "Je kunt dit proces niet starten.",
  ],
  [
    "NotAuthorized",
    "Not authorized to complete step",
    "Je mag deze stap niet voltooien.",
  ],
  [
    "NotAuthorized",
    "Not authorized to skip scheduled waits for this process",
    "Je mag de geplande wachttijden voor dit proces niet overslaan.",
  ],
  ["INTERNAL_ERROR", "Internal server error", "Interne serverfout"],
])("submission error: %s — %s", (code, message, dutch) => {
  const error = new ClientError(
    {
      status: 200,
      headers: new Headers(),
      body: "",
      errors: [new GraphQLError(message, { extensions: { code } })],
    },
    { query: "mutation Submit" },
  )
  for (const readerLocale of ["nl-NL", "en"]) {
    const t = getPlatformTranslator({ readerLocale })
    expect(submissionErrors(error, "fallback", t)).toEqual([
      { field: "", message: readerLocale === "en" ? message : dutch },
    ])
  }
})

test("resolves timeline plurals through regional Dutch and preserves authored names", () => {
  const t = getPlatformTranslator({
    readerLocale: "nl-BE",
    organisationLocale: "en",
  })
  expect(t("{{count}} completed system step", { count: 1 })).toBe(
    "1 voltooide systeemstap",
  )
  expect(t("{{count}} completed system step", { count: 2 })).toBe(
    "2 voltooide systeemstappen",
  )
  expect(t("Correction required: {{name}}", { name: "R&D <review>" })).toBe(
    "Correctie nodig: R&D <review>",
  )
})
