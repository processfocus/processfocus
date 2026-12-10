import type { NextRequest } from "next/server"
import { SessionAuthorityThrottled } from "@/lib/auth/session-authority-throttled"
import { challenge, readMcpAccess, resourceMetadata } from "@/lib/mcp/oauth"
import { mcpOrigin } from "@/lib/mcp/origin"
import { handleMcp } from "@/lib/mcp/server"

type Context = { params: Promise<{ endpoint?: string[] }> }

async function handle(
  request: NextRequest,
  context: Context,
): Promise<Response> {
  const origin = mcpOrigin(request)
  if (!origin) return new Response(null, { status: 404 })
  const path = (await context.params).endpoint?.join("/") ?? ""
  if (request.method === "GET") {
    if (path === "resource") return resourceMetadata(origin)
  }
  if (path !== "") return new Response(null, { status: 404 })
  const access = await readMcpAccess(request, origin).catch((error) => {
    if (error instanceof SessionAuthorityThrottled) return error
    throw error
  })
  if (access instanceof SessionAuthorityThrottled)
    return new Response(access.message, access.responseInit)
  if (!access) return challenge(origin)
  if (request.method !== "POST")
    return new Response(null, { status: 405, headers: { Allow: "POST" } })
  const response = await handleMcp(request, access, origin)
  response.headers.set("Cache-Control", "no-store")
  return response
}

export { handle as GET, handle as POST, handle as DELETE }
