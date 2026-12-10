import { Config, ConfigProvider, Effect, Exit, Option } from "effect"
import type { Session } from "./subjects"

export const WORKSPACE_GOOGLE_CONFIGURATION = "workspace"

export const CONSOLE_WORKSPACE_CALLBACK_PATH = "/api/auth/callback/workspace"

export function consoleWorkspaceCallback(origin: string): URL {
  return new URL(CONSOLE_WORKSPACE_CALLBACK_PATH, origin)
}

export function isConsoleWorkspaceCallback(callback: URL): boolean {
  return (
    callback.pathname === CONSOLE_WORKSPACE_CALLBACK_PATH ||
    callback.pathname === `${CONSOLE_WORKSPACE_CALLBACK_PATH}/`
  )
}

/** Read only from an already verified session. */
export function isConsoleWorkspaceSession(session: Session): boolean {
  return "sso" in session && session.sso?.consoleWorkspace === true
}

export const googleWorkspaceEnabledConfig = Config.option(
  Config.Boolean("GOOGLE_WORKSPACE_ENABLED"),
).pipe(Config.map(Option.getOrElse(() => false)))

export function requiresGoogleWorkspace(): boolean {
  const value = process.env["GOOGLE_WORKSPACE_ENABLED"]
  if (value === undefined) return false
  const decoded = Effect.runSyncExit(
    googleWorkspaceEnabledConfig.pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnv({ env: { GOOGLE_WORKSPACE_ENABLED: value } }),
      ),
    ),
  )
  // An invalid deployment setting must not silently disable the requirement.
  return Exit.isFailure(decoded) || decoded.value
}

/** Read only from an already verified session. */
export function hasVerifiedGoogleWorkspace(
  session: Session,
  now: number,
): boolean {
  return (
    "email" in session &&
    session.humanSession === true &&
    !session.delegation &&
    !session.workload &&
    !session.authenticationMethod &&
    session.sso?.provider === "google" &&
    (session.sso.googleConfiguration === WORKSPACE_GOOGLE_CONFIGURATION ||
      (session.sso.googleConfiguration === "external" &&
        session.sso.consoleWorkspace === true)) &&
    session.sso.verifiedAt <= now &&
    now < session.sso.expiresAt
  )
}
