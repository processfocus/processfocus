import {
  type Collection,
  type InitialQueryBuilder,
  and,
  eq,
  inArray,
  not,
  or,
} from "@tanstack/db"
import type { ExecutionDocType } from "./collections/execution"

export type OutcomeSettings = { hiddenCompletedOutcomePaths: readonly string[] }

export function recentOutcomes(
  q: InitialQueryBuilder,
  executions: Collection<ExecutionDocType, string>,
  hiddenCompletedOutcomePaths: readonly string[],
) {
  return q
    .from({ execution: executions })
    .where(({ execution }) =>
      or(
        and(
          eq(execution.status, "Completed"),
          not(inArray(execution.processPath, [...hiddenCompletedOutcomePaths])),
        ),
        eq(execution.status, "Abandoned"),
        eq(execution.status, "Failed"),
      ),
    )
    .orderBy(({ execution }) => execution.finishedAt, "desc")
    .limit(7)
    .select(({ execution }) => ({
      id: execution.id,
      processName: execution.processName,
      executionSubtitle: execution.executionSubtitle,
      status: execution.status,
      durationMs: execution.durationMs,
      finishedAt: execution.finishedAt,
      slaTargetAt: execution.slaTargetAt,
    }))
}
