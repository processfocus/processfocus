import { randomUUID } from "node:crypto"
import { Schema } from "effect"
import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { connection } from "next/server"
import {
  createDelegation,
  getDelegationIssuanceEligibility,
  updateDelegation,
} from "../actions"
import {
  ConsentError,
  type ConsentFailure,
  ConsentForm,
  ConsentHeading,
} from "./consent-form"
import { getSessionWithTokenAndExpiry } from "@/lib/auth/session"
import { withSessionRetry } from "@/lib/auth/with-session-retry"
import { getFrontendManifest } from "@/lib/frontend-manifest-store"
import {
  delegationIssuerRequest,
  isMcpClientId,
  readAuthorization,
} from "@/lib/mcp/oauth"
import { mcpOriginForHost } from "@/lib/mcp/origin"
import { getServerTranslator } from "@/lib/server-platform-translations"

export const instant = false

const signInMessage = "Sign in with your own account to connect this app."

async function Connect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value !== "string")
      return <ConsentError reason="invalid_request" />
    query.set(key, value)
  }
  await connection()
  const requestId = randomUUID()
  const requestHeaders = await headers()
  const reject = (reason: ConsentFailure) => {
    const userId = requestHeaders.get("x-mcp-consent-user-id")
    const clientId = query.get("client_id")
    console.warn(
      JSON.stringify({
        message: "MCP OAuth request rejected",
        reason,
        action: "mcpConsent",
        environment: process.env["PF_ENV"] ?? "local",
        organisation: getFrontendManifest().organisation.name,
        userId: userId ? decodeURIComponent(userId) : undefined,
        requestId,
        ...(isMcpClientId(clientId) ? { clientId } : {}),
      }),
    )
    return <ConsentError reason={reason} />
  }
  const origin = mcpOriginForHost(requestHeaders.get("host"))
  if (!origin) return reject("host_mismatch")
  const authorization = await readAuthorization(query, origin)
  if (authorization.kind === "error") return reject(authorization.reason)
  const { flow } = authorization
  const session = await getSessionWithTokenAndExpiry()
  if (!session) return reject("no_session")
  const ownerId = session.userId
  const deadline = Date.now() + 600_000
  const human =
    "email" in session && session.humanSession && !session.delegation
  const eligibility = human
    ? await getDelegationIssuanceEligibility()
    : {
        kind: "denied" as const,
        message: signInMessage,
      }
  async function confirm(data: FormData) {
    "use server"
    const current = await getSessionWithTokenAndExpiry()
    if (!current || current.userId !== ownerId || Date.now() >= deadline) {
      const t = await getServerTranslator()
      return {
        kind: "error" as const,
        blocked: true as const,
        message: t("Sign in and restart the app connection."),
      }
    }
    const callback = new URL(flow.redirect)
    if (flow.state !== null) callback.searchParams.set("state", flow.state)
    if (data.get("decision") === "deny") {
      callback.searchParams.set("error", "access_denied")
      redirect(callback.href)
    }
    if (!("email" in current) || !current.humanSession || current.delegation)
      return {
        kind: "error" as const,
        blocked: true as const,
        message: signInMessage,
      }
    const access = data.get("access")
    if (access !== "read" && !(access === "act" && flow.allowAct)) {
      const t = await getServerTranslator()
      return {
        kind: "error" as const,
        message: t("Choose a valid access level."),
      }
    }
    const result = await createDelegation(
      {
        requestId,
        name: data.get("name"),
        viewOnly: access === "read",
        lifetimeDays: 7,
      },
      ownerId,
    )
    if (result.kind !== "success") {
      return result.kind === "denied"
        ? {
            kind: "error" as const,
            message: result.message,
            blocked: true as const,
          }
        : result
    }
    try {
      const response = await delegationIssuerRequest("code", {
        secret: result.data.secret,
        client_id: flow.clientId,
        redirect_uri: flow.redirect,
        code_challenge: flow.challenge,
        resource: `${origin}/mcp`,
      })
      if (!response.ok) throw new Error("Unable to create authorization code")
      const { code } = Schema.decodeUnknownSync(
        Schema.Struct({ code: Schema.String }),
      )(await response.json())
      callback.searchParams.set("code", code)
    } catch {
      const { id, generationId, name } = result.data
      const revoked = await updateDelegation(
        { operation: "revoke", id, generationId, expectedName: name },
        ownerId,
      )
      const t = await getServerTranslator()
      return {
        kind: "error" as const,
        message:
          revoked.kind === "success"
            ? t("The connection failed. Restart the connection from your app.")
            : t(
                "The connection could not be confirmed. Check {{name}} in Act on behalf before trying again.",
                { name },
              ),
      }
    }
    redirect(callback.href)
  }
  return (
    <main className="mx-auto max-w-xl space-y-4 p-6">
      <ConsentHeading
        name={flow.name}
        email={"email" in session ? session.email : undefined}
        origin={origin}
      />
      <ConsentForm
        confirm={confirm}
        defaultName={flow.name}
        allowAct={flow.allowAct}
        initialMessage={
          eligibility.kind === "error" || eligibility.kind === "denied"
            ? eligibility.message
            : undefined
        }
        initialBlocked={
          eligibility.kind === "denied" ||
          (eligibility.kind === "error" && eligibility.blocked === true)
        }
        initialVerification={eligibility.kind === "verification_required"}
      />
    </main>
  )
}

export default withSessionRetry(Connect)
