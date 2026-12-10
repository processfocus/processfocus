/**
 * Use this provider to authenticate with Google. Supports both OAuth2 and OIDC.
 *
 * #### Using OAuth
 *
 * ```ts {5-8}
 * import { GoogleProvider } from "@openauthjs/openauth/provider/google"
 *
 * export default issuer({
 *   providers: {
 *     google: GoogleProvider({
 *       clientID: "1234567890",
 *       clientSecret: "0987654321"
 *     })
 *   }
 * })
 * ```
 *
 * #### Using OIDC
 *
 * ```ts {5-7}
 * import { GoogleOidcProvider } from "@openauthjs/openauth/provider/google"
 *
 * export default issuer({
 *   providers: {
 *     google: GoogleOidcProvider({
 *       clientID: "1234567890"
 *     })
 *   }
 * })
 * ```
 *
 * @packageDocumentation
 */

import type { Oauth2WrappedConfig } from "./oauth2"
import { Oauth2Provider } from "./oauth2"
import type { OidcWrappedConfig } from "./oidc"
import { OidcProvider } from "./oidc"
import { verifiedOidcIdentity } from "./provider"

export const defaultGoogleConfiguration = "external"

export const googleConfigurationRoute = (configuration: string): string =>
  configuration === defaultGoogleConfiguration ? "google" : `google-${configuration}`

export const googleConfigurationFromRoute = (route: string): string | undefined =>
  route === "google"
    ? defaultGoogleConfiguration
    : /^google-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(route)
      ? route.slice("google-".length)
      : undefined

export interface GoogleConfig extends Oauth2WrappedConfig {
  /** Require a signed hd claim from one of these Google Workspace domains. */
  allowedWorkspaceDomains?: readonly string[]
  /** Attest membership for matching accounts without restricting sign-in. */
  workspaceMembershipDomains?: readonly string[]
}
export interface GoogleOidcConfig extends OidcWrappedConfig {}

/**
 * Create a Google OAuth2 provider.
 *
 * @param config - The config for the provider.
 * @example
 * ```ts
 * GoogleProvider({
 *   clientID: "1234567890",
 *   clientSecret: "0987654321"
 **   scopes: ["user:email"],
 * })
 * ```
 */
export function GoogleProvider(config: GoogleConfig, configurationId?: string) {
  // Existing single-domain hd configuration is enforced, not merely hinted.
  const domains = config.allowedWorkspaceDomains ??
    (config.query?.["hd"] && config.query["hd"] !== "*" ? [config.query["hd"]] : undefined)
  const matchesDomain = (hd: unknown, allowed: readonly string[]): boolean =>
    typeof hd === "string" &&
    allowed.some((domain) => domain.toLowerCase() === hd.toLowerCase())
  return Oauth2Provider({
    ...config,
    type: "google",
    googleConfiguration: configurationId,
    endpoint: {
      authorization: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      jwks: "https://www.googleapis.com/oauth2/v3/certs",
    },
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    configureRevalidation: (url, subject) => {
      url.searchParams.set("prompt", "none")
      url.searchParams.set("login_hint", subject)
      url.searchParams.delete("access_type")
    },
    validateIdTokenClaims: (payload) => domains === undefined ||
      matchesDomain(payload["hd"], domains),
    mapVerifiedHumanIdentity: (payload) => {
      const identity = verifiedOidcIdentity("google", payload)
      return identity && config.workspaceMembershipDomains &&
        matchesDomain(payload["hd"], config.workspaceMembershipDomains)
        ? { ...identity, googleWorkspaceMember: true }
        : identity
    },
  })
}

/**
 * Create a Google OIDC provider.
 *
 * This is useful if you just want to verify the user's email address.
 *
 * @param config - The config for the provider.
 * @example
 * ```ts
 * GoogleOidcProvider({
 *   clientID: "1234567890"
 * })
 * ```
 */
export function GoogleOidcProvider(config: GoogleOidcConfig) {
  return OidcProvider({
    ...config,
    type: "google",
    issuer: "https://accounts.google.com",
  })
}
