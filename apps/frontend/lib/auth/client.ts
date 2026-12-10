import { type Client, createClient } from "@pf/openauth/client"
import {
  getFrontendAuthClientConfig,
  getIssuerUrl,
  validateFrontendJwtIssuer,
} from "./issuer"

export { getIssuerUrl, validateFrontendJwtIssuer }

const VERIFICATION_CACHE_MAX_AGE_MS = 60 * 10 * 1000

interface CachedAuthClient {
  client: Client
  jwt: string
  issuer: string
}

let cachedAuthClient: CachedAuthClient | undefined

export const getAuthClient = (): Client => {
  const { jwt, issuer } = getFrontendAuthClientConfig()

  if (
    cachedAuthClient &&
    cachedAuthClient.jwt === jwt &&
    cachedAuthClient.issuer === issuer
  ) {
    return cachedAuthClient.client
  }

  const client = createClient({
    jwt,
    issuer,
    verificationCacheMaxAgeMs: VERIFICATION_CACHE_MAX_AGE_MS,
  })

  cachedAuthClient = {
    client,
    jwt,
    issuer,
  }
  return client
}
