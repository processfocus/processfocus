import { Console, Data, Effect } from "effect"
import { issuePasskeyRecoveryLink } from "@pf/auth-api"
import { DATABASE_PATH_NOT_CONFIGURED, resolveDatabasePath } from "@pf/db-info"
import { readFrontendPort } from "@pf/frontend-endpoints/port-files"
import { SettingsQueries } from "@pf/graphql-db-operations"
import {
  ACTIVE_REGISTRATION_LINK_EXISTS_MESSAGE,
  ACTIVE_REGISTRATION_LINK_REQUIRES_ROTATE_MESSAGE,
  IMMUTABLE_INVITATION_MESSAGE,
  issueRegistrationLinkForEmail,
} from "@pf/identity-management"
import { graphqlRequestWithCredentials } from "../utils/graphql-client"
import {
  localRegistrationLinkInput,
  makeLocalRegistrationLinkLayer,
} from "../utils/local-registration-link"
import { validateUrlOption } from "../utils/operator-inputs"
import { ensureKnownEnvironmentName } from "../utils/remote-name-validation"

class InvitationRegistrationLinkDbPathError extends Data.TaggedError(
  "InvitationRegistrationLinkDbPathError",
)<{
  readonly message: string
}> {}

class InvitationRegistrationLinkDatabaseError extends Data.TaggedError(
  "InvitationRegistrationLinkDatabaseError",
)<{
  readonly message: string
  readonly cause: unknown
}> {
  constructor(cause: unknown) {
    const failureCategory =
      typeof cause === "object" &&
      cause !== null &&
      "_tag" in cause &&
      cause._tag === "SqlError"
        ? "SQL operation failed"
        : "database client initialization failed"

    super({
      message: `Could not access the local database. Check SQLITE_DATABASE_PATH or org-path and try again. Failure category: ${failureCategory}.`,
      cause,
    })
  }
}

class InvitationRegistrationLinkModeError extends Data.TaggedError(
  "InvitationRegistrationLinkModeError",
)<{
  readonly message: string
}> {}

const REMOTE_REGISTRATION_LINK_TIMEOUT_MS = 30_000

const GENERATE_PROJECT_REGISTRATION_LINK_MUTATION = `
  mutation GenerateProjectRegistrationLink($projectId: String!, $environmentId: String!, $email: String!, $rotate: Boolean) {
    generateProjectRegistrationLink(projectId: $projectId, environmentId: $environmentId, email: $email, rotate: $rotate) {
      __typename
      ... on ProjectRegistrationLinkSuccess {
        email
        registrationLinkUrl
        expiresAt
      }
      ... on ProjectRegistrationLinkFailure {
        error
      }
    }
  }
`

type ProjectRegistrationLinkGraphqlResult =
  | {
      readonly __typename: "ProjectRegistrationLinkSuccess"
      readonly email: string
      readonly registrationLinkUrl: string
      readonly expiresAt: string
    }
  | {
      readonly __typename: "ProjectRegistrationLinkFailure"
      readonly error: string
    }

interface GenerateProjectRegistrationLinkResponse {
  readonly generateProjectRegistrationLink: ProjectRegistrationLinkGraphqlResult
}

type RegistrationLinkOutcome =
  | {
      readonly ok: true
      readonly registrationLinkUrl: string
      readonly expiresAt: string
    }
  | {
      readonly ok: false
      readonly error: string
    }

const reportRegistrationLinkOutcome = (result: RegistrationLinkOutcome) =>
  Effect.gen(function* () {
    if (!result.ok) {
      yield* Console.error(`❌ ${result.error}`)
      yield* Effect.sync(() => {
        process.exitCode = 1
      })
      return
    }

    yield* Console.log(result.registrationLinkUrl)
    yield* Console.log(`expires at: ${result.expiresAt}`)
  })

const operatorRegistrationLinkError = (
  error: string,
  rotate: boolean,
): string =>
  !rotate && error === ACTIVE_REGISTRATION_LINK_EXISTS_MESSAGE
    ? ACTIVE_REGISTRATION_LINK_REQUIRES_ROTATE_MESSAGE
    : error

export const resolveLocalRegistrationLinkFrontendOrigin = (): string => {
  const configured =
    process.env["FRONTEND_BASE_URL"] ??
    process.env["BASE_URL"] ??
    process.env["NEXT_PUBLIC_FRONTEND_URL"]

  return (configured || `http://localhost:${readFrontendPort()}`).replace(
    /\/$/,
    "",
  )
}

const generateRegistrationLinkLocal = (options: {
  readonly orgPath?: string | undefined
  readonly databasePath?: string | undefined
  readonly frontendUrl?: string | undefined
  readonly email: string
  readonly rotate: boolean
}) =>
  Effect.gen(function* () {
    const frontendOrigin =
      options.frontendUrl === undefined
        ? resolveLocalRegistrationLinkFrontendOrigin()
        : yield* validateUrlOption(options.frontendUrl, "--frontend-url", true)
    const databasePath =
      options.databasePath ?? resolveDatabasePath(options.orgPath)
    if (!databasePath) {
      return yield* new InvitationRegistrationLinkDbPathError({
        message: DATABASE_PATH_NOT_CONFIGURED,
      })
    }

    const result = yield* Effect.flatMap(SettingsQueries, (queries) =>
      issueRegistrationLinkForEmail(queries, {
        email: options.email,
        ...localRegistrationLinkInput({ ...options, frontendOrigin }),
      }),
    ).pipe(
      Effect.flatMap((result) =>
        !result.ok &&
        options.rotate &&
        result.error === IMMUTABLE_INVITATION_MESSAGE
          ? issuePasskeyRecoveryLink({
              email: options.email,
              actor: "SYSTEM",
              frontendOrigin,
            })
          : Effect.succeed(result),
      ),
      Effect.provide(makeLocalRegistrationLinkLayer(databasePath)),
      Effect.mapError(
        (cause) => new InvitationRegistrationLinkDatabaseError(cause),
      ),
    )

    yield* reportRegistrationLinkOutcome(
      result.ok
        ? {
            ok: true,
            registrationLinkUrl: result.registrationLinkUrl,
            expiresAt: result.expiresAt.toISOString(),
          }
        : {
            ok: false,
            error: operatorRegistrationLinkError(result.error, options.rotate),
          },
    )
  })

const generateRegistrationLinkRemote = (options: {
  readonly projectId: string
  readonly environmentId: string
  readonly email: string
  readonly rotate: boolean
}) =>
  Effect.gen(function* () {
    const response =
      yield* graphqlRequestWithCredentials<GenerateProjectRegistrationLinkResponse>(
        GENERATE_PROJECT_REGISTRATION_LINK_MUTATION,
        {
          projectId: options.projectId,
          environmentId: options.environmentId,
          email: options.email,
          rotate: options.rotate,
        },
        { timeoutMs: REMOTE_REGISTRATION_LINK_TIMEOUT_MS },
      )

    const result = response.generateProjectRegistrationLink
    yield* reportRegistrationLinkOutcome(
      result.__typename === "ProjectRegistrationLinkSuccess"
        ? {
            ok: true,
            registrationLinkUrl: result.registrationLinkUrl,
            expiresAt: result.expiresAt,
          }
        : { ok: false, error: result.error },
    )
  })

type InvitationRegistrationLinkOptions = {
  readonly orgPath?: string | undefined
  readonly databasePath?: string | undefined
  readonly frontendUrl?: string | undefined
  readonly projectId?: string | undefined
  readonly environmentId?: string | undefined
  readonly email?: string | undefined
  readonly rotate: boolean
}

type InvitationRegistrationLinkMode =
  | {
      readonly kind: "local"
      readonly orgPath?: string | undefined
      readonly databasePath?: string | undefined
      readonly frontendUrl?: string | undefined
      readonly email: string
      readonly rotate: boolean
    }
  | {
      readonly kind: "remote"
      readonly projectId: string
      readonly environmentId: string
      readonly email: string
      readonly rotate: boolean
    }

const resolveRegistrationLinkMode = (
  options: InvitationRegistrationLinkOptions,
): Effect.Effect<
  InvitationRegistrationLinkMode,
  InvitationRegistrationLinkModeError
> =>
  Effect.gen(function* () {
    const { projectId, environmentId } = options
    if (Boolean(projectId) !== Boolean(environmentId)) {
      return yield* new InvitationRegistrationLinkModeError({
        message: "Remote mode requires both --project and --env together.",
      })
    }

    if (projectId && environmentId) {
      if (
        options.frontendUrl !== undefined ||
        options.databasePath !== undefined
      ) {
        return yield* new InvitationRegistrationLinkModeError({
          message:
            "--frontend-url and --database-path apply only to local mode. Remove them when using --project/--env.",
        })
      }
      if (options.orgPath) {
        return yield* new InvitationRegistrationLinkModeError({
          message:
            "Remote mode does not accept positional org-path. Remove org-path when using --project/--env.",
        })
      }
    }

    if (!options.email) {
      return yield* new InvitationRegistrationLinkModeError({
        message: `Missing required option: --email.
Local example: pfcli invitation registration-link [org-path] --email <invited-email>
Remote example: pfcli invitation registration-link --project <project-number> --env <environment-name> --email <invited-email>`,
      })
    }

    if (projectId && environmentId) {
      return {
        kind: "remote",
        projectId,
        environmentId,
        email: options.email,
        rotate: options.rotate,
      }
    }

    return {
      kind: "local",
      orgPath: options.orgPath,
      databasePath: options.databasePath,
      frontendUrl: options.frontendUrl,
      email: options.email,
      rotate: options.rotate,
    }
  })

const invitationRegistrationLink = (
  options: InvitationRegistrationLinkOptions,
) =>
  Effect.gen(function* () {
    const mode = yield* resolveRegistrationLinkMode(options)
    if (mode.kind === "local") {
      return yield* generateRegistrationLinkLocal(mode)
    }

    yield* ensureKnownEnvironmentName(mode.projectId, mode.environmentId)

    return yield* generateRegistrationLinkRemote({
      projectId: mode.projectId,
      environmentId: mode.environmentId,
      email: mode.email,
      rotate: mode.rotate,
    })
  })

const reportCommandError = (error: { readonly message: string }) =>
  Effect.gen(function* () {
    yield* Console.error(`\n❌ ${error.message}`)
    yield* Effect.sync(() => {
      process.exitCode = 1
    })
  })

export const runInvitationRegistrationLink = (
  options: InvitationRegistrationLinkOptions,
) =>
  invitationRegistrationLink(options).pipe(
    Effect.catchTags({
      InvitationRegistrationLinkModeError: reportCommandError,
      InvitationRegistrationLinkDbPathError: reportCommandError,
      InvitationRegistrationLinkDatabaseError: reportCommandError,
      CliError: reportCommandError,
    }),
    Effect.catch(() =>
      Effect.gen(function* () {
        yield* Console.error("\n❌ Registration link failed unexpectedly.")
        yield* Effect.sync(() => {
          process.exitCode = 1
        })
      }),
    ),
  )
