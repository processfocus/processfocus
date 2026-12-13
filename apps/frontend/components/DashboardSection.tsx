import type { TFunction } from "i18next"
import Link from "next/link"
import { DateTimeDisplay } from "@pf/shadcn-components/date-time-display"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { cn } from "@/lib/utils"

/** Type guard to check if a value is a non-empty string */
const isNonEmptyString = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.length > 0

export interface RoleLoadItem {
  role: string
  count: number
}

export interface TrendPoint {
  label: string
  completed: number
  failed: number
  slaBreachRate: number
}

export interface SlaBucket {
  label: string
  percentage: number
  tone: "good" | "warn" | "bad"
}

/** Shape of live execution data from RxDB */
interface LiveExecution {
  id: string
  processName: string
  executionSubtitle?: string | null | undefined
  status: string
  durationMs: number | null | undefined
  finishedAt: string | null | undefined
  slaTargetAt: string | null | undefined
}

export interface DashboardMetrics {
  activeExecutions: number
  pausedExecutions: number
  completedExecutions: number
  failedExecutions: number
  totalExecutions: number
  slaCompliance: number
  slaBreaches: number
  slaTrackedExecutions: number // Running executions with SLA configured
  avgCycleTimeHours: number
  activeTasks: number
  correctionTasks: number
  overdueTasks: number
  draftTasks: number
  upcomingTasks: number
  highPriorityTasks: number
  processesRequiringForm: number
  immediateProcesses: number
  favoriteProcesses: number
}

const executionStatusTheme = {
  Running:
    "bg-sky-100 text-sky-700 border border-sky-200 dark:bg-sky-500/10 dark:text-sky-300 dark:border-sky-500/30",
  Paused:
    "bg-amber-100 text-amber-700 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30",
  Completed:
    "bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30",
  Failed:
    "bg-rose-100 text-rose-700 border border-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30",
  Abandoned:
    "bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-500/10 dark:text-slate-300 dark:border-slate-500/30",
}

export function DashboardSection({
  metrics,
  trend,
  sla,
  roleLoad,
  liveRecentExecutions,
}: {
  metrics: DashboardMetrics
  trend: TrendPoint[]
  sla: SlaBucket[]
  roleLoad: RoleLoadItem[]
  liveRecentExecutions?: LiveExecution[]
}) {
  const t = usePlatformTranslator()
  const latest = trend[trend.length - 1]
  const previous = trend.length > 1 ? trend[trend.length - 2] : undefined
  const completionDelta =
    previous && latest ? latest.completed - previous.completed : 0
  const completionTone: "positive" | "negative" | "neutral" =
    previous && latest
      ? completionDelta >= 0
        ? "positive"
        : "negative"
      : "neutral"
  const slaDelta =
    previous && latest
      ? Math.round(previous.slaBreachRate - latest.slaBreachRate)
      : 0
  const slaTone: "positive" | "negative" | "neutral" =
    previous && latest ? (slaDelta >= 0 ? "positive" : "negative") : "neutral"
  const openTasks =
    metrics.activeTasks + metrics.correctionTasks + metrics.overdueTasks
  const totalTasks =
    metrics.activeTasks +
    metrics.correctionTasks +
    metrics.overdueTasks +
    metrics.draftTasks +
    metrics.upcomingTasks

  return (
    <section className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          title={t("Weekly completions")}
          value={latest ? String(latest.completed) : "0"}
          helper={
            latest
              ? t("Failed {{failed}}", { failed: latest.failed })
              : undefined
          }
          delta={previous && latest ? completionDelta : undefined}
          deltaLabel={t("vs prev week")}
          tone={completionTone}
        />
        <KpiCard
          title={t("SLA compliance")}
          value={`${metrics.slaCompliance}%`}
          helper={t("Breaches {{breaches}} of {{total}}", {
            breaches: metrics.slaBreaches,
            total: metrics.totalExecutions,
          })}
          delta={previous && latest ? slaDelta : undefined}
          deltaLabel={t("pts vs prev week")}
          tone={slaTone}
        />
        <KpiCard
          title={t("In progress executions")}
          value={String(metrics.activeExecutions + metrics.pausedExecutions)}
          helper={t("Active {{active}} • Paused {{paused}}", {
            active: metrics.activeExecutions,
            paused: metrics.pausedExecutions,
          })}
        />
        <KpiCard
          title={t("Open tasks")}
          value={String(openTasks)}
          helper={t("High priority {{high}}", {
            high: metrics.highPriorityTasks,
          })}
          meta={t(
            "Corrections {{corrections}} • Overdue {{overdue}} • Drafts {{drafts}}",
            {
              corrections: metrics.correctionTasks,
              overdue: metrics.overdueTasks,
              drafts: metrics.draftTasks,
            },
          )}
        />
      </div>
      <div className="grid gap-6 xl:grid-cols-[2fr_1fr]">
        <ThroughputPanel
          data={trend}
          avgCycleTimeHours={metrics.avgCycleTimeHours}
        />
        <div className="space-y-6">
          <SlaHealthCard
            sla={sla}
            compliance={metrics.slaCompliance}
            breaches={metrics.slaBreaches}
            totalExecutions={metrics.slaTrackedExecutions}
          />
          <RoleLoadCard roleLoad={roleLoad} totalTasks={totalTasks} />
        </div>
      </div>
      {liveRecentExecutions && liveRecentExecutions.length > 0 && (
        <LiveRecentExecutionsTable executions={liveRecentExecutions} />
      )}
    </section>
  )
}

function KpiCard({
  title,
  value,
  helper,
  meta,
  delta,
  deltaLabel,
  tone = "neutral",
}: {
  title: string
  value: string
  helper?: string | undefined
  meta?: string | undefined
  delta?: number | undefined
  deltaLabel?: string | undefined
  tone?: "positive" | "negative" | "neutral" | undefined
}) {
  const toneText =
    tone === "positive"
      ? "text-emerald-600 dark:text-emerald-300"
      : tone === "negative"
        ? "text-rose-600 dark:text-rose-300"
        : "text-slate-500 dark:text-slate-400"
  const arrow =
    delta === undefined ? "" : delta > 0 ? "▲" : delta < 0 ? "▼" : "▬"
  const magnitude = delta === undefined ? "" : String(Math.abs(delta))
  const deltaText =
    delta === undefined || !deltaLabel
      ? ""
      : `${arrow} ${magnitude} ${deltaLabel}`.trim()

  return (
    <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900/70">
      <div>
        <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">
          {title}
        </p>
        <p className="mt-2 text-3xl font-semibold text-slate-900 dark:text-slate-50">
          {value}
        </p>
        {helper && (
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {helper}
          </p>
        )}
        {meta && (
          <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">
            {meta}
          </p>
        )}
      </div>
      {delta !== undefined && deltaLabel && (
        <p className={cn("mt-4 text-xs font-semibold", toneText)}>
          {deltaText}
        </p>
      )}
    </div>
  )
}

function ThroughputPanel({
  data,
  avgCycleTimeHours,
}: {
  data: TrendPoint[]
  avgCycleTimeHours: number
}) {
  const t = usePlatformTranslator()
  const maxTotal = Math.max(
    ...data.map((point) => point.completed + point.failed),
    1,
  )
  const latestBreach = data[data.length - 1]?.slaBreachRate ?? 0
  const previousBreach =
    data.length > 1 ? (data[data.length - 2]?.slaBreachRate ?? null) : null
  const breachDelta =
    previousBreach === null ? null : latestBreach - previousBreach
  const breachTone =
    breachDelta === null
      ? "text-slate-500 dark:text-slate-400"
      : breachDelta <= 0
        ? "text-emerald-600 dark:text-emerald-300"
        : "text-rose-600 dark:text-rose-300"
  const cycleTimeDisplay =
    avgCycleTimeHours === 0
      ? "—"
      : t("{{days}}d", { days: Math.round((avgCycleTimeHours / 24) * 10) / 10 })

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {t("Throughput")}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t("Weekly completions with failure overlay")}
          </p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-300">
          {t("Avg cycle time")}
          <span className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {cycleTimeDisplay}
          </span>
        </span>
      </div>
      <div className="mt-4 flex h-48 items-end gap-4">
        {data.length === 0 ? (
          <div className="flex h-full w-full items-center justify-center rounded-xl border border-dashed border-slate-300 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {t("No throughput data yet")}
          </div>
        ) : (
          data.map((point) => {
            const total = point.completed + point.failed
            const completedHeight =
              total === 0 ? 0 : (point.completed / maxTotal) * 100
            const failedHeight =
              total === 0 ? 0 : (point.failed / maxTotal) * 100
            return (
              <div
                key={point.label}
                className="flex flex-1 flex-col items-center gap-2 text-xs"
              >
                <div className="flex h-36 w-full flex-col-reverse overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-800/60">
                  <div
                    role="img"
                    className="bg-blue-500"
                    style={{
                      height: `${Math.max(completedHeight, point.completed > 0 ? 6 : 0)}%`,
                    }}
                    aria-label={t("{{completed}} completed", {
                      completed: point.completed,
                    })}
                  />
                  <div
                    role="img"
                    className="bg-rose-400"
                    style={{
                      height: `${Math.max(failedHeight, point.failed > 0 ? 4 : 0)}%`,
                    }}
                    aria-label={t("{{failed}} failed", {
                      failed: point.failed,
                    })}
                  />
                </div>
                <span className="font-semibold text-slate-600 dark:text-slate-300">
                  {point.label}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {t("{{completed}} done", { completed: point.completed })}
                </span>
              </div>
            )
          })
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-blue-500" />
          {t("Completed")}
        </div>
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-rose-400" />
          {t("Failed")}
        </div>
        <div className={cn("font-semibold", breachTone)}>
          {t("Breach rate {{rate}}%", { rate: latestBreach })}
          {breachDelta !== null && (
            <span className="ml-1">
              {breachDelta === 0 ? "▬" : breachDelta < 0 ? "▼" : "▲"}{" "}
              {t("{{points}} pts", { points: Math.abs(breachDelta) })}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function SlaHealthCard({
  sla,
  compliance,
  breaches,
  totalExecutions,
}: {
  sla: SlaBucket[]
  compliance: number
  breaches: number
  totalExecutions: number
}) {
  const t = usePlatformTranslator()
  const toneClasses = {
    good: "bg-emerald-500",
    warn: "bg-amber-400",
    bad: "bg-rose-500",
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
      <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {t("SLA health")}
      </h3>
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {t("Distribution of current executions")}
      </p>
      <div className="mt-4 h-3 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        {sla.map((bucket) => (
          <div
            key={bucket.label}
            className={cn("h-full", toneClasses[bucket.tone])}
            style={{ width: `${bucket.percentage}%` }}
          />
        ))}
      </div>
      <ul className="mt-4 space-y-2 text-sm text-slate-600 dark:text-slate-300">
        {sla.map((bucket) => (
          <li key={bucket.label} className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  "h-2.5 w-2.5 rounded-full",
                  toneClasses[bucket.tone],
                )}
              />
              {bucket.label}
            </span>
            <span>{bucket.percentage}%</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
        {t(
          "Compliance {{compliance}}% • {{breaches}} of {{count}} execution breached SLA.",
          {
            count: totalExecutions,
            compliance,
            breaches,
            defaultValue_one:
              "Compliance {{compliance}}% • {{breaches}} of {{count}} execution breached SLA.",
            defaultValue_other:
              "Compliance {{compliance}}% • {{breaches}} of {{count}} executions breached SLA.",
          },
        )}
      </p>
    </div>
  )
}

function RoleLoadCard({
  roleLoad,
  totalTasks,
}: {
  roleLoad: RoleLoadItem[]
  totalTasks: number
}) {
  const t = usePlatformTranslator()
  const displayed = roleLoad.slice(0, 5)
  const maxCount = displayed.reduce((max, item) => Math.max(max, item.count), 1)

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
      <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {t("Workload by role")}
      </h3>
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {t("Top contributors across open work")}
      </p>
      <ul className="mt-4 space-y-3">
        {displayed.length === 0 ? (
          <li className="text-sm text-slate-500 dark:text-slate-400">
            {t("No tasks assigned yet.")}
          </li>
        ) : (
          displayed.map((item) => (
            <li key={item.role} className="space-y-2">
              <div className="flex items-center justify-between text-sm text-slate-600 dark:text-slate-300">
                <span>{item.role}</span>
                <span>
                  {t("{{count}} task", {
                    count: item.count,
                    defaultValue_one: "{{count}} task",
                    defaultValue_other: "{{count}} tasks",
                  })}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800">
                <div
                  className="h-2 rounded-full bg-blue-500"
                  style={{ width: `${(item.count / maxCount) * 100}%` }}
                />
              </div>
            </li>
          ))
        )}
      </ul>
      <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
        {roleLoad.length === 1
          ? t("Tracking {{count}} task across 1 role.", {
              count: totalTasks,
              defaultValue_one: "Tracking {{count}} task across 1 role.",
              defaultValue_other: "Tracking {{count}} tasks across 1 role.",
            })
          : t("Tracking {{count}} task across {{roles}} roles.", {
              count: totalTasks,
              roles: roleLoad.length,
              defaultValue_one:
                "Tracking {{count}} task across {{roles}} roles.",
              defaultValue_other:
                "Tracking {{count}} tasks across {{roles}} roles.",
            })}
      </p>
    </div>
  )
}

function formatLiveCycleTime(
  t: TFunction,
  durationMs: number | null | undefined,
): string {
  if (
    durationMs === null ||
    durationMs === undefined ||
    Number.isNaN(durationMs)
  )
    return "—"
  const hours = Math.round(durationMs / (1000 * 60 * 60))
  if (hours < 24) return t("{{hours}}h", { hours })
  const days = Math.round((hours / 24) * 10) / 10
  return t("{{days}}d", { days })
}

function LiveRecentExecutionsTable({
  executions,
}: {
  executions: LiveExecution[]
}) {
  const t = usePlatformTranslator()
  const statusLabels: Record<string, string> = {
    Running: t("Running"),
    Paused: t("Paused"),
    Completed: t("Completed"),
    Failed: t("Failed"),
    Abandoned: t("Abandoned"),
  }
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900/70">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {t("Recent outcomes")}
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {t("Latest finished executions from RxDB")}
          </p>
        </div>
        <Link
          href="/executions"
          className="rounded-full border border-slate-200 px-3 py-1 text-sm text-slate-600 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:text-slate-200"
        >
          {t("View all")}
        </Link>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="min-w-full border-separate border-spacing-y-2 text-sm">
          <thead>
            <tr className="text-left text-xs tracking-wide text-slate-400 uppercase dark:text-slate-500">
              <th className="px-3 py-2">{t("Process")}</th>
              <th className="px-3 py-2">{t("Status")}</th>
              <th className="px-3 py-2">{t("Cycle time")}</th>
              <th className="px-3 py-2">{t("SLA")}</th>
              <th className="px-3 py-2">{t("Finished")}</th>
            </tr>
          </thead>
          <tbody>
            {executions.length === 0 ? (
              <tr>
                <td
                  colSpan={5}
                  className="px-3 py-6 text-center text-sm text-slate-500 dark:text-slate-400"
                >
                  {t("No recent executions yet.")}
                </td>
              </tr>
            ) : (
              executions.map((exec) => (
                <tr
                  key={exec.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/50 text-slate-600 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-300"
                >
                  <td className="rounded-l-xl px-3 py-3">
                    <Link
                      href={`/executions/${encodeURIComponent(exec.id)}`}
                      prefetch={false}
                      aria-describedby={`outcome-subtitle-${exec.id}`}
                      className="rounded-sm font-semibold text-slate-900 no-underline hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 dark:text-slate-100 dark:hover:text-blue-300"
                    >
                      {exec.processName}
                    </Link>
                    <div
                      id={`outcome-subtitle-${exec.id}`}
                      className="text-xs text-slate-500 dark:text-slate-400"
                    >
                      {exec.executionSubtitle?.trim() || exec.id}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold",
                        executionStatusTheme[
                          exec.status as keyof typeof executionStatusTheme
                        ] ?? executionStatusTheme.Completed,
                      )}
                    >
                      {statusLabels[exec.status] ?? exec.status}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    {formatLiveCycleTime(t, exec.durationMs)}
                  </td>
                  <td className="px-3 py-3">
                    {(() => {
                      // Need both SLA target and finish time to determine breach status
                      if (
                        !isNonEmptyString(exec.slaTargetAt) ||
                        !isNonEmptyString(exec.finishedAt)
                      ) {
                        return (
                          <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                            {t("N/A")}
                          </span>
                        )
                      }
                      const finishedMs = new Date(exec.finishedAt).getTime()
                      const targetMs = new Date(exec.slaTargetAt).getTime()
                      // Validate both dates parsed correctly
                      if (Number.isNaN(finishedMs) || Number.isNaN(targetMs)) {
                        return (
                          <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                            {t("N/A")}
                          </span>
                        )
                      }
                      const breached = finishedMs > targetMs
                      return (
                        <span
                          className={cn(
                            "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold",
                            breached
                              ? "bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300"
                              : "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300",
                          )}
                        >
                          {breached ? t("Breached") : t("On track")}
                        </span>
                      )
                    })()}
                  </td>
                  <td className="rounded-r-xl px-3 py-3">
                    <div className="text-sm text-slate-600 dark:text-slate-300">
                      {exec.finishedAt ? (
                        <DateTimeDisplay
                          kind="timestamp"
                          value={exec.finishedAt}
                        />
                      ) : (
                        t("Not finished")
                      )}
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
