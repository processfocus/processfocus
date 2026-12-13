"use client"

import type { Collection } from "@tanstack/db"
import { useLiveQuery } from "@tanstack/react-db"
import DOMPurify from "dompurify"
import Link from "next/link"
import { type ReactNode, Suspense, use, useState } from "react"
import { deepEqual } from "rxdb/plugins/utils"
import type { TaskPriority } from "@pf/rxdb-collections"
import { Button, DateTimeDisplay } from "@pf/shadcn-components"
import {
  type MobileTodoListItem,
  createMobileTodoList,
  statusLabel,
} from "./lib/mobile-todo-list"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import {
  TodoCollectionProvider,
  type TodoDocType,
  useTodoCollection,
} from "@/lib/collections/todo-collection-provider"
import { type TaskStatus, todoStatusSortOrder } from "@/lib/todo-types"
import {
  computeTodoStatus,
  isDueWithin24Hours,
  useOverdueRefresh,
} from "@/lib/todo-utils"
import { toUrlPath } from "@/lib/utils"

const statusOptions = ["Active", "Overdue"] as const

const priorityOptions: TaskPriority[] = ["High", "Medium", "Low"]

const sortOptions = [
  "Due date",
  "Priority",
  "Date created",
  "Alphabetical",
] as const

type TaskSortKey = (typeof sortOptions)[number]

function cn(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ")
}

const statusTheme: Record<TaskStatus, { badge: string; card: string }> = {
  Active: {
    badge:
      "bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/30",
    card: "border-emerald-100 dark:border-emerald-500/20",
  },
  Upcoming: {
    badge:
      "bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-700/40 dark:text-slate-300 dark:border-slate-600/60",
    card: "border-dashed border-slate-200 dark:border-slate-700",
  },
  Draft: {
    badge:
      "bg-indigo-100 text-indigo-700 border border-indigo-200 dark:bg-indigo-500/10 dark:text-indigo-300 dark:border-indigo-500/30",
    card: "border-indigo-100 dark:border-indigo-500/20",
  },
  Overdue: {
    badge:
      "bg-rose-100 text-rose-700 border border-rose-200 dark:bg-rose-500/10 dark:text-rose-300 dark:border-rose-500/30",
    card: "border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-900/20",
  },
  "Correction Required": {
    badge:
      "bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/30",
    card: "border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-900/20",
  },
  Completed: {
    badge:
      "bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-700/40 dark:text-slate-300 dark:border-slate-600/60",
    card: "border-slate-200 dark:border-slate-700 opacity-80",
  },
}

const priorityTheme: Record<TaskPriority, string> = {
  High: "bg-rose-500",
  Medium: "bg-amber-400",
  Low: "bg-slate-400",
}

function priorityLabel(
  t: ReturnType<typeof usePlatformTranslator>,
  priority: TaskPriority,
) {
  return { High: t("High"), Medium: t("Medium"), Low: t("Low") }[priority]
}

export default function ToDosPage() {
  return (
    <TodoCollectionProvider>
      <div className="flex-1 overflow-y-auto">
        <RealTodosSection />
      </div>
    </TodoCollectionProvider>
  )
}

function OverviewCard({
  title,
  value,
  subtext,
  accent,
}: {
  title: string
  value: string
  subtext: string
  accent: string
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900/70">
      <div className="flex items-center justify-between px-5 pt-5">
        <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">
          {title}
        </p>
        <span className={cn("h-2 w-12 rounded-full", accent)} />
      </div>
      <div className="px-5 pb-5">
        <p className="text-3xl font-semibold text-slate-900 dark:text-slate-50">
          {value}
        </p>
        <p className="text-sm text-slate-500 dark:text-slate-400">{subtext}</p>
      </div>
    </div>
  )
}

function FilterGroup({
  label,
  children,
  onClear,
}: {
  label: string
  children: ReactNode
  onClear?: (() => void) | undefined
}) {
  const t = usePlatformTranslator()
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-500 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
      <span className="text-xs tracking-wide text-slate-400 uppercase dark:text-slate-500">
        {label}
      </span>
      {children}
      {onClear && (
        <button
          type="button"
          onClick={onClear}
          className="text-xs font-semibold text-blue-500 hover:text-blue-600"
        >
          {t("Clear")}
        </button>
      )}
    </div>
  )
}

function Chip({
  label,
  active,
  onClick,
  icon,
}: {
  label: string
  active?: boolean
  onClick: () => void
  icon?: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm transition",
        active
          ? "border-blue-500 bg-blue-500/10 text-blue-600 dark:border-blue-400 dark:bg-blue-500/10 dark:text-blue-200"
          : "border-transparent text-slate-600 hover:border-slate-200 hover:bg-slate-100 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:bg-slate-800",
      )}
    >
      {icon}
      {label}
    </button>
  )
}

function EmptyState({
  title,
  description,
  action,
}: {
  title: string
  description: string
  action?: { label: string; href: string }
}) {
  return (
    <div className="col-span-full flex flex-col items-center justify-center rounded-3xl border border-dashed border-slate-300 bg-white/60 p-12 text-center dark:border-slate-700 dark:bg-slate-900/40">
      <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {title}
      </h3>
      <p className="mt-2 max-w-md text-sm text-slate-500 dark:text-slate-400">
        {description}
      </p>
      {action && (
        <Link
          href={action.href}
          className="mt-5 rounded-full bg-blue-600 px-5 py-2 text-sm font-semibold text-white shadow hover:bg-blue-500"
        >
          {action.label}
        </Link>
      )}
    </div>
  )
}

// ============================================================================
// Real Todos Section (using RxDB collection)
// ============================================================================

function RealTodosLoadingState() {
  const t = usePlatformTranslator()
  return (
    <section aria-label={t("Loading to-dos")} className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
        <div className="flex items-center gap-3">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
          <span className="text-sm text-slate-500 dark:text-slate-400">
            {t("Loading todos...")}
          </span>
        </div>
      </div>
    </section>
  )
}

function RealTodosSectionInner({
  collectionPromise,
}: {
  collectionPromise: Promise<Collection<TodoDocType, string>>
}) {
  "use memo"
  const t = usePlatformTranslator()
  const sortLabels = {
    "Due date": t("Due date"),
    Priority: t("Priority"),
    "Date created": t("Date created"),
    Alphabetical: t("Alphabetical"),
  }

  const todosCollection = use(collectionPromise)

  const { initialSync, retryInitialSync } = useTodoCollection()
  const todosQuery = useLiveQuery({
    query: (q) => q.from({ todo: todosCollection }),
  })
  const todos = todosQuery.data ?? []
  // As in Processes, provider completion covers adapter commits, while the
  // consumer must also wait for its live query to incorporate those commits.
  const queryIsCurrent =
    todosQuery.isReady &&
    todos.length === todosCollection.size &&
    todos.every((todo) => deepEqual(todo, todosCollection.get(todo.id)))
  const canShowEmpty = initialSync.status === "complete" && queryIsCurrent

  const [density, setDensity] = useState<"comfortable" | "compact">(
    "comfortable",
  )
  const [statusFilter, setStatusFilter] = useState<TaskStatus[]>([])
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority[]>([])
  const [sortKey, setSortKey] = useState<TaskSortKey>("Due date")

  // Single pass: compute status counts, due-within-24h count, filter todos, and collect dueTimes
  const counts = {
    Active: 0,
    Overdue: 0,
    Upcoming: 0,
  }
  let dueWithin24HoursCount = 0
  const filteredTodos: typeof todos = []
  const dueTimes: (string | null | undefined)[] = []

  for (const todo of todos) {
    const status = computeTodoStatus(todo.dueAt, todo.status)
    const queueStatus = status === "Correction Required" ? "Active" : status
    if (
      queueStatus === "Active" ||
      queueStatus === "Overdue" ||
      queueStatus === "Upcoming"
    ) {
      counts[queueStatus]++
    }
    dueTimes.push(todo.dueAt)

    if (queueStatus === "Active" && isDueWithin24Hours(todo.dueAt)) {
      dueWithin24HoursCount++
    }

    const statusMatch =
      statusFilter.length === 0 || statusFilter.includes(queueStatus)
    const priorityMatch =
      priorityFilter.length === 0 || priorityFilter.includes(todo.priority)

    if (statusMatch && priorityMatch) {
      filteredTodos.push(todo)
    }
  }

  useOverdueRefresh(dueTimes)

  const sortedTodos = [...filteredTodos]
  if (sortKey === "Priority") {
    const rank: Record<TaskPriority, number> = { High: 0, Medium: 1, Low: 2 }
    sortedTodos.sort((a, b) => rank[a.priority] - rank[b.priority])
  } else if (sortKey === "Alphabetical") {
    sortedTodos.sort((a, b) => a.stepName.localeCompare(b.stepName))
  } else if (sortKey === "Due date") {
    sortedTodos.sort(
      (a, b) =>
        todoStatusSortOrder[computeTodoStatus(a.dueAt, a.status)] -
        todoStatusSortOrder[computeTodoStatus(b.dueAt, b.status)],
    )
  }

  // The mobile queue has its own ordering and does not use desktop filters.
  const mobileTodoList = createMobileTodoList(t, todos)

  function applyUrgentFilter() {
    setStatusFilter(["Active", "Overdue"])
    setPriorityFilter(["High"])
  }

  function toggleStatusFilter(status: TaskStatus) {
    setStatusFilter((previous) =>
      previous.includes(status)
        ? previous.filter((item) => item !== status)
        : [...previous, status],
    )
  }

  function togglePriorityFilter(priority: TaskPriority) {
    setPriorityFilter((previous) =>
      previous.includes(priority)
        ? previous.filter((item) => item !== priority)
        : [...previous, priority],
    )
  }

  function clearStatusOnly() {
    setStatusFilter([])
  }

  function clearPriorityOnly() {
    setPriorityFilter([])
  }

  function clearAllFilters() {
    clearStatusOnly()
    clearPriorityOnly()
  }

  const syncError =
    initialSync.status === "error" ? (
      <div role="alert" className="rounded-2xl border border-amber-300 p-4">
        <p>
          {t(
            "To-dos could not finish loading. Check your connection and retry.",
          )}
        </p>
        <Button onClick={retryInitialSync} className="mt-2">
          {t("Retry loading to-dos")}
        </Button>
      </div>
    ) : null

  if (todos.length === 0 && syncError) return syncError
  if (todos.length === 0 && !canShowEmpty) return <RealTodosLoadingState />

  const noWork = (
    <EmptyState
      title={t("No to-dos yet")}
      description={t("Check back here when new work reaches your queue.")}
      action={{ label: t("Browse processes"), href: "/processes" }}
    />
  )

  const {
    Active: activeCount,
    Overdue: overdueCount,
    Upcoming: upcomingCount,
  } = counts

  return (
    <section className="space-y-6">
      {syncError}
      {!syncError && !canShowEmpty && (
        <p role="status" className="text-sm text-slate-500">
          {t("Loading todos...")}
        </p>
      )}
      {/* Overview cards */}
      <div className="hidden gap-4 md:grid md:grid-cols-3">
        <OverviewCard
          title={t("Active tasks")}
          value={activeCount.toString()}
          subtext={t("Due within 24 hours: {{total}}", {
            total: dueWithin24HoursCount,
          })}
          accent="bg-sky-500"
        />
        <OverviewCard
          title={t("Overdue")}
          value={overdueCount.toString()}
          subtext={t("Requires attention")}
          accent="bg-rose-500"
        />
        <OverviewCard
          title={t("Upcoming")}
          value={upcomingCount.toString()}
          subtext={t("Scheduled tasks")}
          accent="bg-amber-500"
        />
      </div>

      <div className="space-y-4 md:hidden">
        {mobileTodoList.length === 0
          ? canShowEmpty
            ? noWork
            : null
          : mobileTodoList.map((todo) => (
              <MobileTodoRow key={todo.id} todo={todo} />
            ))}
      </div>

      {/* Filter row and todo cards */}
      <div className="hidden flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/60 md:flex">
        <div className="flex flex-wrap gap-3">
          <FilterGroup
            label={t("Status")}
            onClear={statusFilter.length > 0 ? clearStatusOnly : undefined}
          >
            {statusOptions.map((status) => (
              <Chip
                key={status}
                label={statusLabel(t, status)}
                active={statusFilter.includes(status)}
                onClick={() => toggleStatusFilter(status)}
              />
            ))}
            <Chip label={t("Urgent")} onClick={applyUrgentFilter} />
          </FilterGroup>
          <FilterGroup
            label={t("Priority")}
            onClear={priorityFilter.length > 0 ? clearPriorityOnly : undefined}
          >
            {priorityOptions.map((priority) => (
              <Chip
                key={priority}
                label={priorityLabel(t, priority)}
                active={priorityFilter.includes(priority)}
                icon={
                  <span
                    className={cn(
                      "h-2.5 w-2.5 rounded-full",
                      priorityTheme[priority],
                    )}
                  />
                }
                onClick={() => togglePriorityFilter(priority)}
              />
            ))}
          </FilterGroup>
          <div className="ml-auto flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-900">
                <label
                  htmlFor="real-sort-select"
                  className="text-xs tracking-wide text-slate-400 uppercase"
                >
                  {t("Sort")}
                </label>
                <select
                  id="real-sort-select"
                  value={sortKey}
                  onChange={(event) =>
                    setSortKey(event.target.value as TaskSortKey)
                  }
                  className="bg-transparent text-sm font-medium text-slate-700 outline-none dark:text-slate-200"
                >
                  {sortOptions.map((option) => (
                    <option key={option} value={option}>
                      {sortLabels[option]}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="rounded-full"
                onClick={() =>
                  setDensity((current) =>
                    current === "comfortable" ? "compact" : "comfortable",
                  )
                }
              >
                {density === "comfortable"
                  ? t("Density: Comfortable")
                  : t("Density: Compact")}
              </Button>
            </div>
            {(statusFilter.length > 0 || priorityFilter.length > 0) && (
              <button
                type="button"
                onClick={clearAllFilters}
                className="rounded-full border border-slate-200 px-3 py-1.5 text-sm text-slate-500 hover:border-slate-300 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400 dark:hover:border-slate-600 dark:hover:text-slate-200"
              >
                {t("Clear filters")}
              </button>
            )}
          </div>
        </div>

        {/* Todo cards grid */}
        <div
          className={cn(
            "grid gap-4",
            density === "compact"
              ? "md:grid-cols-2 xl:grid-cols-3"
              : "md:grid-cols-2 xl:grid-cols-2",
          )}
        >
          {sortedTodos.length === 0 ? (
            canShowEmpty ? (
              todos.length === 0 ? (
                noWork
              ) : (
                <EmptyState
                  title={t("No todos match these filters")}
                  description={t(
                    "Try expanding your filters or check the Processes catalog to kick off new work.",
                  )}
                />
              )
            ) : null
          ) : (
            sortedTodos.map((todo) => (
              <TodoCard key={todo.id} todo={todo} density={density} />
            ))
          )}
        </div>
      </div>
    </section>
  )
}

function RealTodosSection() {
  const { collectionPromise } = useTodoCollection()

  return (
    <Suspense fallback={<RealTodosLoadingState />}>
      <RealTodosSectionInner collectionPromise={collectionPromise} />
    </Suspense>
  )
}

function MobileTodoRow({ todo }: { todo: MobileTodoListItem }) {
  const t = usePlatformTranslator()
  const action = todo.actionLabel
  const isOverdue = todo.status === "Overdue"
  const dueMode = isOverdue ? "relative" : "browser-local"

  return (
    <article
      className={cn(
        "relative overflow-hidden rounded-2xl border bg-white p-4 shadow-sm dark:bg-slate-900/70",
        statusTheme[todo.status]?.card ??
          "border-slate-200 dark:border-slate-700",
      )}
    >
      {todo.href && (
        <Link
          href={todo.href}
          prefetch={false}
          aria-hidden="true"
          tabIndex={-1}
          data-testid={`mobile-todo-row-link-${todo.id}`}
          className="absolute inset-0 rounded-2xl"
        />
      )}
      <div className="relative z-10 space-y-3">
        <div className="space-y-1">
          <p className="text-xs font-semibold tracking-wide text-slate-400 uppercase dark:text-slate-500">
            {todo.processName}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-300">
              {t("Assigned")}{" "}
              <DateTimeDisplay kind="timestamp" value={todo.assignedAt} />
            </span>
            {todo.dueAt && (
              <span
                className={cn(
                  "inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
                  isOverdue
                    ? "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
                )}
              >
                <span>{isOverdue ? t("Overdue") : t("Due")}</span>
                <DateTimeDisplay
                  key={dueMode}
                  kind="timestamp"
                  value={todo.dueAt}
                  initialMode={dueMode}
                />
              </span>
            )}
          </div>
          <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {todo.title}
          </h3>
          {!todo.dueAt && (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {todo.cue}
            </p>
          )}
        </div>
        {todo.summary.length > 0 && (
          <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-slate-100 pt-3 text-sm dark:border-slate-800">
            {todo.summary.map((item) => (
              <div
                key={`${item.label}-${item.value}`}
                className="flex min-w-0 max-w-full flex-wrap items-center gap-x-1.5"
              >
                <span className="shrink-0 text-slate-400">{item.label}:</span>
                <span
                  className="min-w-0 break-words text-slate-700 dark:text-slate-300"
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized with DOMPurify
                  dangerouslySetInnerHTML={{
                    __html: DOMPurify.sanitize(item.value),
                  }}
                />
              </div>
            ))}
          </div>
        )}
        <div className="flex justify-end">
          {todo.href ? (
            <Link
              href={todo.href}
              prefetch={false}
              aria-label={t("{{action}} {{title}}", {
                action,
                title: todo.title,
                interpolation: { escapeValue: false },
              })}
              className="rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow hover:bg-blue-500"
            >
              {action}
            </Link>
          ) : (
            <div className="flex flex-col items-end gap-1">
              <button
                type="button"
                disabled
                className="rounded-full bg-slate-200 px-4 py-2 text-sm font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400"
              >
                {action}
              </button>
              {todo.status === "Correction Required" && (
                <p className="max-w-48 text-right text-xs text-amber-700 dark:text-amber-300">
                  {t("Correct the recipient email and send a new invitation.")}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  )
}

function TodoCard({
  todo,
  density = "comfortable",
}: {
  todo: TodoDocType
  density?: "comfortable" | "compact"
}) {
  const t = usePlatformTranslator()
  const effectiveStatus = computeTodoStatus(todo.dueAt, todo.status)
  const isOverdue = effectiveStatus === "Overdue"
  const dueMode = isOverdue ? "relative" : "browser-local"
  const priority = todo.priority
  // Active is implicit, and Overdue is conveyed by the due badge.
  const showStatusBadge = effectiveStatus !== "Active" && !isOverdue
  const correctionHelpId = `${todo.id}-correction-pending-help`

  return (
    <article
      className={cn(
        "flex flex-col gap-1 rounded-2xl border bg-white shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:bg-slate-900/70",
        statusTheme[effectiveStatus]?.card ??
          "border-slate-200 dark:border-slate-700",
        density === "compact" ? "p-3 sm:p-3" : "p-5 sm:p-5",
      )}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="space-y-2">
          <p className="text-xs font-semibold tracking-wide text-slate-400 uppercase dark:text-slate-500">
            {todo.processName}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-300">
              <span
                className={cn(
                  "h-2 w-2 rounded-full",
                  priorityTheme[priority] ?? "bg-slate-400",
                )}
              />
              {priorityLabel(t, priority)}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-300">
              {t("Assigned")}{" "}
              <DateTimeDisplay kind="timestamp" value={todo.assignedAt} />
            </span>
            {todo.dueAt && (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
                  isOverdue
                    ? "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
                )}
              >
                <span>{isOverdue ? t("Overdue") : t("Due")}</span>
                <DateTimeDisplay
                  key={dueMode}
                  kind="timestamp"
                  value={todo.dueAt}
                  initialMode={dueMode}
                />
              </span>
            )}
            {showStatusBadge && (
              <span
                className={cn(
                  "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
                  statusTheme[effectiveStatus]?.badge ??
                    "bg-slate-100 text-slate-600",
                )}
              >
                {statusLabel(t, effectiveStatus)}
              </span>
            )}
          </div>
          <div className="space-y-1">
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {todo.stepName}
            </h3>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {todo.description}
            </p>
          </div>
        </div>
        <span className="shrink-0 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-700/60 dark:text-slate-300">
          {todo.role}
        </span>
      </header>

      {todo.summary && todo.summary.length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-2 text-sm dark:border-slate-800">
          {todo.summary.map((item) => (
            <div
              key={`${item.label}-${item.value}`}
              className="flex items-center gap-1.5"
            >
              <span className="text-slate-400">{item.label}:</span>
              <span
                className="text-slate-700 dark:text-slate-300"
                // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized with DOMPurify
                dangerouslySetInnerHTML={{
                  __html: DOMPurify.sanitize(item.value),
                }}
              />
            </div>
          ))}
        </div>
      )}

      <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
        <div className="flex items-center gap-2">
          {effectiveStatus === "Completed" ? (
            <Button className="min-w-20 rounded-full" disabled>
              {t("Done", { context: "completed" })}
            </Button>
          ) : effectiveStatus === "Correction Required" ? (
            <Button
              asChild
              className="min-w-20 rounded-full"
              aria-describedby={correctionHelpId}
            >
              <Link
                href={`/to-dos/correct/${toUrlPath(todo.stepPath)}?todoId=${encodeURIComponent(todo.id)}`}
                prefetch={false}
              >
                {t("Correct email")}
              </Link>
            </Button>
          ) : (
            <Button asChild className="min-w-20 rounded-full">
              <Link
                href={`/to-dos/complete/${toUrlPath(todo.stepPath)}?todoId=${encodeURIComponent(todo.id)}`}
                prefetch={false}
              >
                {effectiveStatus === "Draft"
                  ? t("Continue")
                  : effectiveStatus === "Upcoming"
                    ? t("Preview")
                    : t("View")}
              </Link>
            </Button>
          )}
          <Button variant="outline" className="rounded-full" disabled>
            {t("Delegate")}
          </Button>
        </div>
        {effectiveStatus === "Correction Required" && (
          <p
            id={correctionHelpId}
            className="basis-full text-xs text-amber-700 dark:text-amber-300"
          >
            {t("Correct the recipient email and send a new invitation.")}
          </p>
        )}
      </footer>
    </article>
  )
}
