import { Data } from "effect"

export class SessionAuthorityThrottled extends Data.TaggedError(
  "SessionAuthorityThrottled",
)<{
  message: string
  retryAfter: string
}> {
  get responseInit(): ResponseInit {
    return {
      status: 429,
      headers: { "Cache-Control": "no-store", "Retry-After": this.retryAfter },
    }
  }
}

export const sessionAuthorityRetryMessage =
  "Session verification is temporarily busy. Try again shortly."
