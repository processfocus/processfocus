import { Effect } from "effect"
import { redirect } from "next/navigation"
import { listDelegations } from "./actions"
import { DelegationsClient } from "./delegations-client"
import { accountMessage } from "@/lib/account-messages"
import { BasePage } from "@/lib/effect/runtime"
import { getServerTranslator } from "@/lib/server-platform-translations"

// The authenticated layout can omit this page while checking the session.
export const instant = false

const PersonalTokens = BasePage.build(() =>
  Effect.gen(function* () {
    const [t, result] = yield* Effect.promise(() =>
      Promise.all([getServerTranslator(), listDelegations()]),
    )
    return (
      <div className="mx-auto w-full max-w-3xl space-y-6 p-4 sm:p-6">
        <div>
          <h1 className="text-2xl font-semibold">
            {t("Act on behalf tokens")}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("Create and manage tokens for tools that act on your behalf.")}
          </p>
        </div>
        {result.kind !== "success" ? (
          <p role="alert">{accountMessage(t, result.message)}</p>
        ) : (
          <DelegationsClient
            key={result.owner.userId}
            owner={result.owner}
            initialCanIssue={result.canIssue}
            initialIssuanceDeadline={result.issuanceDeadline}
            initialNow={Date.now()}
            initialDelegations={result.delegations}
          />
        )}
      </div>
    )
  }),
)

export default async function MyTokensPage({
  searchParams,
}: {
  searchParams: Promise<{ ownerUserId?: string | string[] }>
}) {
  const query = await searchParams
  const ownerUserId =
    typeof query.ownerUserId === "string" ? query.ownerUserId.trim() : ""
  if (ownerUserId)
    redirect(`/settings/users/${encodeURIComponent(ownerUserId)}/tokens`)
  return <PersonalTokens />
}
