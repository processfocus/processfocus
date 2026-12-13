import type { Metadata } from "next"
import Link from "next/link"
import { PlatformLocaleProvider } from "@/components/platform-locale-provider"
import { getRecoveryLocales } from "@/lib/org-identity"
import { getPlatformTranslator } from "@/lib/platform-translations"

export async function generateMetadata(): Promise<Metadata> {
  const t = getPlatformTranslator(await getRecoveryLocales())
  return {
    title: t("Signing in with passkeys"),
  }
}

export default async function PasskeyHelpPage() {
  const locales = await getRecoveryLocales()
  const t = getPlatformTranslator(locales)
  return (
    <PlatformLocaleProvider locales={locales}>
      <main className="mx-auto w-full max-w-2xl space-y-8 px-4 py-10 sm:py-16">
        <h1 className="text-3xl font-bold">{t("Signing in with passkeys")}</h1>
        <p className="text-muted-foreground">
          {t(
            "A passkey saved on your phone may also be available on your computer through your password manager. Use the browser that can access it, then choose Sign in with Passkey on the login page.",
          )}
        </p>

        <section className="space-y-2">
          <h2 className="text-xl font-semibold">
            {t("Google Password Manager")}
          </h2>
          <p>
            {t(
              "Use Chrome signed into the same Google account, with access to your synced passkey. Follow the browser’s prompts; you may be asked for your Google Password Manager PIN or your device’s screen lock.",
            )}
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-xl font-semibold">
            {t("Apple Passwords / iCloud Keychain")}
          </h2>
          <p>
            {t(
              "Use Safari on your Mac, iPhone or iPad with the same Apple Account and password syncing enabled in iCloud Passwords & Keychain. Follow the browser’s prompts to use your saved passkey.",
            )}
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-xl font-semibold">
            {t("Passkey missing in Firefox?")}
          </h2>
          <p>
            {t(
              "Try the browser associated with your password manager. Hardware security keys such as YubiKeys can still work in Firefox.",
            )}
          </p>
        </section>

        <p className="text-sm text-muted-foreground">
          {t(
            "Availability varies with your operating system, browser version and password-manager settings. A synced passkey can work directly on your computer; a QR code or nearby phone is not always needed.",
          )}
        </p>

        <section className="space-y-2">
          <h2 className="text-xl font-semibold">
            {t("Register once, then sign in")}
          </h2>
          <p>
            {t(
              "If you were invited, use your Registration Link to set up your account and first passkey. After that, use the normal login page. Creating your passkey on a phone does not mean you need to register your account again on desktop.",
            )}
          </p>
        </section>

        <Link
          href="/login"
          className="inline-block underline underline-offset-4"
        >
          {t("Back to login")}
        </Link>
      </main>
    </PlatformLocaleProvider>
  )
}
