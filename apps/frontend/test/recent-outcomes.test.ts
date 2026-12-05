import {
  createCollection,
  createLiveQueryCollection,
  localOnlyCollectionOptions,
} from "@tanstack/db"
import type { ExecutionDocType } from "../lib/collections/execution"
import { recentOutcomes } from "../lib/recent-outcomes"
import { expect, test } from "bun:test"

test("recent outcomes backfills seven rows past hidden successes and keeps unsuccessful runs", async () => {
  const executions = createCollection(
    localOnlyCollectionOptions<ExecutionDocType>({
      getKey: (row) => row.id,
    }),
  )
  for (let id = 1; id <= 12; id++) {
    const time = new Date(id * 1000).toISOString()
    executions.insert({
      id: String(id),
      updatedAt: id,
      processStateId: String(id),
      processName: "Process",
      processPath: id <= 7 ? "/ordinary" : "/quiet",
      status: id === 9 ? "Failed" : id === 8 ? "Abandoned" : "Completed",
      startedAt: time,
      finishedAt: time,
      steps: [],
      completedSteps: 0,
      totalSteps: 0,
    })
  }
  const outcomes = createLiveQueryCollection({
    query: (q) => recentOutcomes(q, executions, ["/quiet"]),
  })
  await outcomes.preload()
  expect(outcomes.toArray.map((row) => row.id)).toEqual([
    "9",
    "8",
    "7",
    "6",
    "5",
    "4",
    "3",
  ])
  await outcomes.cleanup()
  const unfiltered = createLiveQueryCollection({
    query: (q) => recentOutcomes(q, executions, []),
  })
  await unfiltered.preload()
  expect(unfiltered.toArray.map((row) => row.id)).toEqual([
    "12",
    "11",
    "10",
    "9",
    "8",
    "7",
    "6",
  ])
  await unfiltered.cleanup()
  await executions.cleanup()
})
