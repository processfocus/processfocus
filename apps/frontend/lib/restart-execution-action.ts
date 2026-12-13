import type { TFunction } from "i18next"
import { getPlatformTranslator } from "./platform-translations"

export type RestartExecutionMutationResult = {
  readonly success: boolean
  readonly restartedCount?: number | null
  readonly error?: string | null
}

export type RestartExecutionOutcome =
  | { readonly type: "success"; readonly message: string }
  | { readonly type: "error"; readonly message: string }

/**
 * Build the user-visible success message for a restart mutation.
 * Includes the restarted-step count when the resolver provides it.
 */
export function formatRestartSuccessMessage(
  restartedCount: number | null | undefined,
  t = getPlatformTranslator({}),
): string {
  if (typeof restartedCount === "number") {
    return t("Restarted {{count}} failed step", {
      count: restartedCount,
      defaultValue_one: "Restarted {{count}} failed step",
      defaultValue_other: "Restarted {{count}} failed steps",
    })
  }
  return t("Execution restarted successfully")
}

/**
 * Prefer the resolver-provided error; fall back to a safe generic message.
 */
export function formatRestartFailureMessage(
  error: string | null | undefined,
  t = getPlatformTranslator({}),
): string {
  if (error !== undefined && error !== null && error.length > 0) {
    return executionActionError(error, t)
  }
  return t("Failed to restart execution")
}

/**
 * Run a restart mutation and report pending / success / failure outcomes.
 * Duplicate submissions while pending are ignored. Pending is always cleared
 * in `finally`, independent of subscription refresh.
 */
export async function runRestartExecution(options: {
  readonly t?: TFunction
  readonly isPending: boolean
  readonly restart: () => Promise<RestartExecutionMutationResult>
  readonly onPendingChange: (isPending: boolean) => void
  readonly onOutcome: (outcome: RestartExecutionOutcome) => void
}): Promise<void> {
  if (options.isPending) {
    return
  }

  const t = options.t ?? getPlatformTranslator({})
  options.onPendingChange(true)
  try {
    const result = await options.restart()
    if (result.success) {
      options.onOutcome({
        type: "success",
        message: formatRestartSuccessMessage(result.restartedCount, t),
      })
      return
    }
    options.onOutcome({
      type: "error",
      message: formatRestartFailureMessage(result.error, t),
    })
  } catch {
    options.onOutcome({
      type: "error",
      message: t("Failed to restart execution"),
    })
  } finally {
    options.onPendingChange(false)
  }
}

// Translate known lifecycle responses only. Other errors may be authored.
export function executionActionError(error: string, t: TFunction) {
  const prefix = "Execution not found: "
  if (error.startsWith(prefix))
    return t("Execution not found: {{id}}", { id: error.slice(prefix.length) })
  switch (error) {
    case "Not authorized to restart this execution":
      return t("Not authorized to restart this execution")
    case "No failed todos found for this execution":
      return t("No failed todos found for this execution")
    case "Only running or failed executions can be abandoned":
      return t("Only running or failed executions can be abandoned")
    case "No active steps found for this execution":
      return t("No active steps found for this execution")
    case "Not authorized to abandon this execution":
      return t("Not authorized to abandon this execution")
    default:
      return error
  }
}
