import { type Resource, type TFunction, createInstance } from "i18next"

export interface PlatformLocales {
  readonly readerLocale?: string | null | undefined
  readonly organisationLocale?: string | null | undefined
}

function localeHierarchy(locale: string | null | undefined): string[] {
  if (!locale) return []
  try {
    const { baseName, language } = new Intl.Locale(
      locale.trim().replaceAll("_", "-"),
    )
    return baseName === language ? [language] : [baseName, language]
  } catch {
    return []
  }
}

export function createPlatformTranslations(
  resources: Resource,
): (locales: PlatformLocales) => TFunction {
  const i18n = createInstance()
  void i18n.init({
    resources,
    // The bundled catalogs must be ready for the first render on server and browser.
    initAsync: false,
    lng: "en",
    fallbackLng: false,
    keySeparator: false,
    nsSeparator: false,
    returnEmptyString: false,
  })

  // Bind the lookup order to the reader without changing the shared instance.
  return ({ readerLocale, organisationLocale }) =>
    i18n.getFixedT([
      ...localeHierarchy(readerLocale),
      ...localeHierarchy(organisationLocale),
    ])
}

export const getPlatformTranslator = createPlatformTranslations({
  nl: {
    translation: {
      Submit: "Verzenden",
      "Submission options": "Verzendopties",
      "Submit without waiting": "Verzenden zonder te wachten",
      "Skip scheduled waits for this process run. Tasks and automated actions still run normally.":
        "Sla geplande wachttijden voor deze procesuitvoering over. Taken en automatische acties verlopen zoals gewoonlijk.",
    },
  },
})
