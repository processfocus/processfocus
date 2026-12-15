import "server-only"
import { cache } from "react"
import { getSessionWithTokenAndExpiry } from "@/lib/auth/session"
import { getDashboardIdentity } from "@/lib/dashboard-identity"
import { getRecoveryLocales } from "@/lib/org-identity"
import { getPlatformTranslator } from "@/lib/platform-translations"

export const getServerTranslator = cache(async () => {
  const session = await getSessionWithTokenAndExpiry()
  if (!session) return getPlatformTranslator(await getRecoveryLocales())
  const { locales } = await getDashboardIdentity(session.accessToken)
  return getPlatformTranslator(locales)
})
