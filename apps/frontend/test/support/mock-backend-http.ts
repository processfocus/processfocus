import { mock } from "bun:test"
import type { requestBackend } from "@/lib/backend-http"

/** Route the server HTTP boundary through the test's existing fetch fixture. */
export function mockBackendHttp(): void {
  mock.module("@/lib/backend-http", () => ({
    requestBackend: (...args: Parameters<typeof requestBackend>) =>
      globalThis.fetch(...args),
  }))
}
