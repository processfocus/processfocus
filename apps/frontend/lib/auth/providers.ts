import { cacheTag } from "next/cache"
import { getIssuerUrl } from "@/lib/auth/client"
import { requestBackend } from "@/lib/backend-http"

const JWKS_PATH = "/.well-known/jwks.json"
const OAUTH_METADATA_PATH = "/.well-known/oauth-authorization-server"

interface OAuthMetadata {
  providers_supported?: string[]
  passkey_open_registration?: boolean
  verified_human_identity_supported?: boolean
  passkey_registration_supported?: boolean
}

export interface LoginAuthProviders {
  readonly providers: readonly string[]
  /**
   * When true, the login page may offer Passkey Open Registration.
   * When false, self-registration is hidden (invite-only).
   */
  readonly passkeyOpenRegistration: boolean
  readonly invitationMethods: {
    readonly sso: boolean
    readonly passkey: boolean
  }
}

/**
 * Fetch login-page auth metadata: provider list and Open Registration flag.
 *
 * Throws on error so transient failures are not baked into the cache.
 * Callers should catch and degrade gracefully.
 */
export async function getLoginAuthProviders(): Promise<LoginAuthProviders> {
  "use cache"
  cacheTag("login-page")

  const jwksUri = process.env["JWKS_URI"]
  const metadataBaseUrl = jwksUri?.endsWith(JWKS_PATH)
    ? jwksUri.slice(0, -JWKS_PATH.length)
    : getIssuerUrl()

  const response = await requestBackend(
    `${metadataBaseUrl}${OAUTH_METADATA_PATH}`,
  )

  if (!response.ok) {
    throw new Error(
      `[auth/providers] OAuth metadata fetch failed: ${response.status}`,
    )
  }

  const metadata: OAuthMetadata = await response.json()
  const providers = metadata.providers_supported ?? []
  return {
    providers,
    invitationMethods: {
      sso: metadata.verified_human_identity_supported === true,
      passkey: metadata.passkey_registration_supported === true,
    },
    passkeyOpenRegistration:
      providers.includes("passkey") &&
      metadata.passkey_open_registration === true,
  }
}
