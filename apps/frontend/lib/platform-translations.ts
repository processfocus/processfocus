import { type Resource, type TFunction, createInstance } from "i18next"
import dutchMessages from "./platform-translations.nl.json"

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
): (locales: PlatformLocales) => TFunction & { locale?: string } {
  const i18n = createInstance()
  void i18n.init({
    resources,
    // The bundled catalogs must be ready for the first render on server and browser.
    initAsync: false,
    // React escapes interpolated text, including organisation-authored labels.
    interpolation: { escapeValue: false },
    lng: "en",
    fallbackLng: false,
    keySeparator: false,
    nsSeparator: false,
    returnEmptyString: false,
  })

  // Bind the lookup order to the reader without changing the shared instance.
  return ({ readerLocale, organisationLocale }) => {
    const reader = localeHierarchy(readerLocale)
    const organisation = localeHierarchy(organisationLocale)
    // English source keys are complete; a regional reader uses the base
    // language catalog but keeps the full locale for Intl formatting.
    const languages = reader.includes("en")
      ? reader
      : [...reader, ...organisation]
    const supported = [reader, organisation].find((hierarchy) =>
      hierarchy.some(
        (language) =>
          language === "en" || i18n.hasResourceBundle(language, "translation"),
      ),
    )
    return Object.assign(i18n.getFixedT(languages), {
      locale: supported?.[0] ?? "en",
    })
  }
}

const catalogs = { nl: { translation: dutchMessages } }

export const getPlatformTranslator = createPlatformTranslations(catalogs)

export function platformLanguage({
  readerLocale,
  organisationLocale,
}: PlatformLocales) {
  return (
    [
      ...localeHierarchy(readerLocale),
      ...localeHierarchy(organisationLocale),
    ].find(
      (language) => language === "en" || Object.hasOwn(catalogs, language),
    ) ?? "en"
  )
}
