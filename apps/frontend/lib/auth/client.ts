import { type Client, createClient } from "@pf/openauth/client"
import {
  getFrontendAuthClientConfig,
  getIssuerUrl,
  validateFrontendJwtIssuer,
} from "./issuer"

export { getIssuerUrl, validateFrontendJwtIssuer }

const VERIFICATION_CACHE_MAX_AGE_MS = 60 * 10 * 1000

interface CachedAuthClient
  extends ReturnType<typeof getFrontendAuthClientConfig> {
  client: Client
}

declare global {
  var pfDashboardAuthClient: CachedAuthClient | undefined
}

export const getAuthClient = (): Client => {
  const config = getFrontendAuthClientConfig()
  const cachedAuthClient = globalThis.pfDashboardAuthClient

  if (
    cachedAuthClient &&
    cachedAuthClient.jwt === config.jwt &&
    cachedAuthClient.issuer === config.issuer &&
    cachedAuthClient.jwksUri === config.jwksUri
  ) {
    return cachedAuthClient.client
  }

  const client = createClient({
    ...config,
    fetch: async (url, init) => {
      if (url !== config.jwksUri) return fetch(url, init)
      const { requestBackend } = await import("@/lib/backend-http")
      return requestBackend(url, init)
    },
    verificationCacheMaxAgeMs: VERIFICATION_CACHE_MAX_AGE_MS,
  })

  // OpenNext loads separate proxy/render bundles in the same Node process.
  // Share the client and its keys, never a verification or authority result.
  globalThis.pfDashboardAuthClient = {
    ...config,
    client,
  }
  return client
}
