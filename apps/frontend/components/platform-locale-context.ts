"use client"

import { createContext, useContext, useMemo } from "react"
import {
  type PlatformLocales,
  getPlatformTranslator,
} from "@/lib/platform-translations"

export const PlatformLocaleContext = createContext<PlatformLocales>({})

export function usePlatformTranslator() {
  const { readerLocale, organisationLocale } = useContext(PlatformLocaleContext)
  return useMemo(
    () => getPlatformTranslator({ readerLocale, organisationLocale }),
    [readerLocale, organisationLocale],
  )
}
