import { Effect, Layer } from "effect"
import * as schema from "@pf/drizzle-sqlite"
import {
  FLOW_EXECUTION_QUEUE,
  FlowExecutionOperations,
} from "@pf/graphql-db-operations"
import {
  DatabaseTest,
  TypedSqliteDrizzle,
} from "@pf/service-drizzle-sqlite/test"
import { SqliteFlowExecutionOperationsLive } from "../src/lib/flow-execution"
import { expect, it } from "bun:test"

const TestLayer = Layer.provideMerge(
  SqliteFlowExecutionOperationsLive,
  DatabaseTest,
)

it("deletes only the requested dispatch rows and tolerates cleanup retries", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* TypedSqliteDrizzle
      const operations = yield* FlowExecutionOperations
      const ids = ["qjob-sent-1", "qjob-sent-2", "qjob-unsent"]
      yield* db.insert(schema.jobQueue).values(
        ids.map((id) => ({
          id,
          queue: FLOW_EXECUTION_QUEUE,
          jobPayload: { sourceScheduledFlowId: "sf-dispatch" },
        })),
      )

      const readIds = db
        .select({ id: schema.jobQueue.id })
        .from(schema.jobQueue)
        .orderBy(schema.jobQueue.id)
        .pipe(Effect.map((rows) => rows.map(({ id }) => id)))

      yield* operations.deleteFlowDispatchJobsById([])
      expect(yield* readIds).toEqual(ids)

      const sentIds = ["qjob-sent-1", "qjob-already-removed", "qjob-sent-2"]
      yield* operations.deleteFlowDispatchJobsById(sentIds)
      expect(yield* readIds).toEqual(["qjob-unsent"])
      yield* operations.deleteFlowDispatchJobsById(sentIds)
      expect(yield* readIds).toEqual(["qjob-unsent"])
    }).pipe(Effect.provide(TestLayer)),
  ))
