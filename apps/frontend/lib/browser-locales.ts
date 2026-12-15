import { headers } from "next/headers"
import { cache } from "react"

export const getBrowserLocales = cache(async () => {
  const value = (await headers()).get("accept-language")
  if (!value) return []

  return value
    .split(",")
    .flatMap((entry) => {
      const match =
        /^([a-z0-9-]+)(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(
          entry.trim(),
        )
      if (!match?.[1]) return []
      const quality = Number(match[2] ?? 1)
      return quality > 0 ? [{ locale: match[1], quality }] : []
    })
    .sort((a, b) => b.quality - a.quality)
    .map(({ locale }) => locale)
})
