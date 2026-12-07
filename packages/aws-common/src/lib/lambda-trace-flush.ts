declare global {
  // The telemetry SDK and Lambda handler are in separate bundles.
  var __pf_lambdaTraceFlush: (() => Promise<void>) | undefined
}

export const LAMBDA_TRACE_FLUSH_TIMEOUT_MS = 5_000
const LAMBDA_RESPONSE_RESERVE_MS = 500

export function registerLambdaTraceFlush(flush: () => Promise<void>): void {
  globalThis.__pf_lambdaTraceFlush = flush
}

export async function flushLambdaTraces(
  remainingTimeMs: number,
): Promise<void> {
  const flush = globalThis.__pf_lambdaTraceFlush
  const budgetMs = Math.min(
    LAMBDA_TRACE_FLUSH_TIMEOUT_MS,
    remainingTimeMs - LAMBDA_RESPONSE_RESERVE_MS,
  )
  if (!flush || budgetMs <= 0) return

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      flush(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          console.warn("[OTEL] Trace flush exceeded invocation budget")
          resolve()
        }, budgetMs)
      }),
    ])
  } catch (error) {
    console.warn(
      "[OTEL] Trace flush failed",
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : "Unknown error",
    )
  } finally {
    clearTimeout(timer)
  }
}
