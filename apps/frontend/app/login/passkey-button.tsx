"use client"

import { startRegistration } from "@simplewebauthn/browser"
import type { TFunction } from "i18next"
import Link from "next/link"
import { useState } from "react"
import { Button } from "@pf/shadcn-components"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { authenticateWithPasskey } from "@/lib/auth/verify-passkey"

type PasskeyMode = "idle" | "register"

interface PasskeyButtonProps {
  redirect?: string | undefined
  /**
   * When false (invite-only), hide self-registration and explain that
   * first-time users must use their Registration Link.
   */
  openRegistration?: boolean
  purpose?: "signin" | "reauthenticate"
}

function passkeyErrorMessage(message: string, t: TFunction) {
  switch (message) {
    case "Unable to start passkey verification. Please try again.":
      return t("Unable to start passkey verification. Please try again.")
    case "We couldn’t verify this passkey. It may not be registered for this site. Try another passkey or sign-in method.":
      return t(
        "We couldn’t verify this passkey. It may not be registered for this site. Try another passkey or sign-in method.",
      )
    case "Unable to verify your passkey right now. Please try again.":
      return t("Unable to verify your passkey right now. Please try again.")
    case "Unable to complete passkey verification. Please try again.":
      return t("Unable to complete passkey verification. Please try again.")
    case "Failed to start passkey flow. Please try again.":
      return t("Failed to start passkey flow. Please try again.")
    case "Sign out before using a Registration Link to create a passkey.":
      return t("Sign out before using a Registration Link to create a passkey.")
    case "Failed to generate registration options. Please try again.":
      return t("Failed to generate registration options. Please try again.")
    case "Failed to verify registration. Please try again.":
      return t("Failed to verify registration. Please try again.")
    case "Unknown error from auth server":
      return t("Unknown error from auth server")
    default:
      return message
  }
}

const throwPasskeyResponseError = (
  data: { error?: string },
  fallback: string,
): never => {
  throw new Error(data.error || fallback)
}

export function PasskeyButton({
  redirect,
  openRegistration = false,
  purpose = "signin",
}: PasskeyButtonProps) {
  const t = usePlatformTranslator()
  const [mode, setMode] = useState<PasskeyMode>("idle")
  const [email, setEmail] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)

  const handleRegister = async () => {
    if (!email.trim()) {
      setError(t("Please enter your email"))
      return
    }

    setError(null)
    setIsLoading(true)

    try {
      // Step 1: Start the OAuth flow to set up authorization state
      // This calls the auth server server-side and forwards the cookies
      const startResponse = await fetch("/api/auth/passkey/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redirect }),
        credentials: "include",
      })

      if (!startResponse.ok) {
        const data = await startResponse.json()
        throwPasskeyResponseError(data, t("Failed to start passkey flow"))
      }

      const optionsResponse = await fetch("/api/auth/passkey/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
        credentials: "include",
      })

      if (!optionsResponse.ok) {
        const data = await optionsResponse.json()
        throwPasskeyResponseError(data, t("Failed to get registration options"))
      }

      const { challengeId, options } = await optionsResponse.json()

      const attestation = await startRegistration({ optionsJSON: options })

      const verifyResponse = await fetch("/api/auth/passkey/register-verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeId, response: attestation }),
        credentials: "include",
      })

      const verifyData = await verifyResponse.json()

      if (!verifyResponse.ok) {
        throwPasskeyResponseError(
          verifyData,
          t("Registration verification failed"),
        )
      }

      if (verifyData.redirectUrl) {
        window.location.href = verifyData.redirectUrl
      } else if (verifyData.success) {
        window.location.href = "/"
      }
    } catch (err) {
      console.error("Passkey registration error:", err)
      if (err instanceof Error) {
        if (err.name === "NotAllowedError") {
          setError(t("Registration was cancelled"))
        } else {
          setError(passkeyErrorMessage(err.message, t))
        }
      } else {
        setError(t("Registration failed"))
      }
    }
    setIsLoading(false)
  }

  const handleAuthenticate = async () => {
    setError(null)
    setIsLoading(true)

    try {
      await authenticateWithPasskey({ redirect, purpose })
    } catch (err) {
      console.error("Passkey authentication error:", err)
      if (err instanceof Error) {
        // Browsers do not distinguish missing credentials, cancellation, and timeout.
        if (err.name === "NotAllowedError") {
          setError(
            t(
              "Couldn’t sign in with a passkey. Your device or security key may not have a passkey for this site, or the request was cancelled or timed out. Try the device or security key you used when setting up your passkey, or use another sign-in method.",
            ),
          )
        } else {
          setError(passkeyErrorMessage(err.message, t))
        }
      } else {
        setError(t("Authentication failed"))
      }
    }
    setIsLoading(false)
  }

  if (mode === "idle") {
    return (
      <div className="space-y-3">
        <Button
          type="button"
          onClick={handleAuthenticate}
          variant="outline"
          className="w-full"
          disabled={isLoading}
        >
          {isLoading
            ? t("Please wait...")
            : purpose === "reauthenticate"
              ? t("Authenticate again with Passkey")
              : t("Sign in with Passkey")}
        </Button>
        {purpose === "signin" ? (
          <p className="text-center text-sm">
            <Link
              href="/login/passkey-help"
              className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              {t("Need help with passkeys?")}
            </Link>
          </p>
        ) : null}
        {openRegistration ? (
          <Button
            onClick={() => setMode("register")}
            variant="ghost"
            className="w-full text-sm"
            disabled={isLoading}
          >
            {t("Register a new Passkey")}
          </Button>
        ) : purpose === "signin" ? (
          <p className="text-center text-sm text-gray-600">
            {t("First-time users must use their Registration Link.")}
          </p>
        ) : null}
        {error && (
          <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">
            {error}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <label htmlFor="passkey-email" className="text-sm font-medium">
          {t("Email for new passkey")}
        </label>
        <input
          id="passkey-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t("your@email.com")}
          className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 focus:outline-none"
          disabled={isLoading}
        />
      </div>

      {error && (
        <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="flex gap-2">
        <Button
          onClick={() => {
            setMode("idle")
            setError(null)
          }}
          variant="ghost"
          disabled={isLoading}
        >
          {t("Back")}
        </Button>
        <Button
          onClick={handleRegister}
          className="flex-1"
          disabled={isLoading || !email.trim()}
        >
          {isLoading ? t("Please wait...") : t("Register Passkey")}
        </Button>
      </div>
    </div>
  )
}
