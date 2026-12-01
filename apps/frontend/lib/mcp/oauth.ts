import "server-only"
import { Schema } from "effect"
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
export async function readAuthorization(
  query: URLSearchParams,
  origin: string,
) {
  const clientId = query.get("client_id") ?? ""
  const redirect = query.get("redirect_uri") ?? ""
  const challenge = query.get("code_challenge") ?? ""
  const resource = query.get("resource")
  const state = query.get("state")
  const scope = query.get("scope")?.split(/\s+/).filter(Boolean)
  if (
    !/^mcp-[a-f0-9-]{36}$/.test(clientId) ||
    !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
    query.get("response_type") !== "code" ||
    query.get("code_challenge_method") !== "S256" ||
    (resource !== null && resource !== `${origin}/mcp`) ||
    (state !== null && state.length > 512) ||
    scope?.some((value) => !scopes.includes(value))
  )
    return null
  const response = await delegationIssuerRequest(
    `client?client_id=${encodeURIComponent(clientId)}`,
  )
  if (!response.ok) return null
  const client = Schema.decodeUnknownSync(registered)(await response.json())
  if (!client.redirect_uris.includes(redirect)) return null
  return {
    clientId,
    redirect,
    challenge,
    state,
    name: client.client_name,
    allowAct: !scope?.length || scope.includes("work:act"),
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
