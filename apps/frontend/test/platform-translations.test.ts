import {
  createPlatformTranslations,
  getPlatformTranslator,
} from "../lib/platform-translations"
import { expect, test } from "bun:test"

test("falls back per message from a partial reader catalog", () => {
  const getTranslator = createPlatformTranslations({
    fr: { translation: { Submit: "Envoyer" } },
    nl: { translation: { "Submission options": "Verzendopties" } },
  })
  const t = getTranslator({
    readerLocale: "fr-CA",
    organisationLocale: "nl-NL",
  })

  expect(t("Submit")).toBe("Envoyer")
  expect(t("Submission options")).toBe("Verzendopties")
  expect(t("Submit without waiting")).toBe("Submit without waiting")
})

test("binds each reader independently and skips missing catalogs", async () => {
  const dutch = getPlatformTranslator({
    readerLocale: "nl-NL",
    organisationLocale: "en",
  })
  const english = getPlatformTranslator({
    readerLocale: "de",
    organisationLocale: "en",
  })
  const organisationDefault = getPlatformTranslator({
    organisationLocale: "nl-NL",
  })

  const results = await Promise.all(
    [dutch, english, organisationDefault].map(async (t) => {
      const submit = t("Submit")
      await Promise.resolve()
      return [submit, t("Submission options")]
    }),
  )

  expect(results).toEqual([
    ["Verzenden", "Verzendopties"],
    ["Submit", "Submission options"],
    ["Verzenden", "Verzendopties"],
  ])
})
