import { connection } from "next/server"
import { type ComponentProps, Suspense } from "react"
import { requiresGoogleWorkspace } from "@pf/auth-session"
import { LoginForm } from "./login-form"
import { PlatformLocaleProvider } from "@/components/platform-locale-provider"
import { getLoginAuthProviders } from "@/lib/auth/providers"
import { isSecretLoginEnabled } from "@/lib/auth/secret-login-presentation"
import { getBrowserLocales } from "@/lib/browser-locales"
import { ensureCedarPolicies } from "@/lib/effect/services"
import { getPublicOrgIdentity } from "@/lib/org-identity"
import { getPlatformTranslator } from "@/lib/platform-translations"

export default async function LoginPage() {
  // Fail prerendering if either required GraphQL read exhausts its retry.
  // Auth provider discovery retains its existing fallback.
  const [, authProviders, orgIdentity] = await Promise.all([
    ensureCedarPolicies(),
    getLoginAuthProviders().catch(() => ({
      providers: [] as string[],
      passkeyOpenRegistration: false,
    })),
    getPublicOrgIdentity(),
  ])

  const locales = {
    browserLocales: await getBrowserLocales(),
    organisationLocale: orgIdentity?.locale,
  }
  const t = getPlatformTranslator(locales)
  const orgName = orgIdentity?.acronym ?? orgIdentity?.name
  const hasPasskey = authProviders.providers.includes("passkey")
  const oauthProviders = authProviders.providers.filter((p) => p !== "passkey")

  return (
    <PlatformLocaleProvider locales={locales}>
      <div className="flex min-h-screen items-center justify-center">
        <div className="w-full max-w-md space-y-8 px-4">
          <div className="text-center">
            <h1 className="text-3xl font-bold">{t("Sign In")}</h1>
            <p className="mt-2 text-gray-600">
              {orgName
                ? t("Sign in to access your {{orgName}} workspace", { orgName })
                : t("Sign in to access your workspace")}
            </p>
          </div>
          <Suspense fallback={null}>
            <AvailableLoginForm
              hasPasskey={hasPasskey}
              oauthProviders={oauthProviders}
              passkeyOpenRegistration={authProviders.passkeyOpenRegistration}
            />
          </Suspense>
        </div>
      </div>
    </PlatformLocaleProvider>
  )
}

async function AvailableLoginForm(props: ComponentProps<typeof LoginForm>) {
  await connection()
  if (requiresGoogleWorkspace())
    return (
      <LoginForm
        hasPasskey={false}
        oauthProviders={["google"]}
        passkeyOpenRegistration={false}
        secretLoginEnabled={false}
      />
    )
  const secretLoginEnabled = await isSecretLoginEnabled()
  return <LoginForm {...props} secretLoginEnabled={secretLoginEnabled} />
}
