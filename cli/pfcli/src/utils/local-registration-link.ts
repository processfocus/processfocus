import { Layer } from "effect"
import { makeDatabaseConfigLayer } from "@pf/db-info"
import { DEVELOPMENT_INVITATION_REGISTRATION_SECRET } from "@pf/identity-management/credentials"
import { TypedSqliteDrizzleLayer } from "@pf/service-drizzle-sqlite"
import {
  SqliteAuthenticationDatabaseLive,
  SqliteOpenAuthStorageServiceLive,
  SqliteSettingsQueriesLive,
} from "@pf/sqlite-operations"
import { makePfcliSqlClientLayer } from "./local-database-layer"

export const resolveLocalRegistrationLinkOrganisationScope = (
  orgPath?: string,
): string =>
  process.env["PF_SCOPE"] ?? process.env["PF_ORG"] ?? orgPath ?? "local"

const resolveEncryptionSecret = (): string | undefined => {
  const configured = process.env["INVITATION_REGISTRATION_ENCRYPTION_KEY"]
  if (configured) return configured

  const nodeEnv = process.env["NODE_ENV"]
  return nodeEnv === undefined ||
    nodeEnv === "development" ||
    nodeEnv === "test"
    ? DEVELOPMENT_INVITATION_REGISTRATION_SECRET
    : undefined
}

export const localRegistrationLinkInput = (options: {
  readonly orgPath?: string | undefined
  readonly frontendOrigin: string
  readonly rotate: boolean
}): {
  readonly actor: string
  readonly organisationScope: string
  readonly frontendOrigin: string
  readonly rotate: boolean
  readonly secret?: string
} => {
  const secret = resolveEncryptionSecret()
  return {
    actor: "SYSTEM",
    organisationScope: resolveLocalRegistrationLinkOrganisationScope(
      options.orgPath,
    ),
    frontendOrigin: options.frontendOrigin,
    rotate: options.rotate,
    ...(secret === undefined ? {} : { secret }),
  }
}

export const makeLocalRegistrationLinkLayer = (
  databasePath: string,
): Layer.Layer<
  Layer.Success<
    | typeof SqliteSettingsQueriesLive
    | typeof SqliteAuthenticationDatabaseLive
    | typeof SqliteOpenAuthStorageServiceLive
    | typeof TypedSqliteDrizzleLayer
    | ReturnType<typeof makePfcliSqlClientLayer>
  >,
  Layer.Error<ReturnType<typeof makePfcliSqlClientLayer>>
> =>
  Layer.mergeAll(
    SqliteSettingsQueriesLive,
    SqliteAuthenticationDatabaseLive,
    SqliteOpenAuthStorageServiceLive,
  ).pipe(
    Layer.provideMerge(TypedSqliteDrizzleLayer),
    Layer.provideMerge(makePfcliSqlClientLayer(databasePath)),
    Layer.provide(makeDatabaseConfigLayer(databasePath)),
  )
