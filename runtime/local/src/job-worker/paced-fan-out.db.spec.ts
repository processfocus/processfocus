import { EnqueueError, type Job, QueueService } from "@processfocus/runtime"
import { eq } from "drizzle-orm"
import { DateTime, Effect, Layer, Option, Result, Schema } from "effect"
import { TestClock } from "effect/testing"
import * as schema from "@pf/drizzle-sqlite"
import { ScheduledFlowOperations } from "@pf/graphql-db-operations"
import {
  FLOW_EXECUTION_QUEUE,
  SYSTEM_STEP_EXECUTION_QUEUE,
  type SystemStepExecutionPayload,
  flowExecutionHandler,
  makeNotificationDeliveryConfig,
  systemStepExecutionHandler,
} from "@pf/job-handler"
import {
  ConditionEvaluator,
  ForEachItemsResolver,
  Form,
  NodeStep,
  Organisation,
  OrganisationProviderTest,
  Process,
  Role,
  ScheduleEvaluator,
  SystemStepExecutor,
  makeConditionEvaluator,
  makeForEachItemsResolver,
  makeScheduleEvaluator,
  makeSystemStepExecutor,
  normalizePath,
} from "@pf/process"
import { TypedSqliteDrizzle } from "@pf/service-drizzle-sqlite"
import { makeLocalQueueServiceLayer } from "../services/local-queue-service"
import { sqliteDbCase } from "../test-support/graphql-db-matrix"
import { expect, it } from "bun:test"

const startTime = DateTime.makeUnsafe("2026-04-06T10:00:00.000Z")
const startMs = DateTime.toEpochMillis(startTime)

const fixture = (intervalMs?: number) => {
  const org = new Organisation({ name: "Fan-out" })
  const process = new Process(org, "fan-out", {
    name: "Fan-out",
    purpose: "Process items independently",
  })
  const role = new Role(org, "operator", { name: "Operator" })
  const start = new Form(process, "start", { role, form: () => ({}) })
  const calls: number[] = []
  const fanOut = new NodeStep(process, "Fan out", {
    forEach: {
      items: () => Effect.succeed([{ item: 0 }, { item: 1 }, { item: 2 }]),
      ...(intervalMs === undefined ? {} : { intervalMs }),
    },
    retries: 1,
    output: { item: Schema.Number },
    execute: (input) =>
      Effect.gen(function* () {
        const firstAttempt = !calls.includes(input.item)
        calls.push(input.item)
        if (input.item === 1 && firstAttempt)
          return yield* Effect.fail({ _tag: "TemporaryFailure" })
        return input
      }),
  })
  process.start(start).next(fanOut).end()

  const seed = Effect.gen(function* () {
    yield* sqliteDbCase.storeOrganisation(org)
    const db = yield* TypedSqliteDrizzle
    const processId = yield* sqliteDbCase.getProcessIdByPath(
      normalizePath(process.node.path),
    )
    const startStepId = yield* sqliteDbCase.getStepIdByPath(
      normalizePath(start.node.path),
    )
    yield* db.insert(schema.processState).values({
      id: "fan-out-state",
      processId,
      startStepId,
      state: {},
      createdAt: startTime,
    })
    yield* db.insert(schema.processExecution).values({
      id: "fan-out-execution",
      processStateId: "fan-out-state",
      createdAt: startTime,
    })
    const flows = yield* ScheduledFlowOperations
    return yield* flows.insertScheduledFlow("fan-out-execution", startStepId)
  })

  const layer = Layer.mergeAll(
    OrganisationProviderTest(org),
    Layer.succeed(ConditionEvaluator, makeConditionEvaluator(org)),
    Layer.succeed(ForEachItemsResolver, makeForEachItemsResolver(org)),
    Layer.succeed(ScheduleEvaluator, makeScheduleEvaluator(org)),
    Layer.succeed(SystemStepExecutor, makeSystemStepExecutor(org)),
    makeNotificationDeliveryConfig(() => "http://localhost:3000"),
    makeLocalQueueServiceLayer({}).pipe(Layer.provideMerge(sqliteDbCase.layer)),
  )

  return { calls, seed, layer }
}

const runFixture = (
  program: Effect.Effect<void, unknown, unknown>,
  layer: ReturnType<typeof fixture>["layer"],
) =>
  Effect.runPromise(
    // Worker handlers erase author-service types across the organisation boundary.
    // This fixture's authored callbacks have no additional service requirements.
    program.pipe(
      Effect.provide(layer),
      Effect.provide(TestClock.layer()),
    ) as Effect.Effect<void, unknown>,
  )

it.each([5_000, undefined])(
  "claims each forEach item on time and waits for every result (interval %s)",
  async (intervalMs) => {
    const { calls, seed, layer } = fixture(intervalMs)
    await runFixture(
      Effect.gen(function* () {
        yield* TestClock.setTime(startMs)
        const queue = yield* QueueService
        const scheduledFlowId = yield* seed
        yield* queue.enqueue(FLOW_EXECUTION_QUEUE, { scheduledFlowId })
        const drainFlows = Effect.gen(function* () {
          while (true) {
            const flow = yield* QueueService.claim(
              FLOW_EXECUTION_QUEUE,
              flowExecutionHandler.schema,
            )
            if (Option.isNone(flow)) break
            yield* flowExecutionHandler.handle(flow.value)
            yield* queue.acknowledge(flow.value.jobId, flow.value.receipt)
          }
        })
        yield* drainFlows

        const claim = QueueService.claim(
          SYSTEM_STEP_EXECUTION_QUEUE,
          systemStepExecutionHandler.schema,
        )
        if (intervalMs === undefined) {
          const ready = yield* queue.rawClaimBatch(
            SYSTEM_STEP_EXECUTION_QUEUE,
            3,
          )
          expect(ready).toHaveLength(3)
          return
        }

        const runItem = (job: Job<SystemStepExecutionPayload>) =>
          systemStepExecutionHandler
            .handle(job)
            .pipe(Effect.andThen(queue.acknowledge(job.jobId, job.receipt)))
        const first = yield* claim
        if (Option.isNone(first)) throw new Error("Item 0 was not eligible")
        yield* TestClock.setTime(startMs + 4_999)
        expect(yield* claim).toEqual(Option.none())
        yield* TestClock.setTime(startMs + 5_000)
        const second = yield* claim
        if (Option.isNone(second)) throw new Error("Item 1 was not eligible")
        expect(second.value.maxAttempts).toBe(2)
        const failure = yield* systemStepExecutionHandler
          .handle(second.value)
          .pipe(Effect.result)
        expect(failure).toEqual(Result.fail({ _tag: "TemporaryFailure" }))
        yield* queue.fail(second.value.jobId, second.value.receipt, {
          releaseImmediately: true,
        })
        const retry = yield* claim
        if (Option.isNone(retry)) throw new Error("Item 1 was not retryable")
        expect(retry.value.jobId).toBe(second.value.jobId)
        expect(retry.value.attempts).toBe(2)
        yield* runItem(retry.value)

        yield* TestClock.setTime(startMs + 9_999)
        expect(yield* claim).toEqual(Option.none())
        yield* drainFlows
        yield* TestClock.setTime(startMs + 10_000)
        const third = yield* claim
        if (Option.isNone(third)) throw new Error("Item 2 was not eligible")
        yield* runItem(third.value)
        yield* drainFlows

        const db = yield* TypedSqliteDrizzle
        const execution = db
          .select({ finishedAt: schema.processExecution.finishedAt })
          .from(schema.processExecution)
          .where(eq(schema.processExecution.id, "fan-out-execution"))
        expect(calls).toEqual([1, 1, 2])
        expect((yield* execution)[0]?.finishedAt).toBeNull()

        yield* runItem(first.value)
        yield* drainFlows
        expect(calls).toEqual([1, 1, 2, 0])
        expect((yield* execution)[0]?.finishedAt).toEqual(expect.any(Object))
        const state =
          yield* sqliteDbCase.getProcessStateByExecutionId("fan-out-execution")
        expect(state?.state["fanOut"]).toEqual([
          { item: 1 },
          { item: 2 },
          { item: 0 },
        ])
        expect(yield* claim).toEqual(Option.none())
      }),
      layer,
    )
  },
)

it("resumes external dispatch with the same item identities and absolute due times after a lost enqueue response", async () => {
  const { seed, layer } = fixture(5_000)
  await runFixture(
    Effect.gen(function* () {
      yield* TestClock.setTime(startMs)
      const scheduledFlowId = yield* seed
      const queue = yield* QueueService
      const sends: {
        todoId: unknown
        logicalJobId: string | undefined
        due: number | undefined
      }[] = []
      const external: typeof queue = {
        ...queue,
        queueInTransaction: false,
        enqueue: (name, payload, options) =>
          Effect.gen(function* () {
            if (name !== SYSTEM_STEP_EXECUTION_QUEUE) return "event"
            sends.push({
              todoId: payload["todoId"],
              logicalJobId: options?.logicalJobId,
              due:
                options?.notBefore && DateTime.toEpochMillis(options.notBefore),
            })
            if (sends.length === 2) {
              return yield* new EnqueueError({
                queue: name,
                message: "Lost response",
              })
            }
            return "message"
          }),
      }
      const delivery = (attempts: number) =>
        flowExecutionHandler
          .handle({
            jobId: "original",
            receipt: String(attempts),
            queue: FLOW_EXECUTION_QUEUE,
            payload: { scheduledFlowId },
            attempts,
            maxAttempts: 5,
            availableAt: startTime,
            lockedUntil: startTime,
          })
          .pipe(Effect.provideService(QueueService, external))
      const result = yield* delivery(1).pipe(Effect.result)
      expect(Result.isFailure(result)).toBe(true)
      yield* TestClock.setTime(startMs + 7_000)
      yield* delivery(2)
      yield* delivery(3)

      expect(sends.map(({ due }) => due)).toEqual([
        startMs,
        startMs + 5_000,
        startMs + 5_000,
        startMs + 10_000,
      ])
      expect(sends[1]).toEqual(sends[2])
      expect(new Set(sends.map(({ logicalJobId }) => logicalJobId)).size).toBe(
        3,
      )
      expect(
        sends.every(({ logicalJobId }) => logicalJobId !== undefined),
      ).toBe(true)
      const db = yield* TypedSqliteDrizzle
      const todos = yield* db.select().from(schema.toDo)
      expect(todos).toHaveLength(3)
      expect(
        sends.map(
          ({ todoId }) => todos.find(({ id }) => id === todoId)?.itemData,
        ),
      ).toEqual([{ item: 0 }, { item: 1 }, { item: 1 }, { item: 2 }])
    }),
    layer,
  )
})
