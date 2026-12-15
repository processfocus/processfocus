"use client"

import type { Collection } from "@tanstack/db"
import { useLiveQuery } from "@tanstack/react-db"
import { useQuery } from "@tanstack/react-query"
import type { TFunction } from "i18next"
import { ChevronLeft } from "lucide-react"
import Image from "next/image"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { Suspense, use, useRef, useState } from "react"
import { deepEqual } from "rxdb/plugins/utils"
import { DateTimeDisplay } from "@pf/shadcn-components/date-time-display"
import { ExecutionCardMenu } from "./execution-card-menu"
import { TriggerStartDetail, triggerStatusLabel } from "./trigger-start-detail"
import { useSession } from "@/components/auth-provider"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { ProcessWorkflowLink } from "@/components/process-workflow-link"
import { TabPill } from "@/components/ui/tab-pill"
import { WithoutWaitingBadge } from "@/components/without-waiting-badge"
import { useIsMobile } from "@/hooks/use-mobile"
import { executionHistorySince } from "@/lib/collections/execution"
import {
  type ExecutionDocType,
  useExecutionCollection,
} from "@/lib/collections/execution-collection-provider"
import { useGraphqlClient } from "@/lib/graphql/client-provider"
import {
  type TriggerStart,
  fetchTriggerStarts,
} from "@/lib/graphql/execution-queries"
import { cn } from "@/lib/utils"

type ExecutionStatus =
  | "Running"
  | "Completed"
  | "Failed"
  | "Abandoned"
  | "Not started"
type ExecutionTabKey =
  | "in-progress"
  | "completed"
  | "failed"
  | "not-started"
  | "all"
const executionStatusTheme: Record<ExecutionStatus, string> = {
  "Not started":
    "bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30",
  Running:
    "bg-sky-100 text-sky-700 border border-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/30",
  Completed:
    "bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30",
  Failed:
    "bg-rose-100 text-rose-700 border border-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30",
  Abandoned:
    "bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-500/10 dark:text-slate-400 dark:border-slate-500/30",
}

const executionTabKeys = [
  "not-started",
  "in-progress",
  "completed",
  "failed",
  "all",
] as const satisfies readonly ExecutionTabKey[]

function parseExecutionTabKey(value: string | null): ExecutionTabKey | null {
  return executionTabKeys.find((key) => key === value) ?? null
}

function ExecutionsSkeleton() {
  const t = usePlatformTranslator()

  return (
    <div className="flex-1 overflow-y-auto">
      <section className="space-y-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex items-center justify-center py-12">
            <div className="text-center">
              <output
                className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-blue-600 border-r-transparent motion-reduce:animate-[spin_1.5s_linear_infinite]"
                aria-label={t("Loading executions")}
              />
              <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                {t("Loading executions...")}
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

// =============================================================================
// LIVE IMPLEMENTATION (using RxDB data)
// =============================================================================

function ExecutionsPageInner({
  collectionPromise,
  initialSelectedExecutionId = null,
  onMobileBack,
}: {
  collectionPromise: Promise<Collection<ExecutionDocType, string>>
  initialSelectedExecutionId?: string | null
  onMobileBack?: () => void
}) {
  "use memo"
  const t = usePlatformTranslator()

  const executionCollection = use(collectionPromise)
  const { initialSync, retryInitialSync } = useExecutionCollection()
  const router = useRouter()
  const searchParams = useSearchParams()
  const isMobile = useIsMobile()
  const defaultTab = initialSelectedExecutionId ? "all" : "in-progress"
  const tab = parseExecutionTabKey(searchParams.get("filter")) ?? defaultTab
  const currentQueryString = searchParams.toString()
  const currentQuerySuffix = currentQueryString ? `?${currentQueryString}` : ""
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(
    null,
  )

  const client = useGraphqlClient()
  const session = useSession()
  const triggers = useQuery({
    queryKey: ["executionTriggerStarts", session.userId, session.roles],
    queryFn: ({ signal }) => fetchTriggerStarts(client, signal),
    gcTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.some(
        (start) => start.status === "Pending" || start.status === "Retrying",
      )
        ? 2500
        : 30000,
  })
  const starts = new Map(triggers.data?.map((start) => [start.id, start]))
  const executionsQuery = useLiveQuery({
    query: (q) =>
      q
        .from({ execution: executionCollection })
        .orderBy(({ execution }) => execution.startedAt, "desc"),
  })

  // Initial replication includes persistence and adapter commits. Wait for the
  // live query to incorporate that snapshot before declaring a result empty.
  const queryCaughtUp =
    executionsQuery.isReady &&
    executionsQuery.data.length === executionCollection.size &&
    executionsQuery.data.every((execution) =>
      deepEqual(execution, executionCollection.get(execution.id)),
    )
  const resultsComplete =
    initialSync.status === "complete" && queryCaughtUp && !triggers.isPending
  const live = (executionsQuery.data ?? []).map((execution) => ({
    id: execution.id,
    start: starts.get(execution.id),
    updatedAt: execution.updatedAt,
    processStateId: execution.processStateId,
    processName: execution.processName,
    withoutWaiting: execution.withoutWaiting ?? false,
    processPath: execution.processPath,
    canAbandonExecution: execution.canAbandonExecution ?? false,
    canRestartExecution: execution.canRestartExecution ?? false,
    status: execution.status,
    failureReason: execution.failureReason,
    notStartedReason: execution.notStartedReason,
    abandonedReason: execution.abandonedReason,
    startedAt: execution.startedAt,
    finishedAt: execution.finishedAt,
    completedSteps: execution.completedSteps,
    totalSteps: execution.totalSteps,
    durationMs: execution.durationMs,
    estimatedCompletionAt: execution.estimatedCompletionAt,
    slaTargetAt: execution.slaTargetAt,
    steps: execution.steps,
  }))

  const [historySince] = useState(executionHistorySince)
  const liveIds = new Set(live.map((row) => row.id))
  const executions: ExecutionRow[] = [...live]
  for (const start of starts.values()) {
    // GraphQL may report success before replication delivers the execution.
    // Bridge that gap without resurrecting runs outside the sync window.
    if (
      !liveIds.has(start.executionId ?? start.id) &&
      (start.status === "Pending" ||
        start.status === "Retrying" ||
        start.status === "Failed" ||
        (start.status === "Started" &&
          Date.parse(start.history.at(-1)?.at ?? start.acceptedAt) >=
            historySince))
    ) {
      executions.push({
        id: start.id,
        processName: start.processPath,
        status: start.status,
        startedAt: start.acceptedAt,
        start,
        withoutWaiting: false,
      })
    }
  }
  if (executions.length > live.length) {
    executions.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  const routeSelectedExecution = initialSelectedExecutionId
    ? executions.find(
        (execution) => execution.id === initialSelectedExecutionId,
      )
    : null

  const inProgress = executions.filter(
    (e) =>
      e.status === "Running" ||
      e.status === "Pending" ||
      e.status === "Retrying" ||
      e.status === "Started",
  )
  const completedCount = executions.filter(
    (e) => e.status === "Completed",
  ).length
  const failed = executions.filter(
    (e) => e.status === "Failed" || e.status === "Abandoned",
  )

  const filtered = (() => {
    switch (tab) {
      case "not-started":
        return executions.filter((e) => e.status === "Not started")
      case "in-progress":
        return inProgress
      case "completed":
        return executions.filter((e) => e.status === "Completed")
      case "failed":
        return failed
      default:
        return executions
    }
  })()

  const selectedExecution = (() => {
    if (filtered.length === 0) return null

    if (selectedExecutionId) {
      const found = filtered.find((e) => e.id === selectedExecutionId)
      if (found) return found
    }

    if (initialSelectedExecutionId) {
      if (!routeSelectedExecution) return null

      const routeSelection = filtered.find(
        (execution) => execution.id === initialSelectedExecutionId,
      )

      if (routeSelection) return routeSelection
      return isMobile ? routeSelectedExecution : (filtered[0] ?? null)
    }

    return filtered[0] ?? null
  })()

  const handleSelectExecution = (executionId: string) => {
    setSelectedExecutionId(executionId)

    const executionPath = `/executions/${encodeURIComponent(executionId)}${currentQuerySuffix}`

    if (isMobile) {
      router.push(executionPath, { scroll: false })
      return
    }

    router.replace(executionPath, { scroll: false })
  }

  const handleSelectTab = (nextTab: ExecutionTabKey) => {
    const nextSearchParams = new URLSearchParams(searchParams)

    if (nextTab === defaultTab) {
      nextSearchParams.delete("filter")
    } else {
      nextSearchParams.set("filter", nextTab)
    }

    const nextQueryString = nextSearchParams.toString()
    router.replace(
      nextQueryString ? `/executions?${nextQueryString}` : "/executions",
      { scroll: false },
    )
  }

  const handleCloseMobileDetail = () => {
    if (onMobileBack) {
      onMobileBack()
      return
    }

    router.push(`/executions${currentQuerySuffix}`, { scroll: false })
  }

  const isMobileDetailRoute = isMobile && initialSelectedExecutionId !== null
  const isRouteExecutionMissing =
    initialSelectedExecutionId !== null && routeSelectedExecution === null

  const syncError =
    initialSync.status === "error" ? (
      <div role="alert" className="rounded-2xl border border-amber-300 p-6">
        <p>
          {t(
            "Executions could not finish loading. Check your connection and retry.",
          )}
        </p>
        <button
          type="button"
          onClick={retryInitialSync}
          className="mt-2 font-semibold text-blue-600"
        >
          {t("Retry loading executions")}
        </button>
      </div>
    ) : null

  if (executions.length === 0 && !resultsComplete) {
    return syncError ?? <ExecutionsSkeleton />
  }

  return (
    <section className="space-y-6">
      {syncError}
      {triggers.isError && (
        <p role="alert">{t("Trigger starts could not be loaded.")}</p>
      )}
      {!resultsComplete && !syncError && (
        <p role="status" className="text-sm text-slate-500">
          {t("Loading executions...")}
        </p>
      )}
      {!isMobileDetailRoute && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex flex-wrap items-center gap-2">
            <TabPill
              label={t("In Progress")}
              count={inProgress.length}
              active={tab === "in-progress"}
              onClick={() => handleSelectTab("in-progress")}
            />
            <TabPill
              label={t("Completed")}
              count={completedCount}
              active={tab === "completed"}
              onClick={() => handleSelectTab("completed")}
            />
            <TabPill
              label={t("Failed")}
              count={failed.length}
              active={tab === "failed"}
              onClick={() => handleSelectTab("failed")}
            />
            <TabPill
              label={t("All")}
              count={executions.length}
              active={tab === "all"}
              onClick={() => handleSelectTab("all")}
            />
            <TabPill
              label={t("Not started")}
              count={
                executions.filter((e) => e.status === "Not started").length
              }
              active={tab === "not-started"}
              onClick={() => handleSelectTab("not-started")}
            />
          </div>
        </div>
      )}

      {isMobileDetailRoute ? (
        selectedExecution ? (
          <MobileExecutionDetail
            execution={selectedExecution}
            onBack={handleCloseMobileDetail}
          />
        ) : !resultsComplete ? null : (
          <EmptyState
            title={t("Execution not found")}
            description={t(
              "This execution is no longer available or you no longer have access to it.",
            )}
          />
        )
      ) : filtered.length === 0 ? (
        resultsComplete ? (
          <EmptyState
            title={
              executions.length === 0
                ? t("No executions in this view")
                : t("No matching executions")
            }
            description={
              executions.length === 0
                ? t("Start a process from the catalog to see live executions.")
                : t(
                    "There are no executions matching the selected filter. Choose another filter to see executions.",
                  )
            }
          />
        ) : null
      ) : isMobile ? (
        <div className="space-y-3">
          {filtered.map((exec) => (
            <ExecutionListCard
              key={exec.id}
              execution={exec}
              isSelected={false}
              onSelect={() => handleSelectExecution(exec.id)}
            />
          ))}
        </div>
      ) : (
        <div className="mt-4 grid gap-6 lg:grid-cols-[380px_1fr]">
          <div className="space-y-3">
            {filtered.map((exec) => (
              <ExecutionListCard
                key={exec.id}
                execution={exec}
                isSelected={exec.id === selectedExecution?.id}
                onSelect={() => handleSelectExecution(exec.id)}
              />
            ))}
          </div>
          {selectedExecution ? (
            <LiveExecutionDetail execution={selectedExecution} />
          ) : isRouteExecutionMissing && resultsComplete ? (
            <EmptyState
              title={t("Execution not found")}
              description={t(
                "This execution is no longer available or you no longer have access to it.",
              )}
            />
          ) : null}
        </div>
      )}
    </section>
  )
}

function executionStatusLabel(status: ExecutionStatus, t: TFunction) {
  switch (status) {
    case "Running":
      return t("Running")
    case "Completed":
      return t("Completed")
    case "Failed":
      return t("Failed")
    case "Abandoned":
      return t("Abandoned")
    case "Not started":
      return t("Not started")
    default:
      return status
  }
}

function ExecutionListCard({
  execution,
  isSelected,
  onSelect,
}: {
  execution: ExecutionRow
  isSelected: boolean
  onSelect: () => void
}) {
  "use memo"
  const t = usePlatformTranslator()

  if (!("steps" in execution)) {
    return (
      <article
        className={cn(
          "space-y-2 rounded-2xl border bg-white p-4 text-sm shadow-sm wrap-anywhere dark:bg-slate-900/70",
          isSelected && "border-blue-500",
        )}
      >
        <button
          type="button"
          onClick={onSelect}
          className="block w-full cursor-pointer text-left hover:underline"
        >
          <span className="block text-lg font-semibold">
            {execution.processName}
          </span>
          {execution.start.triggerId} ·{" "}
          <strong>{triggerStatusLabel(execution.status, t)}</strong>
        </button>
        {t("Accepted")}{" "}
        <DateTimeDisplay kind="timestamp" value={execution.startedAt} />
      </article>
    )
  }
  const waitingStep = execution.steps.find(
    (step) =>
      step.status === "Correction Required" || step.status === "Waiting",
  )

  return (
    <article
      className={cn(
        "relative flex w-full flex-col gap-3 rounded-2xl border bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:border-slate-800 dark:bg-slate-900/70",
        isSelected
          ? "border-blue-500 dark:border-blue-400 dark:bg-blue-500/10"
          : "border-slate-200",
      )}
    >
      <div className="flex items-center justify-between">
        <h4 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          <button
            type="button"
            onClick={onSelect}
            className="cursor-pointer text-left after:absolute after:inset-0 after:rounded-2xl hover:underline focus-visible:outline-2 focus-visible:outline-blue-500"
          >
            {execution.processName}
          </button>
          {execution.withoutWaiting && (
            <span className="relative z-10">
              <WithoutWaitingBadge />
            </span>
          )}
        </h4>
        <div className="relative z-10 flex items-center gap-2">
          <ExecutionCardMenu
            executionId={execution.id}
            status={execution.status}
            processPath={execution.processPath}
            canAbandonExecution={execution.canAbandonExecution}
            canRestartExecution={execution.canRestartExecution}
          />
          <span
            className={cn(
              "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold",
              executionStatusTheme[execution.status as ExecutionStatus] ||
                executionStatusTheme.Running,
            )}
          >
            {executionStatusLabel(execution.status, t)}
          </span>
        </div>
      </div>
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {execution.start && <span>{execution.start.triggerId} · </span>}
        {execution.status === "Completed"
          ? t("Finished")
          : t("Step {{step}} of {{total}}", {
              step: execution.completedSteps,
              total: execution.totalSteps,
            })}
      </p>
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <span>
          {t("Started")}{" "}
          <DateTimeDisplay kind="timestamp" value={execution.startedAt} />
        </span>
        <span>
          {execution.status === "Completed" && execution.finishedAt ? (
            <>
              {t("Completed")}{" "}
              <DateTimeDisplay kind="timestamp" value={execution.finishedAt} />
            </>
          ) : (
            <>
              {t("Last activity")}{" "}
              <DateTimeDisplay kind="timestamp" value={execution.updatedAt} />
            </>
          )}
        </span>
      </div>
      {waitingStep && (
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-xs font-semibold",
              waitingStep.status === "Correction Required"
                ? "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200"
                : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
            )}
          >
            {waitingStep.status === "Correction Required"
              ? t("Correction required: {{name}}", { name: waitingStep.name })
              : waitingStep.name}
          </span>
        </div>
      )}
      <StepParticipants steps={execution.steps} />
    </article>
  )
}

interface ExecutionStep {
  readonly subtitle?: string | undefined
  readonly deadlineActivity?: string | undefined
  readonly id: string
  readonly name: string
  readonly path: string
  readonly status:
    | "Completed"
    | "Waiting"
    | "Potential"
    | "Failed"
    | "Correction Required"
    | "Not started"
    | "Interrupted"
  readonly failureReason?: string | undefined
  readonly notStartedReason?: string | undefined
  readonly role?:
    | {
        readonly id: string
        readonly name: string
      }
    | undefined
  readonly submittedViaEmbeddedForm?: boolean | undefined
  readonly externalSubmitterEmail?: string | undefined
  readonly assignedProviderUserEmail?: string | undefined
  readonly providerUser?:
    | {
        readonly id: string
        readonly firstName: string
        readonly lastName: string
        readonly picture: string
        readonly orgUnit: string
      }
    | undefined
  readonly startedAt?: string | undefined // ISO date string
  readonly completedAt?: string | undefined // ISO date string
}

type ExecutionRow =
  | ExecutionData
  | {
      id: string
      processName: string
      startedAt: string
      status: "Pending" | "Retrying" | "Failed" | "Started"
      start: TriggerStart
      withoutWaiting: false
    }

interface ExecutionData {
  start: TriggerStart | undefined
  withoutWaiting: boolean
  id: string
  updatedAt: number
  processStateId: string
  processName: string
  processPath: string
  canAbandonExecution: boolean
  canRestartExecution: boolean
  status: ExecutionStatus
  failureReason?: string | undefined
  notStartedReason?: string | undefined
  abandonedReason?: string | undefined
  startedAt: string // ISO date string
  finishedAt: string | undefined // ISO date string
  completedSteps: number
  totalSteps: number
  durationMs: number | undefined
  estimatedCompletionAt: string | undefined // ISO date string
  slaTargetAt: string | undefined // ISO date string
  steps: readonly ExecutionStep[]
}

// Deadline activity arrives as one line per deadline. Keep authored names and timestamps intact.
function deadlineActivity(text: string, t: TFunction) {
  return text
    .split("\n")
    .map((line) => {
      const match =
        /^Deadline (.*): (pending|triggered|disarmed)(?: (.+))?; due (.+)$/.exec(
          line,
        )
      if (!match) return line
      const [, name, activity, at, due] = match
      switch (activity) {
        case "pending":
          return t("Deadline {{name}}: pending; due {{due}}", { name, due })
        case "triggered":
          return t("Deadline {{name}}: triggered {{at}}; due {{due}}", {
            name,
            at,
            due,
          })
        case "disarmed":
          return t("Deadline {{name}}: disarmed {{at}}; due {{due}}", {
            name,
            at,
            due,
          })
        default:
          return line
      }
    })
    .join("\n")
}

function renderTimeline(
  t: TFunction,
  steps: readonly ExecutionStep[],
  renderStep: (step: ExecutionStep) => React.ReactNode,
) {
  const entries: React.ReactNode[] = []
  let completedSystemSteps: ExecutionStep[] = []

  function flushCompletedSystemSteps() {
    const [first, second] = completedSystemSteps
    if (!first) return

    entries.push(
      second ? (
        <li key={first.id}>
          <details>
            <summary className="w-fit cursor-pointer rounded-lg bg-emerald-100 px-3 py-1.5 text-sm font-semibold text-emerald-900 hover:bg-emerald-200 dark:bg-emerald-900/60 dark:text-emerald-100 dark:hover:bg-emerald-900">
              {t("{{count}} completed system step", {
                count: completedSystemSteps.length,
                defaultValue_one: "{{count}} completed system step",
                defaultValue_other: "{{count}} completed system steps",
              })}
            </summary>
            <ul className="mt-3 space-y-4 pl-3">
              {completedSystemSteps.map(renderStep)}
            </ul>
          </details>
        </li>
      ) : (
        renderStep(first)
      ),
    )
    completedSystemSteps = []
  }

  for (const step of steps) {
    if (
      step.status === "Completed" &&
      !step.role &&
      !step.providerUser &&
      !step.assignedProviderUserEmail &&
      !isExternalParticipantStep(step)
    ) {
      completedSystemSteps.push(step)
    } else {
      flushCompletedSystemSteps()
      entries.push(renderStep(step))
    }
  }
  flushCompletedSystemSteps()
  return entries
}

const SWIPE_CLOSE_MIN_PX = 72
const SWIPE_CLOSE_HORIZONTAL_RATIO = 1.25

/**
 * Extract unique participants from execution steps
 */
function getParticipants(steps: readonly ExecutionStep[]) {
  const completedWithProviderUser = steps.filter(
    (
      s,
    ): s is typeof s & {
      providerUser: NonNullable<typeof s.providerUser>
    } => s.status === "Completed" && s.providerUser != null,
  )
  const waitingWithRole = steps.filter(
    (s): s is typeof s & { role: NonNullable<typeof s.role> } =>
      (s.status === "Waiting" || s.status === "Correction Required") &&
      s.role != null,
  )

  // Dedupe provider users by id
  const seenProviderUsers = new Set<string>()
  const uniqueProviderUsers = completedWithProviderUser.filter((step) => {
    const key = step.providerUser.id
    if (seenProviderUsers.has(key)) return false
    seenProviderUsers.add(key)
    return true
  })

  return { providerUsers: uniqueProviderUsers, waitingRoles: waitingWithRole }
}

function LiveExecutionDetail({ execution }: { execution: ExecutionRow }) {
  "use memo"
  const t = usePlatformTranslator()

  if (!("steps" in execution)) {
    return (
      <div className="space-y-4 rounded-2xl border bg-white p-6 dark:bg-slate-900/70">
        <h2 className="text-lg font-semibold">{execution.processName}</h2>
        <TriggerStartDetail key={execution.id} start={execution.start} />
      </div>
    )
  }

  // Find current waiting step for display
  const currentWaitingStep = execution.steps.find(
    (s) => s.status === "Waiting" || s.status === "Correction Required",
  )
  const failedStep = execution.steps.find((s) => s.status === "Failed")
  const { providerUsers, waitingRoles } = getParticipants(execution.steps)

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
            {execution.processName}
            {execution.withoutWaiting && <WithoutWaitingBadge />}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t("Started")}{" "}
            <DateTimeDisplay kind="timestamp" value={execution.startedAt} />.{" "}
            {currentWaitingStep?.status === "Correction Required"
              ? t("Correction required on {{name}}.", {
                  name: currentWaitingStep.name,
                })
              : currentWaitingStep?.providerUser
                ? t("Current assignee: {{name}}", {
                    name: `${currentWaitingStep.providerUser.firstName} ${currentWaitingStep.providerUser.lastName}`,
                  })
                : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "inline-flex items-center rounded-full px-3 py-1 text-sm font-semibold",
              executionStatusTheme[execution.status as ExecutionStatus] ||
                executionStatusTheme.Running,
            )}
          >
            {executionStatusLabel(execution.status, t)}
          </span>
          <ProcessWorkflowLink
            processName={execution.processName}
            processPath={execution.processPath}
          />
        </div>
      </div>

      {/* Progress */}
      {execution.start && (
        <TriggerStartDetail key={execution.id} start={execution.start} />
      )}
      {execution.status === "Not started" && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-800 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-200">
          <h4 className="text-sm font-semibold">{t("Not started")}</h4>
          <p className="mt-2 text-sm">{execution.notStartedReason}</p>
        </div>
      )}
      {execution.status === "Failed" &&
        (execution.failureReason || failedStep) && (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-800 dark:border-rose-900/40 dark:bg-rose-950/20 dark:text-rose-200">
            <h4 className="text-sm font-semibold tracking-wide uppercase">
              {t("Failure")}
            </h4>
            <p className="mt-2 text-sm leading-relaxed">
              {execution.failureReason ??
                failedStep?.failureReason ??
                t("A system step failed.")}
            </p>
          </div>
        )}

      {execution.status === "Abandoned" && (
        <div className="rounded-2xl border border-slate-300 bg-slate-100 p-4 text-slate-700 dark:border-slate-600 dark:bg-slate-800/40 dark:text-slate-300">
          <h4 className="text-sm font-semibold tracking-wide uppercase">
            {t("Abandoned")}
          </h4>
          <p className="mt-2 text-sm leading-relaxed">
            {execution.abandonedReason || t("This execution was abandoned.")}
          </p>
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
        <h4 className="text-sm font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
          {t("Progress")}
        </h4>
        <div className="mt-4 space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-600 dark:text-slate-300">
              {t("Steps completed")}
            </span>
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {execution.completedSteps} / {execution.totalSteps}
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700">
            <div
              className="h-2 rounded-full bg-blue-500"
              style={{
                width: `${execution.totalSteps > 0 ? (execution.completedSteps / execution.totalSteps) * 100 : 0}%`,
              }}
            />
          </div>
        </div>
      </div>

      {/* Timeline */}
      {execution.steps.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
          <h4 className="text-sm font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
            {t("Timeline")}
          </h4>
          <ul className="mt-4 space-y-4">
            {renderTimeline(t, execution.steps, (step) => {
              const participant =
                step.providerUser &&
                `${step.providerUser.firstName} ${step.providerUser.lastName}`
              const isEmbeddedSubmission =
                step.submittedViaEmbeddedForm === true
              const hasExternalSubmitterEmail =
                step.externalSubmitterEmail != null &&
                step.externalSubmitterEmail.length > 0
              const showExternalSubmissionInfo =
                step.status !== "Interrupted" &&
                step.status !== "Correction Required" &&
                (isEmbeddedSubmission || hasExternalSubmitterEmail)

              return (
                <li key={step.id} className="relative pl-8">
                  <span
                    className={cn(
                      "absolute left-0 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full border text-xs font-semibold",
                      step.status === "Completed"
                        ? "border-emerald-500 bg-emerald-500 text-white"
                        : step.status === "Failed"
                          ? "border-rose-500 bg-rose-500 text-white"
                          : step.status === "Correction Required"
                            ? "border-amber-500 bg-amber-500 text-white"
                            : step.status === "Waiting"
                              ? "border-blue-500 bg-blue-500 text-white"
                              : "border-slate-300 bg-white text-slate-400 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-500",
                    )}
                  >
                    {step.status === "Completed"
                      ? "\u2713"
                      : step.status === "Failed"
                        ? "!"
                        : step.status === "Correction Required"
                          ? "?"
                          : step.status === "Waiting"
                            ? "\u2022"
                            : ""}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {step.name}
                    </p>
                    {/* External submissions can have internal roles but external submitters. */}
                    {showExternalSubmissionInfo ? (
                      <span className="rounded-full bg-cyan-500/10 px-2 py-0.5 text-[11px] font-semibold text-cyan-700 dark:text-cyan-300">
                        {t("External Participant")}
                      </span>
                    ) : step.assignedProviderUserEmail ? (
                      <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300">
                        {step.assignedProviderUserEmail}
                      </span>
                    ) : step.role ? (
                      <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
                        {step.role.name}
                      </span>
                    ) : null}
                  </div>
                  {step.subtitle && (
                    <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                      {step.subtitle}
                    </p>
                  )}
                  {showExternalSubmissionInfo && hasExternalSubmitterEmail ? (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {step.status === "Waiting"
                        ? t("Waiting for {{name}}", {
                            name: step.externalSubmitterEmail,
                          })
                        : isEmbeddedSubmission
                          ? t("Submitted via embedded form by {{name}}", {
                              name: step.externalSubmitterEmail,
                            })
                          : t("Submitted by {{name}}", {
                              name: step.externalSubmitterEmail,
                            })}
                    </p>
                  ) : isEmbeddedSubmission &&
                    step.status !== "Interrupted" &&
                    step.status !== "Waiting" &&
                    step.status !== "Correction Required" ? (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {t("Submitted via embedded form (no email recorded)")}
                    </p>
                  ) : !showExternalSubmissionInfo && step.providerUser ? (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {step.status === "Completed"
                        ? t("Completed by {{name}}", { name: participant })
                        : step.status === "Failed"
                          ? t("Failed at {{name}}", { name: participant })
                          : step.status === "Correction Required"
                            ? t("Correction assigned to {{name}}", {
                                name: participant,
                              })
                            : t("Assigned to {{name}}", { name: participant })}
                    </p>
                  ) : step.status === "Correction Required" && step.role ? (
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {t("Correction assigned to {{name}}", {
                        name: step.role.name,
                      })}
                    </p>
                  ) : null}
                  {step.deadlineActivity && (
                    <p className="mt-1 whitespace-pre-line text-sm text-amber-700 dark:text-amber-400">
                      {deadlineActivity(step.deadlineActivity, t)}
                    </p>
                  )}
                  {step.status === "Failed" && step.failureReason && (
                    <p className="mt-1 text-xs text-rose-700 dark:text-rose-300">
                      {step.failureReason}
                    </p>
                  )}
                  {step.status === "Not started" && (
                    <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                      {t("Not started: {{reason}}", {
                        reason: step.notStartedReason ?? "",
                      })}
                    </p>
                  )}
                  {step.status === "Interrupted" && (
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {t("Interrupted")}
                    </p>
                  )}
                  {step.status === "Correction Required" &&
                    step.failureReason && (
                      <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                        {step.failureReason}
                      </p>
                    )}
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                    {step.startedAt && step.status !== "Not started" && (
                      <span>
                        {t("Started")}{" "}
                        <DateTimeDisplay
                          kind="timestamp"
                          value={step.startedAt}
                        />
                      </span>
                    )}
                    {step.completedAt && (
                      <span>
                        {step.status === "Not started"
                          ? t("Not started")
                          : step.status === "Failed"
                            ? t("Failed")
                            : t("Completed")}{" "}
                        <DateTimeDisplay
                          kind="timestamp"
                          value={step.completedAt}
                        />
                      </span>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* Participants and State Snapshot cards */}
      <div className="grid gap-4 md:grid-cols-2">
        {/* Participants */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
          <h4 className="text-sm font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
            {t("Participants")}
          </h4>
          <div className="mt-3 space-y-2">
            {providerUsers.map((step) => (
              <div
                key={step.id}
                className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                <span>
                  {step.providerUser.firstName} {step.providerUser.lastName}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {step.providerUser.orgUnit}
                </span>
              </div>
            ))}
            {waitingRoles.map((step) => (
              <div
                key={step.id}
                className="flex items-center justify-between rounded-xl border border-dashed border-slate-300 bg-white px-3 py-2 text-sm text-slate-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-400"
              >
                <span className="italic">
                  {t("Waiting for {{name}}", {
                    name:
                      step.externalSubmitterEmail ??
                      step.assignedProviderUserEmail ??
                      step.role.name,
                  })}
                </span>
              </div>
            ))}
            {providerUsers.length === 0 && waitingRoles.length === 0 && (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {t("No participants yet")}
              </p>
            )}
          </div>
        </div>

        {/* State Snapshot */}
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
          <h4 className="text-sm font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
            {t("State snapshot")}
          </h4>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm text-slate-600 dark:text-slate-300">
            <div>
              <dt className="text-xs tracking-wide text-slate-400 uppercase dark:text-slate-500">
                {execution.status === "Abandoned"
                  ? t("Abandoned")
                  : execution.status === "Not started"
                    ? t("Not started")
                    : execution.finishedAt
                      ? t("Completed")
                      : t("Estimated completion")}
              </dt>
              <dd>
                {execution.finishedAt ? (
                  <DateTimeDisplay
                    kind="timestamp"
                    value={execution.finishedAt}
                  />
                ) : execution.estimatedCompletionAt ? (
                  <DateTimeDisplay
                    kind="timestamp"
                    value={execution.estimatedCompletionAt}
                    initialMode="browser-local"
                  />
                ) : (
                  t("N/A")
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs tracking-wide text-slate-400 uppercase dark:text-slate-500">
                {t("SLA target")}
              </dt>
              <dd>
                {execution.slaTargetAt ? (
                  <DateTimeDisplay
                    kind="timestamp"
                    value={execution.slaTargetAt}
                    initialMode="browser-local"
                  />
                ) : (
                  t("Not set")
                )}
              </dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  )
}

function MobileExecutionDetail({
  execution,
  onBack,
}: {
  execution: ExecutionRow
  onBack: () => void
}) {
  "use memo"
  const t = usePlatformTranslator()

  const touchStartX = useRef<number | null>(null)
  const touchStartY = useRef<number | null>(null)
  const touchCurrentX = useRef<number | null>(null)
  const touchCurrentY = useRef<number | null>(null)

  const resetSwipe = () => {
    touchStartX.current = null
    touchStartY.current = null
    touchCurrentX.current = null
    touchCurrentY.current = null
  }

  return (
    <div
      className="space-y-4"
      onTouchStart={(event) => {
        const touch = event.touches[0]
        if (!touch) return

        touchStartX.current = touch.clientX
        touchStartY.current = touch.clientY
        touchCurrentX.current = touch.clientX
        touchCurrentY.current = touch.clientY
      }}
      onTouchMove={(event) => {
        const touch = event.touches[0]
        if (!touch) return

        touchCurrentX.current = touch.clientX
        touchCurrentY.current = touch.clientY
      }}
      onTouchEnd={() => {
        if (
          touchStartX.current === null ||
          touchStartY.current === null ||
          touchCurrentX.current === null ||
          touchCurrentY.current === null
        ) {
          resetSwipe()
          return
        }

        const deltaX = touchCurrentX.current - touchStartX.current
        const deltaY = Math.abs(touchCurrentY.current - touchStartY.current)

        resetSwipe()

        if (
          deltaX > SWIPE_CLOSE_MIN_PX &&
          deltaX > deltaY * SWIPE_CLOSE_HORIZONTAL_RATIO
        ) {
          onBack()
        }
      }}
      onTouchCancel={resetSwipe}
    >
      <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-50"
        >
          <ChevronLeft className="h-4 w-4" />
          {t("Back")}
        </button>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-[0.18em] text-slate-400 uppercase dark:text-slate-500">
            {t("Execution detail")}
          </p>
          <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            {execution.processName}
            {execution.withoutWaiting && <WithoutWaitingBadge />}
          </p>
        </div>
      </div>

      <div className="animate-in slide-in-from-right-4 duration-200">
        <LiveExecutionDetail execution={execution} />
      </div>
    </div>
  )
}

function StepParticipants({ steps }: { steps: readonly ExecutionStep[] }) {
  "use memo"

  const firstParticipant = steps.find(
    (step) =>
      isExternalParticipantStep(step) ||
      (step.status === "Completed" && step.providerUser != null) ||
      ((step.status === "Waiting" || step.status === "Correction Required") &&
        step.role != null),
  )

  if (!firstParticipant) {
    return null
  }

  const isExternalParticipant = isExternalParticipantStep(firstParticipant)

  return (
    <div className="flex flex-wrap items-center gap-2">
      {isExternalParticipant ? (
        <ExternalParticipantChip
          email={firstParticipant.externalSubmitterEmail}
        />
      ) : firstParticipant.providerUser ? (
        <CompletedProviderUserChip
          firstName={firstParticipant.providerUser.firstName}
          lastName={firstParticipant.providerUser.lastName}
          orgUnit={firstParticipant.providerUser.orgUnit}
          picture={firstParticipant.providerUser.picture}
        />
      ) : firstParticipant.role ? (
        <PendingRoleChip roleName={firstParticipant.role.name} />
      ) : null}
    </div>
  )
}

function isExternalParticipantStep(step: ExecutionStep) {
  if (step.status === "Correction Required") return false

  return (
    step.submittedViaEmbeddedForm === true ||
    (step.externalSubmitterEmail != null &&
      step.externalSubmitterEmail.length > 0)
  )
}

function ExternalParticipantChip({ email }: { email: string | undefined }) {
  "use memo"
  const t = usePlatformTranslator()

  return (
    <div className="flex items-center gap-2 rounded-full border border-cyan-400/50 bg-cyan-400/10 py-1 pl-2 pr-3 text-xs text-cyan-700 dark:border-cyan-400/30 dark:bg-cyan-400/10 dark:text-cyan-200">
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-cyan-500 text-[10px] font-bold tracking-wide text-slate-950">
        {t("EXT")}
      </span>
      <div>
        <p className="font-semibold">{t("External Participant")}</p>
        <p className="text-[11px] text-cyan-800/80 dark:text-cyan-200/80">
          {email ?? t("Embedded form")}
        </p>
      </div>
    </div>
  )
}

function CompletedProviderUserChip({
  firstName,
  lastName,
  orgUnit,
  picture,
}: {
  firstName: string
  lastName: string
  orgUnit: string
  picture?: string
}) {
  "use memo"

  const initials = `${firstName.charAt(0)}${lastName.charAt(0)}`.toUpperCase()
  return (
    <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 py-1 pl-2 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800/60">
      {picture ? (
        <Image
          src={picture}
          alt={`${firstName} ${lastName}`}
          width={28}
          height={28}
          className="h-7 w-7 rounded-full"
        />
      ) : (
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-600 text-[11px] font-semibold text-white">
          {initials}
        </span>
      )}
      <div>
        <p className="font-semibold text-slate-700 dark:text-slate-200">
          {firstName}
          <br />
          {lastName}
        </p>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          {orgUnit}
        </p>
      </div>
    </div>
  )
}

function PendingRoleChip({ roleName }: { roleName: string }) {
  "use memo"

  return (
    <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 py-1 pl-2 pr-3 text-xs dark:border-slate-700 dark:bg-slate-800/60">
      <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-blue-500 text-[11px] font-semibold text-blue-500">
        ?
      </span>
      <div>
        <p className="font-semibold text-slate-700 dark:text-slate-200">
          {roleName}
        </p>
      </div>
    </div>
  )
}

export function ExecutionsPageContent({
  initialSelectedExecutionId = null,
  onMobileBack,
}: {
  initialSelectedExecutionId?: string | null
  onMobileBack?: () => void
}) {
  "use memo"

  const { collectionPromise } = useExecutionCollection()

  return (
    <div className="flex-1 overflow-y-auto">
      <Suspense fallback={<ExecutionsSkeleton />}>
        <ExecutionsPageInner
          collectionPromise={collectionPromise}
          initialSelectedExecutionId={initialSelectedExecutionId}
          {...(onMobileBack ? { onMobileBack } : {})}
        />
      </Suspense>
    </div>
  )
}

export default function ExecutionsPage() {
  return <ExecutionsPageContent />
}

function EmptyState({
  title,
  description,
}: {
  title: string
  description: string
}) {
  "use memo"
  const t = usePlatformTranslator()

  return (
    <div className="col-span-full flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300 bg-white/60 p-12 text-center dark:border-slate-700 dark:bg-slate-900/40">
      <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {title}
      </h3>
      <p className="mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">
        {description}
      </p>
      <Link
        href="/processes"
        className="mt-5 rounded-full bg-blue-600 px-5 py-2 text-sm font-semibold text-white shadow hover:bg-blue-500"
      >
        {t("Browse processes")}
      </Link>
    </div>
  )
}
