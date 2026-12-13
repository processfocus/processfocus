import { isPast } from "date-fns"
import type { TFunction } from "i18next"
import type { TodoDocType } from "@/lib/collections/todo"
import { type TaskStatus, todoStatusSortOrder } from "@/lib/todo-types"
import { toUrlPath } from "@/lib/utils"

export interface MobileTodoListItem {
  id: string
  title: string
  processName: string
  summary: TodoDocType["summary"]
  cue: string
  assignedAt: string
  dueAt: string | null
  actionLabel: string
  href: string | null
  status: TaskStatus
}

type MobileTodoSource = Pick<
  TodoDocType,
  | "id"
  | "processName"
  | "stepName"
  | "stepPath"
  | "status"
  | "dueAt"
  | "assignedAt"
  | "summary"
>

const collapseWhitespace = (value: string) => value.replace(/\s+/g, " ").trim()

const normalizeStatus = (status: string): TaskStatus => {
  if (
    status === "Active" ||
    status === "Correction Required" ||
    status === "Upcoming" ||
    status === "Draft" ||
    status === "Completed" ||
    status === "Overdue"
  ) {
    return status
  }

  return "Active"
}

const getEffectiveStatus = (
  status: TaskStatus,
  dueAt: string | null | undefined,
): TaskStatus => {
  if (status === "Active" && dueAt && isPast(new Date(dueAt))) {
    return "Overdue"
  }

  return status
}

export function statusLabel(t: TFunction, status: TaskStatus) {
  return {
    Active: t("Active"),
    Overdue: t("Overdue"),
    Upcoming: t("Upcoming"),
    Draft: t("Draft"),
    Completed: t("Completed", { context: "todo" }),
    "Correction Required": t("Correction Required"),
  }[status]
}

const getActionLabel = (t: TFunction, status: TaskStatus): string => {
  if (status === "Draft") {
    return t("Continue")
  }

  if (status === "Correction Required") {
    return t("Correct email")
  }

  if (status === "Upcoming") {
    return t("Preview")
  }

  if (status === "Completed") {
    return t("Done", { context: "completed" })
  }

  return t("View")
}

const getDueTime = (dueAt: string | null | undefined): number => {
  if (!dueAt) {
    return Number.POSITIVE_INFINITY
  }

  const time = new Date(dueAt).getTime()
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time
}

export const createMobileTodoList = (
  t: TFunction,
  todos: ReadonlyArray<MobileTodoSource>,
): MobileTodoListItem[] => {
  return [...todos]
    .map((todo) => ({
      todo,
      status: getEffectiveStatus(normalizeStatus(todo.status), todo.dueAt),
      dueTime: getDueTime(todo.dueAt),
    }))
    .sort((left, right) => {
      const statusDifference =
        todoStatusSortOrder[left.status] - todoStatusSortOrder[right.status]
      if (statusDifference !== 0) {
        return statusDifference
      }

      const dueDifference = left.dueTime - right.dueTime
      if (dueDifference !== 0) {
        return dueDifference
      }

      return left.todo.stepName.localeCompare(right.todo.stepName)
    })
    .map(({ todo, status }) => ({
      id: todo.id,
      title: collapseWhitespace(todo.stepName),
      processName: collapseWhitespace(todo.processName),
      summary: todo.summary ?? [],
      cue:
        status === "Correction Required"
          ? t("Correction required")
          : statusLabel(t, status),
      assignedAt: todo.assignedAt,
      dueAt:
        status === "Correction Required" || status === "Completed"
          ? null
          : (todo.dueAt ?? null),
      actionLabel: getActionLabel(t, status),
      href:
        status === "Completed"
          ? null
          : status === "Correction Required"
            ? `/to-dos/correct/${toUrlPath(todo.stepPath)}?todoId=${encodeURIComponent(todo.id)}`
            : `/to-dos/complete/${toUrlPath(todo.stepPath)}?todoId=${encodeURIComponent(todo.id)}`,
      status,
    }))
}
