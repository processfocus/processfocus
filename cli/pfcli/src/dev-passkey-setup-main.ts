import { once } from "node:events"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { eq } from "drizzle-orm"
import { Console, Effect, Option, Schema } from "effect"
import open, { type App } from "open"
import { isLocalFilePath, resolveDatabasePath } from "@pf/db-info"
import { invitation as invitationTable } from "@pf/drizzle-sqlite"
import { SettingsQueries } from "@pf/graphql-db-operations"
import { issueRegistrationLink } from "@pf/identity-management"
import {
  InvitationLifecycleStatus,
  InvitationSource,
  RegistrationLinkStatus,
} from "@pf/identity-management/persistence"
import { TypedSqliteDrizzle } from "@pf/service-drizzle-sqlite"
import {
  localRegistrationLinkInput,
  makeLocalRegistrationLinkLayer,
} from "./utils/local-registration-link"
import { validateBrowserUrl } from "./utils/open-browser"

const ScaffoldMetadata = Schema.fromJsonString(
  Schema.Struct({
    processfocus: Schema.Struct({ scaffoldAdminInvitationId: Schema.String }),
  }),
)

const confirmPasskeySetup = async (email: string): Promise<boolean> => {
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  })
  try {
    process.stdout.write(`Set up a passkey for ${email} now? [Y/n] `)
    for await (const line of prompt) {
      return /^(?:y(?:es)?)?$/i.test(line.trim())
    }
    return false
  } finally {
    prompt.close()
  }
}

const manualSetup = (
  message: string,
  email: string,
  frontendOrigin: string,
  outstanding = false,
) =>
  Console.log(
    `${message} From your organisation directory, replace INVITED_EMAIL with ${email} and run:\n` +
      `  bun run pfcli invitation registration-link . --email INVITED_EMAIL --frontend-url ${frontendOrigin}` +
      (outstanding
        ? " --rotate\nUse --rotate only if you need to replace the outstanding link."
        : ""),
  )

const setup = (frontendOrigin: string, invitationId: string, app?: App) =>
  Effect.gen(function* () {
    const queries = yield* SettingsQueries
    if (!(yield* queries.isPasskeyProviderEnabled())) return

    const db = yield* TypedSqliteDrizzle
    const rows = yield* db
      .select({ id: invitationTable.id, deleted: invitationTable._deleted })
      .from(invitationTable)
      // Include deleted history so a re-import cannot enroll a manually
      // revoked invitation.
      .where(eq(invitationTable.invitationId, invitationId))
      .limit(2)
    const [row] = rows
    if (!row || row.deleted || rows.length !== 1) return

    const invitation = yield* queries.queryInvitationDetail(row.id)
    if (
      !invitation ||
      invitation.source !== InvitationSource.Model ||
      invitation.status !== InvitationLifecycleStatus.Pending ||
      !invitation.roles.some(({ path }) => path === "/Administrator") ||
      invitation.registrationLinkStatus === RegistrationLinkStatus.Revoked
    ) {
      return
    }

    const { email, registrationLinkStatus } = invitation
    const alreadyOutstanding = manualSetup(
      "A passkey registration link is already outstanding.",
      email,
      frontendOrigin,
      true,
    )
    if (registrationLinkStatus === RegistrationLinkStatus.Active) {
      return yield* alreadyOutstanding
    }
    if (registrationLinkStatus === RegistrationLinkStatus.Expired) {
      return yield* manualSetup(
        "The previous passkey registration link has expired.",
        email,
        frontendOrigin,
      )
    }

    const { totalCount } = yield* queries.queryAllOAuthProviders(1, 1)
    if (
      totalCount > 1 &&
      !(yield* Effect.promise(() => confirmPasskeySetup(email)))
    ) {
      return
    }

    const issued = yield* issueRegistrationLink(queries, {
      invitation,
      ...localRegistrationLinkInput({ frontendOrigin, rotate: false }),
    })
    if (!issued.ok) {
      // Another dev startup can win the existing issuance compare-and-set.
      const current = yield* queries.queryInvitationDetail(invitation.id)
      if (current?.status !== InvitationLifecycleStatus.Pending) return
      if (current.registrationLinkStatus === RegistrationLinkStatus.Active) {
        return yield* alreadyOutstanding
      }
      return yield* manualSetup(
        "Could not set up passkey registration automatically.",
        email,
        frontendOrigin,
      )
    }

    yield* Console.log(
      `Opening your browser to register a passkey for ${email}…`,
    )
    const opened = yield* Effect.tryPromise(async () => {
      const launcher = await open(
        validateBrowserUrl(issued.registrationLinkUrl).href,
        app === undefined ? undefined : { app },
      )
      // open can resolve when the launcher starts, before its exit status is
      // known. Keep the setup process alive to report a failed launch.
      if (launcher.exitCode === null && launcher.signalCode === null) {
        launcher.ref()
        await once(launcher, "close")
      }
      return launcher.exitCode === 0
    }).pipe(
      Effect.match({
        onSuccess: (success) => success,
        onFailure: () => false,
      }),
    )
    if (!opened) {
      yield* manualSetup(
        "Could not open your browser.",
        email,
        frontendOrigin,
        true,
      )
    }
  })

const frontendOrigin = process.env["FRONTEND_BASE_URL"]
const orgPath = process.env["PF_ORG"]
const databasePath = resolveDatabasePath(orgPath)
const [browser, ...fallbackBrowsers] = process.argv.slice(2)
const app =
  browser === undefined
    ? undefined
    : {
        name:
          fallbackBrowsers.length === 0
            ? browser
            : [browser, ...fallbackBrowsers],
      }
if (
  orgPath &&
  frontendOrigin &&
  databasePath &&
  isLocalFilePath(databasePath)
) {
  const metadata = Schema.decodeUnknownOption(ScaffoldMetadata)(
    await Bun.file(join(orgPath, "package.json"))
      .text()
      .catch(() => ""),
  )
  if (Option.isSome(metadata)) {
    await Effect.runPromise(
      setup(
        frontendOrigin,
        metadata.value.processfocus.scaffoldAdminInvitationId,
        app,
      ).pipe(
        Effect.provide(makeLocalRegistrationLinkLayer(databasePath)),
        // Keep failures nonfatal and never render a cause that could contain a URL.
        Effect.catchCause(() =>
          Console.error(
            "Could not set up passkey registration automatically. Use bun run pfcli invitation registration-link --help for manual setup.",
          ),
        ),
      ),
    )
  }
}
