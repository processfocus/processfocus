"use client"

import { createContext, useContext, useMemo } from "react"
import {
  type PlatformLocales,
  getPlatformTranslator,
} from "@/lib/platform-translations"

export const PlatformLocaleContext = createContext<PlatformLocales>({})

export function usePlatformTranslator() {
  const locales = useContext(PlatformLocaleContext)
  return useMemo(() => getPlatformTranslator(locales), [locales])
}
