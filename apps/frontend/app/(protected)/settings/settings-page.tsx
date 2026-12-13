import { Effect } from "effect"
import { redirect } from "next/navigation"
import type { ProviderUserSession } from "@pf/auth-session"
import { SettingsClient, type SettingsSection } from "./settings-client"
import { getSessionWithToken } from "@/lib/auth/session"
import { BasePageWithAuthorization } from "@/lib/effect/runtime"
import {
  checkFeaturePermissions,
  hasAnySettingsPermission,
} from "@/lib/effect/services"
import { getServerTranslator } from "@/lib/server-platform-translations"

const SettingsPageContent = Effect.fn("SettingsPage")(function* ({
  section,
}: {
  section?: SettingsSection
}) {
  const t = yield* Effect.promise(getServerTranslator)
  const sessionResult = yield* getSessionWithToken.pipe(
    Effect.catchTags({
      NoAccessTokenError: () => Effect.succeed(null),
      JWTVerificationError: () => Effect.succeed(null),
    }),
  )

  const denied = (
    <div className="flex-1 overflow-y-auto px-6 pt-6 pb-16 sm:px-8 lg:px-12">
      <div className="rounded-md border border-amber-200 bg-amber-50 p-6 text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
        <p className="font-medium">{t("No settings available")}</p>
        <p className="mt-1 text-sm">
          {t("You do not have permission to access any settings.")}
        </p>
      </div>
    </div>
  )

  if (!sessionResult || !("email" in sessionResult)) {
    return denied
  }

  const permissions = yield* checkFeaturePermissions(
    sessionResult as ProviderUserSession,
  )

  if (
    !hasAnySettingsPermission(permissions) ||
    (section &&
      !(section === "providers"
        ? permissions.administerOAuthProviders
        : permissions.administerUsers))
  ) {
    return denied
  }

  if (!section) {
    return yield* Effect.sync(() =>
      redirect(
        permissions.administerUsers ? "/settings/users" : "/settings/providers",
      ),
    )
  }

  return (
    <div className="flex-1 overflow-y-auto px-6 pt-6 pb-16 sm:px-8 lg:px-12">
      <div className="mb-8">
        <h2 className="text-2xl font-bold text-slate-900 dark:text-slate-50">
          {t("Users & Sign-in")}
        </h2>
        <p className="mt-2 text-slate-600 dark:text-slate-400">
          {t("Manage users, invitations, roles, and sign-in providers.")}
        </p>
      </div>

      <SettingsClient
        key={section}
        activeTab={section}
        canAdministerUsers={permissions.administerUsers}
        canAdministerOAuthProviders={permissions.administerOAuthProviders}
      />
    </div>
  )
})

export const SettingsPage = BasePageWithAuthorization.build(SettingsPageContent)
