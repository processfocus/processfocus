import "server-only"
import type { ReactElement } from "react"
import { SessionAuthorityThrottled } from "./session-authority-throttled"
import { SessionRetryMessage } from "@/components/session-retry-message"
import { getRecoveryLocales } from "@/lib/org-identity"

/** The HTTP boundary sets status; a later render can still show how to retry. */
export function withSessionRetry<Args extends unknown[], Result>(
  render: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result | ReactElement> {
  return async function SessionRetryBoundary(...args) {
    try {
      return await render(...args)
    } catch (error) {
      if (error instanceof SessionAuthorityThrottled) {
        return <SessionRetryMessage fallback={await getRecoveryLocales()} />
      }
      throw error
    }
  }
}
