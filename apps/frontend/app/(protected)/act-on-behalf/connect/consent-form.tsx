"use client"
import { unstable_rethrow } from "next/navigation"
import { useRef, useState } from "react"
import { useFormStatus } from "react-dom"
import { Button } from "@pf/shadcn-components"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { accountMessage } from "@/lib/account-messages"
import { authenticateWithPasskey } from "@/lib/auth/verify-passkey"
import type { readAuthorization } from "@/lib/mcp/oauth"

export type ConsentFailure =
  | Extract<
      Awaited<ReturnType<typeof readAuthorization>>,
      { kind: "error" }
    >["reason"]
  | "host_mismatch"
  | "no_session"

export function ConsentError({
  reason,
}: {
  reason: ConsentFailure | "invalid_request"
}) {
  const t = usePlatformTranslator()
  switch (reason) {
    case "invalid_request":
      return <p>{t("Invalid connection request.")}</p>
    case "host_mismatch":
      return (
        <p>
          {t(
            "This connection must be opened on the organisation's Backend address.",
          )}
        </p>
      )
    case "no_session":
      return <p>{t("Sign in with your own account to connect this app.")}</p>
    case "client_unknown":
      return (
        <p>
          {t(
            "This app's registration has expired or is unknown. Reconnect the app so it can register again.",
          )}
        </p>
      )
    case "redirect_uri_unregistered":
      return (
        <p>
          {t(
            "This app's redirect address is not registered. Reconnect the app.",
          )}
        </p>
      )
    default:
      return (
        <p>
          {reason.startsWith("invalid_param:")
            ? t(
                "This connection request is missing or has an invalid {{name}}.",
                { name: reason.slice("invalid_param:".length) },
              )
            : t(
                "The app registration could not be checked. Try again, or reconnect the app.",
              )}
        </p>
      )
  }
}

export function ConsentHeading({
  name,
  email,
  origin,
}: {
  name: string
  email: string | undefined
  origin: string
}) {
  const t = usePlatformTranslator()
  return (
    <>
      <h1 className="text-2xl font-semibold">
        {t("Connect {{name}}?", { name })}
      </h1>
      {email && (
        <p>
          {t(
            "Signed in as {{email}} on {{origin}}. This app will act as a Delegation for seven days. You can revoke it in Act on behalf.",
            { email, origin },
          )}
        </p>
      )}
    </>
  )
}

const consentButtonFocus =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid focus-visible:ring-0"

type ConsentResult =
  | { kind: "verification_required" }
  | { kind: "error"; message: string; blocked?: true }

function ConsentButtons({ blocked }: { blocked: boolean }) {
  const t = usePlatformTranslator()
  const { pending } = useFormStatus()
  return (
    <div className="flex flex-wrap gap-3">
      <Button
        disabled={pending || blocked}
        className={`${consentButtonFocus} hover:bg-primary/95`}
        type="submit"
      >
        {t("Allow access")}
      </Button>
      <Button
        disabled={pending}
        variant="secondary"
        className={`${consentButtonFocus} border border-muted-foreground`}
        type="submit"
        name="decision"
        value="deny"
        formNoValidate
      >
        {t("Deny")}
      </Button>
    </div>
  )
}

export function ConsentForm({
  confirm,
  defaultName,
  allowAct,
  initialMessage,
  initialBlocked,
  initialVerification = false,
}: {
  confirm: (data: FormData) => Promise<ConsentResult>
  defaultName: string
  allowAct: boolean
  initialMessage: string | undefined
  initialBlocked: boolean
  initialVerification?: boolean
}) {
  const t = usePlatformTranslator()
  const [message, setMessage] = useState(initialMessage ?? "")
  const [blocked, setBlocked] = useState(initialBlocked)
  const [verification, setVerification] = useState(initialVerification)
  const submitting = useRef(false)
  async function submit(data: FormData) {
    if (submitting.current || (blocked && data.get("decision") !== "deny"))
      return
    submitting.current = true
    setMessage("")
    setVerification(false)
    try {
      let result = await confirm(data)
      if (result.kind === "verification_required") {
        setVerification(true)
        try {
          await authenticateWithPasskey({
            redirect: "/act-on-behalf",
            purpose: "reauthenticate",
            inPlace: true,
          })
        } catch {
          setMessage(
            t("Verification did not complete. Try again or deny access."),
          )
          return
        } finally {
          setVerification(false)
        }
        result = await confirm(data)
      }
      if (result.kind === "error") {
        setMessage(result.message)
        setBlocked(result.blocked === true)
      } else {
        setMessage(t("Fresh verification is required. Please try again."))
      }
    } catch (error) {
      unstable_rethrow(error)
      setMessage(
        t(
          "The app connection could not be confirmed. Check Act on behalf before trying again.",
        ),
      )
    } finally {
      submitting.current = false
    }
  }
  return (
    <form
      action={submit}
      // React resets the form whenever the action resolves, including on denial.
      onReset={(event) => event.preventDefault()}
      className="space-y-4"
    >
      <div role="alert" aria-atomic="true">
        {message && (
          <p className="rounded-md border border-destructive p-3 text-sm">
            {accountMessage(t, message)}
          </p>
        )}
      </div>
      <div role="status">
        {verification && t("Verify with your passkey to connect this app.")}
      </div>
      <label className="block" htmlFor="delegation-name">
        {t("Delegation name (required)")}
      </label>
      <input
        className="rounded border px-2 py-1"
        id="delegation-name"
        name="name"
        defaultValue={defaultName}
        maxLength={128}
        required
      />
      <fieldset>
        <legend>{t("Choose access")}</legend>
        <label className="block">
          <input type="radio" name="access" value="read" defaultChecked />{" "}
          {t("View work")}
        </label>
        {allowAct && (
          <label className="block">
            <input type="radio" name="access" value="act" /> {t("View and act")}
          </label>
        )}
      </fieldset>
      <ConsentButtons blocked={blocked} />
    </form>
  )
}
