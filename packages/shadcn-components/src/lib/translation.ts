"use client"

import { createContext, useContext } from "react"

export interface Translate {
  readonly locale?: string
  (message: string): string
  (message: string, values: Record<string, string | number>): string
}

// Outside the Dashboard, shared controls use the original English wording.
export const english: Translate = (
  message: string,
  values?: Record<string, string | number>,
) =>
  message.replace(/{{(\w+)}}/g, (token, key: string) =>
    String(values?.[key] ?? token),
  )

export const TranslationContext = createContext<Translate>(english)
export const useTranslation = () => useContext(TranslationContext)
