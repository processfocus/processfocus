export type TaskStatus =
  | "Active"
  | "Completed"
  | "Upcoming"
  | "Draft"
  | "Overdue"
  | "Correction Required"

export type PersistedTaskStatus = Extract<
  TaskStatus,
  "Active" | "Completed" | "Correction Required"
>

export const todoStatusSortOrder: Record<TaskStatus, number> = {
  Overdue: 0,
  "Correction Required": 1,
  Active: 2,
  Upcoming: 3,
  Draft: 4,
  Completed: 5,
}
