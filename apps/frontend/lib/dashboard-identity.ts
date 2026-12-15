import "server-only"
import { cache } from "react"
import { getBrowserLocales } from "./browser-locales"
import { getCurrentProviderUser } from "./current-provider-user"
import { getOrgIdentity } from "./org-identity"

// Share the layout's reads with server-rendered Dashboard pages in this request.
export const getDashboardIdentity = cache(async (accessToken: string) => {
  const [orgIdentity, providerUser, browserLocales] = await Promise.all([
    getOrgIdentity(accessToken),
    getCurrentProviderUser(accessToken),
    getBrowserLocales(),
  ])
  return {
    orgIdentity,
    providerUser,
    locales: {
      browserLocales,
      readerLocale: providerUser?.locale,
      organisationLocale: orgIdentity?.locale,
    },
  }
})
