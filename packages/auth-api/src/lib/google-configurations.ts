import { Effect, Option, Result, Schema } from "effect"
import {
  type GoogleOAuthConfigurations,
  GoogleOAuthConfigurationsSchema,
  GoogleOAuthProviderConfigSchema,
} from "@pf/auth-config/runtime"
import {
  type AllowCallbackInput,
  defaultGoogleConfiguration,
} from "@pf/openauth"
import {
  isValidRedirectUri,
  tryNormalizeRedirectUri,
} from "@pf/openauth/redirect-uri"
import {
  AuthenticationDatabase,
  type DatabaseQueryError,
} from "./authentication-database.js"

type GoogleConfiguration =
  | typeof GoogleOAuthProviderConfigSchema.Type
  | GoogleOAuthConfigurations["configurations"][string]

export const loadGoogleConfigurations: Effect.Effect<
  ReadonlyMap<string, GoogleConfiguration>,
  DatabaseQueryError,
  AuthenticationDatabase
> = Effect.gen(function* () {
  const db = yield* AuthenticationDatabase
  const record = yield* db.findOAuthProviderByName("google")
  if (Option.isNone(record)) return new Map()

  const config = record.value.config
  if (
    typeof config === "object" &&
    config !== null &&
    "configurations" in config
  ) {
    const named = Schema.decodeUnknownResult(GoogleOAuthConfigurationsSchema)(
      config,
    )
    if (Result.isSuccess(named)) {
      return new Map(Object.entries(named.success.configurations))
    }
  } else {
    const legacy = Schema.decodeUnknownResult(GoogleOAuthProviderConfigSchema)(
      config,
    )
    if (Result.isSuccess(legacy)) {
      return new Map([[defaultGoogleConfiguration, legacy.success]])
    }
  }

  // Schema failures can contain the stored provider credentials.
  yield* Effect.logWarning("Invalid stored Google OAuth configuration")
  return new Map()
})

export const selectGoogleConfiguration = (
  input: AllowCallbackInput,
): Effect.Effect<string | undefined, never, AuthenticationDatabase> =>
  Effect.gen(function* () {
    const configurations = yield* loadGoogleConfigurations
    const matches = [...configurations].filter(
      ([, config]) =>
        !("clients" in config) ||
        config.clients.some(({ clientId, redirectUri }) => {
          const registered = tryNormalizeRedirectUri(redirectUri)
          return (
            clientId === input.clientID &&
            registered.ok &&
            isValidRedirectUri(input.redirectURI, [registered.value])
          )
        }),
    )
    // A named configuration needs an unambiguous client and callback binding.
    return matches.length === 1 ? matches[0]?.[0] : undefined
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning("Failed to read Google OAuth configuration").pipe(
        Effect.as(undefined),
      ),
    ),
  )
