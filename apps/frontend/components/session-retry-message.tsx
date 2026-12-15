"use client"

import { useContext } from "react"
import { PlatformLocaleContext } from "./platform-locale-context"
import {
  type PlatformLocales,
  getPlatformTranslator,
  platformLanguage,
} from "@/lib/platform-translations"

export function SessionRetryMessage({
  fallback,
}: {
  fallback: PlatformLocales
}) {
  const { readerLocale, browserLocales, organisationLocale } = useContext(
    PlatformLocaleContext,
  )
  const locales = {
    readerLocale,
    browserLocales: browserLocales ?? fallback.browserLocales,
    organisationLocale: organisationLocale ?? fallback.organisationLocale,
  }
  const t = getPlatformTranslator(locales)
  return (
    <p lang={platformLanguage(locales)}>
      {t("Session verification is temporarily busy. Try again shortly.")}{" "}
      {t("Refresh this page to try again.")}
    </p>
  )
}
