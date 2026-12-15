import { type Resource, type TFunction, createInstance } from "i18next"
import dutchMessages from "./platform-translations.nl.json"

export interface PlatformLocales {
  readonly readerLocale?: string | null | undefined
  readonly browserLocales?: readonly string[] | undefined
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

function resolveLocales(
  { readerLocale, browserLocales = [], organisationLocale }: PlatformLocales,
  resources: Resource,
) {
  const languages: string[] = []
  let locale: string | undefined
  for (const preference of [
    readerLocale,
    ...browserLocales,
    organisationLocale,
  ]) {
    const hierarchy = localeHierarchy(preference)
    const supported = hierarchy.filter(
      (language) => language === "en" || Object.hasOwn(resources, language),
    )
    if (!supported.length) continue
    // Keep the first supported regional locale for Intl formatting.
    locale ??= hierarchy[0]
    languages.push(...supported)
    // English source keys are complete, so never search lower preferences.
    if (supported.includes("en")) break
  }
  return { languages, locale: locale ?? "en" }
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
  return (locales) => {
    const { languages, locale } = resolveLocales(locales, resources)
    return Object.assign(i18n.getFixedT(languages), { locale })
  }
}

const catalogs = { nl: { translation: dutchMessages } }

export const getPlatformTranslator = createPlatformTranslations(catalogs)

export function platformLanguage(locales: PlatformLocales) {
  return resolveLocales(locales, catalogs).languages[0] ?? "en"
}
