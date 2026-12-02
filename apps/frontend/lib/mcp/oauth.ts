import "server-only"
import { Schema } from "effect"
import { unstable_rethrow } from "next/navigation"
import { subjects } from "@pf/auth-session"
import { getAuthClient } from "@/lib/auth/client"
import { getFrontendAuthClientConfig, getIssuerUrl } from "@/lib/auth/issuer"
import { acceptVerifiedSession } from "@/lib/auth/ssr-session"

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
}
const scopes = ["work:read", "work:act"]

export const resourceMetadata = (origin: string) =>
  Response.json(
    {
      resource: `${origin}/mcp`,
      authorization_servers: [getIssuerUrl()],
      scopes_supported: scopes,
      bearer_methods_supported: ["header"],
    },
    { headers },
  )

// Use the Dashboard's normal confidential OAuth client, never a storage credential.
export const delegationIssuerRequest = (path: string, body?: unknown) => {
  const { issuer, jwt } = getFrontendAuthClientConfig()
  return fetch(`${issuer}/oauth/delegation/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: "no-store",
    redirect: "error",
  })
}

const registered = Schema.Struct({
  client_name: Schema.String,
  redirect_uris: Schema.Array(Schema.String),
})

export const isMcpClientId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^mcp-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)

type AuthorizationParam =
  | "client_id"
  | "code_challenge"
  | "response_type"
  | "code_challenge_method"
  | "resource"
  | "state"
  | "scope"

type AuthorizationFailure =
  | `invalid_param:${AuthorizationParam}`
  | "client_unknown"
  | `client_lookup_${number | "unavailable"}`
  | "redirect_uri_unregistered"

type AuthorizationResult =
  | { kind: "error"; reason: AuthorizationFailure; message: string }
  | {
      kind: "success"
      flow: {
        clientId: string
        redirect: string
        challenge: string
        state: string | null
        name: string
        allowAct: boolean
      }
    }

const invalidParam = (name: AuthorizationParam): AuthorizationResult => ({
  kind: "error",
  reason: `invalid_param:${name}`,
  message: `This connection request is missing or has an invalid ${name}.`,
})

const clientUnknown: AuthorizationResult = {
  kind: "error",
  reason: "client_unknown",
  message:
    "This app's registration has expired or is unknown. Reconnect the app so it can register again.",
}

const lookupFailed = (status: number | "unavailable"): AuthorizationResult => ({
  kind: "error",
  reason: `client_lookup_${status}`,
  message:
    "The app registration could not be checked. Try again, or reconnect the app.",
})

export async function readAuthorization(
  query: URLSearchParams,
  origin: string,
): Promise<AuthorizationResult> {
  const clientId = query.get("client_id") ?? ""
  const redirect = query.get("redirect_uri") ?? ""
  const challenge = query.get("code_challenge") ?? ""
  const resource = query.get("resource")
  const state = query.get("state")
  const scope = query.get("scope")?.split(/\s+/).filter(Boolean)
  if (!isMcpClientId(clientId)) return invalidParam("client_id")
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge))
    return invalidParam("code_challenge")
  if (query.get("response_type") !== "code")
    return invalidParam("response_type")
  if (query.get("code_challenge_method") !== "S256")
    return invalidParam("code_challenge_method")
  if (resource !== null && resource !== `${origin}/mcp`)
    return invalidParam("resource")
  if (state !== null && state.length > 512) return invalidParam("state")
  if (scope?.some((value) => !scopes.includes(value)))
    return invalidParam("scope")

  let response: Response
  try {
    response = await delegationIssuerRequest(
      `client?client_id=${encodeURIComponent(clientId)}`,
    )
  } catch (error) {
    // Next may interrupt a render while entering request-time work.
    unstable_rethrow(error)
    return lookupFailed("unavailable")
  }
  if (response.status === 404) return clientUnknown
  if (!response.ok) return lookupFailed(response.status)

  try {
    const body = await response.text()
    const entry: unknown = body.trim() === "" ? null : JSON.parse(body)
    if (entry === null) return clientUnknown
    const client = Schema.decodeUnknownSync(registered)(entry)
    if (!redirect || !client.redirect_uris.includes(redirect))
      return {
        kind: "error",
        reason: "redirect_uri_unregistered",
        message:
          "This app's redirect address is not registered. Reconnect the app.",
      }
    return {
      kind: "success",
      flow: {
        clientId,
        redirect,
        challenge,
        state,
        name: client.client_name,
        allowAct: !scope?.length || scope.includes("work:act"),
      },
    }
  } catch (error) {
    unstable_rethrow(error)
    return lookupFailed(response.status)
  }
}

export type McpAccess = {
  readonly accessToken: string
  readonly generationId: string
  readonly canAct: boolean
}

export async function readMcpAccess(
  request: Request,
  origin: string,
): Promise<McpAccess | undefined> {
  const token = /^Bearer ([^ ]+)$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1]
  if (!token) return undefined
  const verified = await getAuthClient().verify(subjects, token, {
    audience: `${origin}/mcp`,
  })
  if (verified.err || !("delegation" in verified.subject.properties))
    return undefined
  const session = await acceptVerifiedSession(
    verified.subject.properties,
    token,
  )
  if (!session || !("email" in session) || !session.delegation) return undefined
  return {
    accessToken: token,
    generationId: session.delegation.generationId,
    canAct: !session.delegation.viewOnly,
  }
}

export const challenge = (origin: string) =>
  new Response(null, {
    status: 401,
    headers: {
      ...headers,
      "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    },
  })
