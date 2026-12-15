import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { subjects } from "@pf/auth-session"
import type { Tokens } from "@pf/openauth/client"
import { isOAuthUnavailableError } from "@pf/openauth/error"
import { getAuthClient } from "@/lib/auth/client"
import { DEFAULT_REFRESH_TOKEN_MAX_AGE, isPublicPath } from "@/lib/auth/config"
import {
  dashboardGoogleRevalidationIdentity,
  isDocumentNavigation,
} from "@/lib/auth/google-revalidation"
import {
  oauthRetryMessage,
  oauthUnavailableResponse,
} from "@/lib/auth/oauth-unavailable"
import { getValidRedirect } from "@/lib/auth/redirect"
import {
  getAccessTokenCookieOptions,
  getCookieNamesFromHost,
  getRefreshTokenCookieOptions,
} from "@/lib/auth/session"
import { SessionAuthorityThrottled } from "@/lib/auth/session-authority-throttled"
import { acceptVerifiedSession } from "@/lib/auth/ssr-session"

function dashboardReturnTo(request: NextRequest): string {
  const destination = new URL(request.url)
  if (destination.searchParams.has("_rsc"))
    destination.searchParams.delete("_rsc")
  return getValidRedirect(destination.pathname + destination.search)
}

/**
 * Create a login redirect response.
 * For RSC requests, we need to strip the _rsc query param to force a full page
 * navigation that will re-evaluate the layout and remove the AppShell.
 * Includes the original path as `redirect` param so user returns after login.
 */
function createLoginRedirect(request: NextRequest): NextResponse {
  const loginUrl = new URL("/login", request.url)
  const destination = dashboardReturnTo(request)
  if (destination !== "/") loginUrl.searchParams.set("redirect", destination)

  if (request.method === "POST" && request.headers.has("next-action")) {
    // Next's action client consumes this header. A Location redirect is followed
    // by fetch instead, leaving the authenticated page and its stale data visible.
    return new NextResponse(null, {
      status: 303,
      headers: { "x-action-redirect": `${loginUrl};replace` },
    })
  }
  return NextResponse.redirect(loginUrl)
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl

  // Propagate pathname to the root layout via request header so it can
  // distinguish public pages (e.g. /login) from protected ones. The root
  // layout conditionally wraps children in providers (GraphqlClientProvider,
  // AuthProvider, etc.) only when a session exists. Without this header it
  // has no way to know the current route, so when a session expires between
  // proxy verification and layout render it would render a protected page
  // without providers — crashing client components that depend on them.
  // With the header the layout can redirect to /login instead.
  const requestHeaders = new Headers(request.headers)
  requestHeaders.delete("x-mcp-consent-user-id")
  requestHeaders.set("x-pathname", pathname)
  requestHeaders.set("x-dashboard-return-to", dashboardReturnTo(request))

  // This protected handler owns verification and live validity checks so stale
  // sessions can finish the CLI callback rather than strand it at /login.
  if (pathname === "/cli-auth") {
    return NextResponse.next({ request: { headers: requestHeaders } })
  }

  // MCP clients discover OAuth without a Dashboard cookie. The handler owns
  // the client grant and uses Dashboard sign-in only for browser consent.
  if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
    return NextResponse.next()
  }
  const runtimeMode = process.env["PF_RUNTIME_MODE"]
  if (
    (runtimeMode === "local" || runtimeMode === "deployed") &&
    pathname === "/.well-known/oauth-protected-resource/mcp"
  )
    return NextResponse.rewrite(new URL("/mcp/resource", request.url))

  // Resolve cookie names first. Public routes should not require auth-client
  // initialization unless we actually need to verify or refresh a session.
  const host = request.headers.get("host") ?? ""
  const {
    accessToken: AT,
    refreshToken: RT,
    googleRevalidation,
  } = getCookieNamesFromHost(host)

  const next = () => NextResponse.next({ request: { headers: requestHeaders } })
  const onLoginPage = pathname === "/login"
  if (!onLoginPage && isPublicPath(pathname)) return next()

  if (
    !onLoginPage &&
    isDocumentNavigation(request) &&
    !pathname.startsWith("/api/") &&
    dashboardGoogleRevalidationIdentity(
      request.cookies.get(googleRevalidation)?.value,
    )
  ) {
    const target = new URL("/api/auth/revalidate-google", request.url)
    target.searchParams.set("redirect", dashboardReturnTo(request))
    return NextResponse.redirect(target, {
      headers: { "cache-control": "no-store" },
    })
  }

  const accessToken = request.cookies.get(AT)?.value
  const refreshToken = request.cookies.get(RT)?.value

  if (!accessToken && !refreshToken)
    return onLoginPage ? next() : createLoginRedirect(request)

  const rejected = (clearCookiesOnLogin = false) => {
    const response = onLoginPage ? next() : createLoginRedirect(request)
    if (onLoginPage && !clearCookiesOnLogin) return response
    response.cookies.delete(AT)
    response.cookies.delete(RT)
    return response
  }

  let authClient: ReturnType<typeof getAuthClient>
  try {
    authClient = getAuthClient()
  } catch (error) {
    if (!onLoginPage) throw error
    console.error(
      "[proxy] Auth client initialization failed for /login; allowing public page render",
      { errorName: error instanceof Error ? error.name : undefined },
    )
    return next()
  }

  let tokens: Tokens | undefined
  let access = accessToken
  try {
    if (!access && refreshToken) {
      const refreshed = await authClient.refresh(refreshToken)
      if (isOAuthUnavailableError(refreshed.err)) throw refreshed.err
      if (refreshed.err || !refreshed.tokens) return rejected()
      tokens = refreshed.tokens
      access = tokens.access
    }
    if (!access) return rejected()
    const verified = await authClient.verify(
      subjects,
      access,
      accessToken && refreshToken && !onLoginPage
        ? { refresh: refreshToken }
        : undefined,
    )
    tokens ??= verified.tokens
    if (isOAuthUnavailableError(verified.err)) throw verified.err
    if (
      verified.err ||
      !(await acceptVerifiedSession(
        verified.subject.properties,
        tokens?.access ?? access,
      ))
    )
      return rejected(tokens !== undefined)
    if (pathname === "/act-on-behalf/connect") {
      // Forward the admitted identity for diagnostics only.
      requestHeaders.set(
        "x-mcp-consent-user-id",
        encodeURIComponent(verified.subject.properties.userId),
      )
    }
  } catch (error) {
    let response: NextResponse
    if (isOAuthUnavailableError(error))
      response = new NextResponse(
        oauthRetryMessage,
        oauthUnavailableResponse(request, error, tokens?.access ?? access),
      )
    else if (error instanceof SessionAuthorityThrottled)
      response = new NextResponse(error.message, error.responseInit)
    else throw error
    // A successful refresh may already have rotated the browser's credentials.
    return withTokens(response, tokens)
  }

  const redirectTo = onLoginPage
    ? getValidRedirect(request.nextUrl.searchParams.get("redirect"))
    : undefined
  const response =
    redirectTo === undefined
      ? next()
      : NextResponse.redirect(new URL(redirectTo, request.url))
  return withTokens(response, tokens)

  function withTokens(response: NextResponse, tokens: Tokens | undefined) {
    if (!tokens) return response
    response.cookies.set(
      AT,
      tokens.access,
      getAccessTokenCookieOptions(tokens.expiresIn),
    )
    if (tokens.refresh)
      response.cookies.set(
        RT,
        tokens.refresh,
        getRefreshTokenCookieOptions(
          tokens.refreshExpiresIn ?? DEFAULT_REFRESH_TOKEN_MAX_AGE,
        ),
      )
    return response
  }
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public files (public folder)
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|map)$).*)",
  ],
}
