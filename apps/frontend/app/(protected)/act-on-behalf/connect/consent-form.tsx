"use client"

import { unstable_rethrow } from "next/navigation"
import { useRef, useState } from "react"
import { useFormStatus } from "react-dom"
import { Button } from "@pf/shadcn-components"
import { authenticateWithPasskey } from "@/lib/auth/verify-passkey"

const consentButtonFocus =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid focus-visible:ring-0"

type ConsentResult =
  | { kind: "verification_required" }
  | { kind: "error"; message: string; blocked?: true }

function ConsentButtons({ blocked }: { blocked: boolean }) {
  const { pending } = useFormStatus()
  return (
    <div className="flex flex-wrap gap-3">
      <Button
        disabled={pending || blocked}
        className={`${consentButtonFocus} hover:bg-primary/95`}
        type="submit"
      >
        Allow access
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
        Deny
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
          setMessage("Verification did not complete. Try again or deny access.")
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
        setMessage("Fresh verification is required. Please try again.")
      }
    } catch (error) {
      unstable_rethrow(error)
      setMessage(
        "The app connection could not be confirmed. Check Act on behalf before trying again.",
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
            {message}
          </p>
        )}
      </div>
      <div role="status">
        {verification && "Verify with your passkey to connect this app."}
      </div>
      <label className="block" htmlFor="delegation-name">
        Delegation name (required)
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
        <legend>Choose access</legend>
        <label className="block">
          <input type="radio" name="access" value="read" defaultChecked /> View
          work
        </label>
        {allowAct && (
          <label className="block">
            <input type="radio" name="access" value="act" /> View and act
          </label>
        )}
      </fieldset>
      <ConsentButtons blocked={blocked} />
    </form>
  )
}
