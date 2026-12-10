import "server-only"
import type { ReactElement } from "react"
import { SessionAuthorityThrottled } from "./session-authority-throttled"

/** The HTTP boundary sets status; a later render can still show how to retry. */
export function withSessionRetry<Args extends unknown[], Result>(
  render: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result | ReactElement> {
  return async function SessionRetryBoundary(...args) {
    try {
      return await render(...args)
    } catch (error) {
      if (error instanceof SessionAuthorityThrottled)
        return <p>{error.message} Refresh this page to try again.</p>
      throw error
    }
  }
}
