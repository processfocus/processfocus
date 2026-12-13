"use client"

import { type ReactNode, useEffect, useMemo } from "react"
import { TranslationContext } from "@pf/shadcn-components"
import { PlatformLocaleContext } from "./platform-locale-context"
import {
  type PlatformLocales,
  getPlatformTranslator,
  platformLanguage,
} from "@/lib/platform-translations"

export function PlatformLocaleProvider({
  locales,
  children,
}: {
  locales: PlatformLocales
  children: ReactNode
}) {
  const language = platformLanguage(locales)
  const t = useMemo(() => getPlatformTranslator(locales), [locales])
  // Portalled menus inherit from the document, outside the server-rendered subtree.
  useEffect(() => {
    const root = document.documentElement
    const previous = root.lang
    root.lang = language
    return () => {
      root.lang = previous
    }
  }, [language])

  return (
    <PlatformLocaleContext value={locales}>
      <div className="contents" lang={language}>
        <TranslationContext value={t}>{children}</TranslationContext>
      </div>
    </PlatformLocaleContext>
  )
}
