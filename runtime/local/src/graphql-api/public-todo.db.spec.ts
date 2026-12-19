import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import * as NodeSdk from "@effect/opentelemetry/NodeSdk"
import { NodeFileSystem } from "@effect/platform-node"
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http"
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics"
import {
  type EmailMessage,
  EmailSender,
  EnqueueError,
  NotificationDeliveryConfig,
  QueueService,
} from "@processfocus/runtime"
import {
  DateTime,
  Schema as ES,
  Effect,
  FileSystem,
  Layer,
  ManagedRuntime,
  Result,
} from "effect"
import { graphql } from "graphql"
import { createSchema } from "graphql-yoga"
import {
  LocalCedarAuthorizationLive,
  LocalCedarConfig,
  LocalCedarConfigDefault,
} from "@pf/auth-local-cedar"
import {
  AuthorizationService,
  GraphQLField,
  ProviderUserPrincipal,
} from "@pf/auth-policy"
import type { Session } from "@pf/auth-session"
import {
  BooleanField,
  CurrentProviderUser,
  EmailField,
  ProviderUserField,
  TextField,
  TextFieldFrom,
} from "@pf/form-schema"
import { withFormRules } from "@pf/form-submission-schema"
import {
  type BusinessMetricDimensionInput,
  type UserContext,
  makeBusinessMetricDimensionsLayer,
  systemSchema,
} from "@pf/graphql-api"
import {
  type FlowExecutionOperations,
  type ProcessExecutionOperations,
  StepCompletionOperations,
  UserDetails,
} from "@pf/graphql-db-operations"
import {
  EXECUTION_EVENT_QUEUE,
  NOTIFICATION_DELIVERY_QUEUE,
  type NotificationDeliveryPayload,
  PROCESS_EVENT_QUEUE,
  TODO_EVENT_QUEUE,
  notificationDeliveryHandler,
} from "@pf/job-handler"
import {
  Form,
  FormSubmissionError,
  NodeStep,
  OrgUnit,
  Organisation,
  OrganisationProvider,
  OrganisationProviderTest,
  Process,
  Role,
  normalizePath,
} from "@pf/process"
import { applyPublicCompletionDeliveryCallback } from "@pf/process-execution/worker"
import {
  PUBLIC_TODO_TOKEN_AUDIENCE,
  encryptPublicTodoToken,
} from "@pf/public-completion/credentials"
import { RequestTime } from "@pf/request-time"
import { TodoSummaryComputationLive } from "@pf/todo-summary"
import { transformSchemaWithAuthDirective } from "../../../../packages/graphql-api/src/lib/auth-directive-plugin"
import { executionIdentity } from "../../../../packages/graphql-api/src/lib/execution-adapter"
import { createResolverExecutor } from "../../../../packages/graphql-api/src/lib/resolver-utils"
import {
  completeStep,
  startProcess,
} from "../../../../packages/process-execution/src/lib/process-operations"
import {
  businessMetricsOtlpUrl,
  businessMetricsPrometheusUrl,
  makeTimestampedMetricExporter,
  queryPrometheusRangeUntil,
  queryPrometheusUntil,
} from "../test-support/business-metrics"
import {
  type GraphqlDbCase,
  postgresDbCase,
  seedActiveTodo,
  sqliteDbCase,
} from "../test-support/graphql-db-matrix"
import {
  type EnqueuedJob,
  makeAuthorizationLayer,
  makeQueueLayer,
} from "../test-support/queue-auth-stubs"
import { afterAll, beforeAll, describe, expect, it } from "bun:test"

const uniqueSuffix = () => randomUUID().slice(0, 8)
const runPostgresDbSpecs =
  process.env["PF_RUNTIME_LOCAL_POSTGRES_DB_SPECS"] === "1"

const SECRET = "public-todo-db-test-secret"
const originalPublicTodoTokenSecret = process.env["PUBLIC_TODO_TOKEN_SECRET"]

type PublicTodoNotificationDeliveryPayload = Extract<
  NotificationDeliveryPayload,
  { publicTodo: unknown }
>

const isPublicTodoNotificationDeliveryPayload = (
  payload: unknown,
): payload is PublicTodoNotificationDeliveryPayload =>
  typeof payload === "object" &&
  payload !== null &&
  "publicTodo" in payload &&
  "recipient" in payload

beforeAll(() => {
  process.env["PUBLIC_TODO_TOKEN_SECRET"] = SECRET
})

afterAll(() => {
  if (originalPublicTodoTokenSecret === undefined) {
    delete process.env["PUBLIC_TODO_TOKEN_SECRET"]
  } else {
    process.env["PUBLIC_TODO_TOKEN_SECRET"] = originalPublicTodoTokenSecret
  }
})

const makeContext = (
  properties: Session = { userId: "frontend", clientId: "frontend" },
): UserContext => ({
  _requestTime: DateTime.makeUnsafe("2026-04-06T10:00:00.000Z"),
  _userDetails: {
    by: properties.userId,
    id: "email" in properties ? properties.userId : null,
  },
  jwt: {
    mode: "access",
    type: "email" in properties ? "providerUser" : "user",
    properties,
    aud: "graphql-api",
    iss: "test",
    sub: properties.userId,
    exp: 0,
  },
  userId: properties.userId,
})

const correctionContext = makeContext({
  userId: "usr-employee",
  email: "employee@example.com",
  orgUnitId: "/",
  orgUnitPath: "/",
  roles: ["/Employee"],
})

const makePublicTodoAuthorizationLayer = () =>
  makeAuthorizationLayer({
    canCompleteStep: () => Effect.succeed(true),
    canCorrectPublicCompletionTodo: () => Effect.succeed(true),
  })

const makePublicTodoOrganisation = (
  suffix: string,
  stringThankYou = false,
  correction = false,
) => {
  const org = new Organisation({ name: `Public Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `Public Todo Ops ${suffix}`, {
    name: `Public Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `public-todo-${suffix}`, {
    name: `Public Todo ${suffix}`,
    purpose: "Test public todo completion",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const complete = new Form(startFlow, "Complete", {
    role: employee,
    form: withFormRules(
      ES.Struct({
        comment: TextFieldFrom(ES.Trim.check(ES.isMinLength(1)), {
          label: "Comment",
        }),
        details: ES.optional(TextField()),
        showDetails: ES.optional(BooleanField()),
        fixed: ES.optional(TextField()),
        staff: ES.optional(TextField({ permission: { modify: employee } })),
        requestedFor: ES.optional(
          ProviderUserField({ default: CurrentProviderUser }),
        ),
      }),
      (values) => ({
        details: {
          hidden: values.showDetails !== true,
          required: values.showDetails === true,
        },
        fixed: { disabled: true },
      }),
    ),
    browser: { entrypoint: "public-form.ts", exportName: "publicForm" },
    bindings: (state: Record<string, unknown>) => ({
      comment: { label: `Comment for ${state["child"] ?? "recipient"}` },
      fixed: { default: "authoritative" },
      staff: { default: "protected" },
    }),
    onSubmit: (input) =>
      Effect.gen(function* () {
        // An actual database read determines this server-only rejection.
        const operations = yield* StepCompletionOperations
        if (input.comment.startsWith("todo:")) {
          const todo = yield* operations
            .queryTodoById(input.comment.slice(5))
            .pipe(
              Effect.mapError(
                () =>
                  new FormSubmissionError({
                    field: "comment",
                    message: "Could not check Todo",
                  }),
              ),
            )
          if (todo)
            return yield* new FormSubmissionError({
              field: "comment",
              message: "This Todo already exists",
            })
        }
      }),
    publicCompletion: {
      recipient: (state: Record<string, unknown>) => ({
        email:
          typeof state["parentEmail"] === "string"
            ? state["parentEmail"]
            : "fresh@example.com",
        displayName: "Fresh Recipient",
      }),
      expiresAt: () => DateTime.makeUnsafe("2026-04-07T10:00:00.000Z"),
      formTitle: "Complete your public task",
      formDescription: "Fill in the details and submit this form.",
      thankYou: stringThankYou
        ? "Thanks. Your public to-do was submitted."
        : () => Effect.succeed("Thanks. Your public to-do was submitted."),
      ...(correction
        ? {
            correction: {
              enabled: true as const,
              applyEmail: (_state, correctedEmail) => ({
                parentEmail: correctedEmail,
              }),
            },
          }
        : {}),
    },
  })
  startFlow.next(complete).end()

  return {
    form: complete,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(complete.node.path),
  }
}

const makeToken = (
  todoId: string,
  externalParticipantEmail?: string,
  publicCompletionInvitationAttemptId?: string,
) =>
  encryptPublicTodoToken(
    {
      v: 1,
      tid: todoId,
      ...(externalParticipantEmail ? { externalParticipantEmail } : {}),
      ...(publicCompletionInvitationAttemptId
        ? { publicCompletionInvitationAttemptId }
        : {}),
      iat: 1_775_472_000,
      exp: Math.floor(Date.now() / 1000) + 3600,
      aud: PUBLIC_TODO_TOKEN_AUDIENCE,
    },
    SECRET,
  )

const makePublicTodoLayer = <R>(
  db: GraphqlDbCase<R>,
  enqueuedJobs: EnqueuedJob[],
  organisation: Organisation,
  queueInTransaction = true,
) =>
  Layer.mergeAll(
    db.layer,
    makeQueueLayer(enqueuedJobs, queueInTransaction),
    makePublicTodoAuthorizationLayer(),
    Layer.succeed(FileSystem.FileSystem, {
      readFileString: () => Effect.succeed("type Query { _: Boolean }"),
    } as unknown as FileSystem.FileSystem),
    Layer.succeed(OrganisationProvider, {
      organisation,
      orgPath: "/tmp/org",
      schemaPath: "/tmp/org.graphql",
    }),
    Layer.succeed(UserDetails, { by: "frontend", id: null }),
  )

type PublicTodoRequirements<R> =
  | R
  | AuthorizationService
  | FileSystem.FileSystem
  | FlowExecutionOperations
  | OrganisationProvider
  | ProcessExecutionOperations
  | QueueService
  | StepCompletionOperations
  | UserDetails

const runPublicTodoEffect = <R, A, E, RExtra = never>(
  db: GraphqlDbCase<R>,
  enqueuedJobs: EnqueuedJob[],
  organisation: Organisation,
  effect: Effect.Effect<A, E, PublicTodoRequirements<R> | RExtra>,
  queueInTransaction = true,
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        makePublicTodoLayer(
          db,
          enqueuedJobs,
          organisation,
          queueInTransaction,
        ) as Layer.Layer<PublicTodoRequirements<R>, unknown, never>,
      ),
    ) as Effect.Effect<A, E, never>,
  )

const completePublicTodoEffect = (
  token: string,
  input: Record<string, unknown>,
  context: UserContext = makeContext(),
) =>
  Effect.gen(function* () {
    const schema = yield* systemSchema
    const resolver = schema.resolvers?.Mutation?.[
      "completePublicTodo"
    ] as unknown as (
      parent: unknown,
      args: { token: string; input?: Record<string, unknown> | null },
      context: UserContext,
    ) => Effect.Effect<Record<string, unknown>, unknown>

    return yield* resolver(undefined, { token, input }, context)
  })

const queryPublicCompletionCorrectionEffect = (
  todoId: string,
  caller = correctionContext,
) =>
  Effect.gen(function* () {
    const schema = yield* systemSchema
    const resolver = schema.resolvers?.Query?.[
      "publicCompletionCorrection"
    ] as unknown as (
      parent: unknown,
      args: { todoId: string },
      context: UserContext,
    ) => Effect.Effect<Record<string, unknown> | null, unknown>

    return yield* resolver(undefined, { todoId }, caller)
  })

const submitPublicCompletionCorrectionEffect = (
  todoId: string,
  correctedEmail: string,
) =>
  Effect.gen(function* () {
    const schema = yield* systemSchema
    const resolver = schema.resolvers?.Mutation?.[
      "submitPublicCompletionCorrection"
    ] as unknown as (
      parent: unknown,
      args: { todoId: string; correctedEmail: string },
      context: UserContext,
    ) => Effect.Effect<Record<string, unknown>, unknown>

    return yield* resolver(
      undefined,
      { todoId, correctedEmail },
      correctionContext,
    )
  })

const deliverNotificationPayload = (
  payload: NotificationDeliveryPayload,
  jobId: string,
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now
    yield* notificationDeliveryHandler.handle({
      jobId,
      receipt: "test-receipt",
      queue: NOTIFICATION_DELIVERY_QUEUE,
      payload,
      attempts: 1,
      maxAttempts: 5,
      availableAt: now,
      lockedUntil: now,
    })
  })

const makeCapturedEmailDeliveryLayer = (messages: EmailMessage[]) =>
  Layer.merge(
    Layer.succeed(NotificationDeliveryConfig, {
      getFrontendBaseUrl: () => "https://console.example.com",
      getSenderIdentity: () => ({ email: "notifications@example.com" }),
      getEnvironment: () => "test",
    }),
    Layer.succeed(EmailSender, {
      send: (message: EmailMessage) =>
        Effect.sync(() => {
          messages.push(message)
          return {
            providerMessageId: `message-${messages.length}`,
            providerSentTo: message.to,
          }
        }),
    }),
  )

const runSuite = <R>(db: GraphqlDbCase<R>) => {
  describe(`public todo completion (${db.name})`, () => {
    it("completes active public todos", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makePublicTodoOrganisation(
        `${db.name}-complete-${uniqueSuffix()}`,
      )
      const { activeTodo, result, todo } = await runPublicTodoEffect(
        db,
        enqueuedJobs,
        seed.org,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const token = yield* makeToken(activeTodo.todoId)
          const result = yield* completePublicTodoEffect(token, {
            comment: "Done",
          })
          const todo = yield* db.getTodoById(activeTodo.todoId)
          return { activeTodo, result, todo }
        }),
      )

      expect(result).toMatchObject({
        todoId: activeTodo.todoId,
        status: "COMPLETED",
        completionMessage: "Thanks. Your public to-do was submitted.",
      })
      expect(todo?.deleted).toBe(true)
      expect(todo?.completedByExternalParticipantId).toBeNull()
      expect(enqueuedJobs).not.toEqual([])
    })

    it("enforces executable public rules, restricted fields and backend checks before persistence", async () => {
      const seed = makePublicTodoOrganisation(
        `${db.name}-shared-${uniqueSuffix()}`,
      )
      await runPublicTodoEffect(
        db,
        [],
        seed.org,
        Effect.gen(function* () {
          const active = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { child: "Alex" },
          })
          const token = yield* makeToken(active.todoId, "parent@example.com")
          const existing = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const schema = yield* systemSchema
          const query = schema.resolvers?.Query?.["publicTodo"] as unknown as (
            parent: unknown,
            args: { token: string },
            context: UserContext,
          ) => Effect.Effect<{ formMetadata: Record<string, unknown> }, unknown>
          const metadata = (yield* query(undefined, { token }, makeContext()))
            .formMetadata
          expect(metadata["defaultValues"]).not.toHaveProperty("staff")
          expect(metadata["requestData"]).toMatchObject({
            inaccessible: ["staff"],
            presentation: { comment: { label: "Comment for Alex" } },
          })
          expect(JSON.stringify(metadata)).not.toContain("protected")
          for (const input of [
            { comment: "   " },
            { comment: "ok", showDetails: true },
            { comment: "ok", staff: "forged" },
            { comment: `todo:${existing.todoId}` },
          ]) {
            const rejected = yield* completePublicTodoEffect(token, input).pipe(
              Effect.result,
            )
            expect(Result.isFailure(rejected)).toBe(true)
            expect((yield* db.getTodoById(active.todoId))?.deleted).toBe(false)
          }
          yield* completePublicTodoEffect(token, {
            comment: "  Finished  ",
            details: "hidden draft",
            fixed: "forged disabled value",
          })
          const persisted = yield* db.getProcessStateByExecutionId(
            active.executionId,
          )
          expect(persisted?.state).toMatchObject({
            comment: "Finished",
            fixed: "authoritative",
          })
          expect(persisted?.state).not.toHaveProperty("details")
          expect(persisted?.state).not.toHaveProperty("requestedFor")
          expect(
            (yield* db.getTodoById(active.todoId))
              ?.completedByExternalParticipantId,
          ).not.toBeNull()
        }),
      )
    })

    it("preserves Step ancestry, provider field permissions and external attribution on public submission", async () => {
      const seed = makePublicTodoOrganisation(
        `${db.name}-provider-${uniqueSuffix()}`,
      )
      const email = "employee@example.com"
      const properties = {
        userId: email,
        email,
        roles: [seed.rolePath],
        orgUnitPath: seed.orgUnitPath,
        orgUnitId: seed.orgUnitPath,
      }
      const context = makeContext(properties)
      await runPublicTodoEffect(
        db,
        [],
        seed.org,
        Effect.gen(function* () {
          const active = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const auth = yield* AuthorizationService
          const principal = new ProviderUserPrincipal(email, properties)
          expect(
            yield* auth.canAccessField(
              principal,
              new GraphQLField("Query.publicTodo"),
              "query",
            ),
          ).toBe(true)
          expect(
            yield* auth.canAccessField(
              principal,
              new GraphQLField("Mutation.completePublicTodo"),
              "mutation",
            ),
          ).toBe(true)
          const token = yield* makeToken(active.todoId, "parent@example.com")
          const schema = yield* systemSchema
          const query = schema.resolvers?.Query?.["publicTodo"] as unknown as (
            parent: unknown,
            args: { token: string },
            context: UserContext,
          ) => Effect.Effect<{ formMetadata: Record<string, unknown> }, unknown>
          const metadata = (yield* query(undefined, { token }, context))
            .formMetadata
          expect(metadata["defaultValues"]).toMatchObject({
            staff: "protected",
            requestedFor: email,
          })
          expect(metadata["requestData"]).toMatchObject({ inaccessible: [] })
          const result = yield* completePublicTodoEffect(
            token,
            { comment: "Done", staff: "Approved" },
            context,
          )
          expect(result["status"]).toBe("COMPLETED")
          const persisted = yield* db.getProcessStateByExecutionId(
            active.executionId,
          )
          expect(persisted?.state).toMatchObject({
            staff: "Approved",
            requestedFor: email,
          })
          expect(persisted?.state).not.toHaveProperty("_completionIdentity")
          const todo = yield* db.getTodoById(active.todoId)
          expect(todo?.deleted).toBe(true)
          expect(todo?.completedByExternalParticipantId).toBe(
            (yield* db.getExternalParticipantIdsByEmail(
              "parent@example.com",
            ))[0],
          )
        }).pipe(
          Effect.provideService(UserDetails, context._userDetails),
          Effect.provide(
            LocalCedarAuthorizationLive.pipe(
              Layer.provide(
                Layer.effect(
                  LocalCedarConfig,
                  Effect.gen(function* () {
                    const defaults = yield* LocalCedarConfig
                    return {
                      ...defaults,
                      policiesText: [
                        ...defaults.policiesText,
                        `forbid (
                          principal is PF::PublicLink,
                          action == PF::Action::"complete",
                          resource
                        ) unless {
                          resource in PF::Process::"${seed.processPath}" &&
                          resource in PF::OrgUnit::"${seed.orgUnitPath}"
                        };`,
                      ],
                    }
                  }),
                ).pipe(Layer.provide(LocalCedarConfigDefault())),
              ),
            ),
          ),
        ),
      )
    })

    it("recovers external enqueue when a completed public todo is submitted again", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makePublicTodoOrganisation(
        `${db.name}-external-recovery-${uniqueSuffix()}`,
      )
      const result = await runPublicTodoEffect(
        db,
        enqueuedJobs,
        seed.org,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const token = yield* makeToken(activeTodo.todoId)
          const queueService = yield* QueueService
          const failingQueueService = {
            ...queueService,
            enqueue: (queue: string) =>
              Effect.fail(
                new EnqueueError({
                  queue,
                  message: "Simulated post-commit enqueue failure",
                }),
              ),
          } as unknown as QueueService["Service"]

          const firstError = yield* completePublicTodoEffect(token, {
            comment: "Done",
          }).pipe(
            Effect.provideService(QueueService, failingQueueService),
            Effect.flip,
          )
          const replayed = yield* completePublicTodoEffect(token, {
            comment: "Done",
          })
          return { firstError, replayed }
        }),
        false,
      )

      expect(result.firstError).toBeInstanceOf(EnqueueError)
      expect(result.replayed).toMatchObject({ status: "COMPLETED" })
      expect(enqueuedJobs).toHaveLength(4)
    })

    it("attributes public todo completions to the token external participant email", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makePublicTodoOrganisation(
        `${db.name}-participant-${uniqueSuffix()}`,
      )
      const { externalParticipantIds, todo } = await runPublicTodoEffect(
        db,
        enqueuedJobs,
        seed.org,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const token = yield* makeToken(
            activeTodo.todoId,
            "parent@example.com",
          )
          yield* completePublicTodoEffect(token, { comment: "Done" })
          const todo = yield* db.getTodoById(activeTodo.todoId)
          const externalParticipantIds =
            yield* db.getExternalParticipantIdsByEmail("parent@example.com")
          return { externalParticipantIds, todo }
        }),
      )

      expect(externalParticipantIds).toHaveLength(1)
      expect(todo?.completedByExternalParticipantId).toBe(
        externalParticipantIds[0],
      )
    })

    it("uses string public completion messages", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makePublicTodoOrganisation(
        `${db.name}-string-message-${uniqueSuffix()}`,
        true,
      )
      const { activeTodo, result } = await runPublicTodoEffect(
        db,
        enqueuedJobs,
        seed.org,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const token = yield* makeToken(activeTodo.todoId)
          const result = yield* completePublicTodoEffect(token, {
            comment: "Done",
          })
          return { activeTodo, result }
        }),
      )

      expect(result).toMatchObject({
        todoId: activeTodo.todoId,
        status: "COMPLETED",
        completionMessage: "Thanks. Your public to-do was submitted.",
      })
    })

    it("pages actionable To-Dos across normal work and authorized corrections", async () => {
      const seed = makePublicTodoOrganisation(
        `${db.name}-actionable-${uniqueSuffix()}`,
        false,
        true,
      )
      const contextFor = (email: string): UserContext =>
        makeContext({
          userId: email,
          email,
          roles: [seed.rolePath],
          orgUnitPath: seed.orgUnitPath,
          orgUnitId: seed.orgUnitPath,
        })
      const normalOnly = "normal-only@example.com"
      const cedar = LocalCedarAuthorizationLive.pipe(
        Layer.provide(
          Layer.effect(
            LocalCedarConfig,
            Effect.gen(function* () {
              const defaults = yield* LocalCedarConfig
              return {
                ...defaults,
                policiesText: [
                  ...defaults.policiesText,
                  `forbid (
                    principal == PF::ProviderUser::"${normalOnly}",
                    action == PF::Action::"publicCompletionCorrection",
                    resource
                  );`,
                ],
              }
            }),
          ).pipe(Layer.provide(LocalCedarConfigDefault())),
        ),
      )
      const seedTodo = seedActiveTodo(db, { ...seed, organisation: seed.org })

      await runPublicTodoEffect(
        db,
        [],
        seed.org,
        Effect.gen(function* () {
          const schema = yield* systemSchema
          const query = schema.resolvers?.Query?.["todos"] as unknown as (
            parent: unknown,
            args: { page: number; limit: number; status: string },
            context: UserContext,
          ) => Effect.Effect<unknown, unknown>
          const readPage = (page: number, context: UserContext) =>
            query(undefined, { page, limit: 1, status: "Actionable" }, context)
          const reader = contextFor("employee@example.com")
          const normal = yield* seedTodo.pipe(
            Effect.provideService(
              RequestTime,
              DateTime.makeUnsafe("2026-04-06T11:00:00.000Z"),
            ),
          )
          const activeNode = { id: normal.todoId, status: "Active" }
          const stepCompletionOps = yield* StepCompletionOperations
          const completed = yield* seedTodo
          yield* stepCompletionOps.completeToDo(
            completed.todoId,
            reader.userId ?? null,
            null,
          )
          expect(yield* readPage(1, reader)).toMatchObject({
            nodes: [activeNode],
            hasNextPage: false,
          })

          const correction = yield* seedTodo
          const attemptId =
            yield* stepCompletionOps.createPublicCompletionInvitationAttempt({
              todoId: correction.todoId,
              recipientEmail: "wrong@example.com",
            })
          yield* stepCompletionOps.enterPublicCompletionCorrectionRequired({
            todoId: correction.todoId,
            invitationAttemptId: attemptId,
            failureReason: "Recipient address rejected",
          })
          expect(yield* readPage(1, reader)).toMatchObject({
            nodes: [activeNode],
            hasNextPage: true,
          })
          expect(yield* readPage(2, reader)).toMatchObject({
            nodes: [{ id: correction.todoId, status: "Correction Required" }],
            hasNextPage: false,
          })
          expect(yield* readPage(1, contextFor(normalOnly))).toMatchObject({
            nodes: [activeNode],
            hasNextPage: false,
          })
        }).pipe(
          Effect.provide(TodoSummaryComputationLive),
          Effect.provide(cedar),
        ),
      )
    })

    it("submits correction and reissues the public completion invitation", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makePublicTodoOrganisation(
        `${db.name}-correction-${uniqueSuffix()}`,
        false,
        true,
      )
      const result = await runPublicTodoEffect(
        db,
        enqueuedJobs,
        seed.org,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { parentEmail: "wrong@example.com" },
          })
          const stepCompletionOps = yield* StepCompletionOperations
          const attemptId =
            yield* stepCompletionOps.createPublicCompletionInvitationAttempt({
              todoId: activeTodo.todoId,
              recipientEmail: "wrong@example.com",
            })
          yield* stepCompletionOps.enterPublicCompletionCorrectionRequired({
            todoId: activeTodo.todoId,
            invitationAttemptId: attemptId,
            failureReason: "Recipient address rejected",
          })

          const denied = yield* queryPublicCompletionCorrectionEffect(
            activeTodo.todoId,
            makeContext({
              userId: "usr-machine",
              clientId: "sync",
              roles: ["/Employee"],
            }),
          ).pipe(Effect.flip)
          expect(denied).toMatchObject({
            _tag: "NotAuthorized",
            action: "publicCompletionCorrection",
          })
          const correction = yield* queryPublicCompletionCorrectionEffect(
            activeTodo.todoId,
          )
          const submitted = yield* submitPublicCompletionCorrectionEffect(
            activeTodo.todoId,
            "Fixed@Example.com",
          )
          const todo = yield* db.getTodoById(activeTodo.todoId)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )

          return { activeTodo, correction, processState, submitted, todo }
        }),
      )

      expect(result.correction).toMatchObject({
        todoId: result.activeTodo.todoId,
        correctedEmail: "wrong@example.com",
        failureReason: "Recipient address rejected",
      })
      expect(result.submitted).toMatchObject({
        todoId: result.activeTodo.todoId,
        correctedEmail: "fixed@example.com",
      })
      expect(result.todo?.deleted).toBe(false)
      expect(result.todo?.correctionRequiredAt).toBeNull()
      expect(result.processState?.state).toMatchObject({
        parentEmail: "fixed@example.com",
      })
      expect(enqueuedJobs).toHaveLength(4)
      expect(enqueuedJobs[0]).toMatchObject({
        queue: NOTIFICATION_DELIVERY_QUEUE,
        payload: {
          channel: "email",
          recipient: { email: "fixed@example.com" },
          publicTodo: { todoId: result.activeTodo.todoId },
        },
      })
      expect(enqueuedJobs[1]).toEqual({
        queue: TODO_EVENT_QUEUE,
        payload: { todoIds: [result.activeTodo.todoId] },
      })
      expect(enqueuedJobs[2]).toEqual({
        queue: PROCESS_EVENT_QUEUE,
        payload: { processId: result.activeTodo.processId },
      })
      expect(enqueuedJobs[3]).toEqual({
        queue: EXECUTION_EVENT_QUEUE,
        payload: { executionId: result.activeTodo.executionId },
      })
    })

    it("runs the full public completion correction lifecycle through notification delivery and provider-neutral callbacks", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const deliveredMessages: EmailMessage[] = []
      const emailDeliveryLayer =
        makeCapturedEmailDeliveryLayer(deliveredMessages)
      const seed = makePublicTodoOrganisation(
        `${db.name}-full-correction-${uniqueSuffix()}`,
        false,
        true,
      )

      const result = await runPublicTodoEffect(
        db,
        enqueuedJobs,
        seed.org,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { parentEmail: "wrong@example.com" },
          })
          const stepCompletionOps = yield* StepCompletionOperations
          const initialAttemptId =
            yield* stepCompletionOps.createPublicCompletionInvitationAttempt({
              todoId: activeTodo.todoId,
              recipientEmail: "wrong@example.com",
            })
          const oldToken = yield* makeToken(
            activeTodo.todoId,
            "wrong@example.com",
            initialAttemptId,
          )
          const initialPayload: NotificationDeliveryPayload = {
            channel: "email",
            recipient: {
              email: "wrong@example.com",
              displayName: "Wrong Recipient",
            },
            publicTodo: {
              todoId: activeTodo.todoId,
              processName: "Public Todo",
              stepName: "Complete",
              token: oldToken,
              expiresAt: "2026-04-07T10:00:00.000Z",
              publicCompletionInvitationAttemptId: initialAttemptId,
            },
          }

          yield* deliverNotificationPayload(
            initialPayload,
            "job-initial-public-completion",
          ).pipe(Effect.provide(emailDeliveryLayer))
          const initialMessage = deliveredMessages.find(
            (message) => message.to === "wrong@example.com",
          )
          if (initialMessage === undefined) {
            return yield* Effect.die(
              new Error("Expected email sender to capture initial invitation"),
            )
          }

          const failureCallbackResult =
            yield* applyPublicCompletionDeliveryCallback({
              status: "failed",
              deliveryId: "msg-recipient-failed",
              todoId: activeTodo.todoId,
              invitationAttemptId: initialAttemptId,
              providerMessageId: "message-1",
              failureKind: "recipient_address",
              failureReason: "Resend reported recipient_not_found",
            })
          const afterFailureTodo = yield* db.getTodoById(activeTodo.todoId)
          const afterFailureExecution = yield* db.getProcessExecutionStatus(
            activeTodo.executionId,
          )
          const afterFailureAttempts =
            yield* db.getPublicCompletionInvitationAttemptsByTodoId(
              activeTodo.todoId,
            )
          const correction = yield* queryPublicCompletionCorrectionEffect(
            activeTodo.todoId,
          )

          const submitted = yield* submitPublicCompletionCorrectionEffect(
            activeTodo.todoId,
            "Fixed@Example.com",
          )
          // The corrected recipient match makes email normalization explicit.
          const freshPayload = enqueuedJobs
            .map((job) => job.payload)
            .find(
              (payload): payload is PublicTodoNotificationDeliveryPayload =>
                isPublicTodoNotificationDeliveryPayload(payload) &&
                payload.recipient.email === "fixed@example.com" &&
                typeof payload.publicTodo.token === "string",
            )
          if (freshPayload === undefined) {
            return yield* Effect.die(
              new Error("Expected corrected public completion invitation job"),
            )
          }

          yield* deliverNotificationPayload(
            freshPayload,
            "job-corrected-public-completion",
          ).pipe(Effect.provide(emailDeliveryLayer))
          const freshAttemptId =
            freshPayload.publicTodo.publicCompletionInvitationAttemptId
          if (freshAttemptId === undefined) {
            return yield* Effect.die(
              new Error("Expected corrected invitation attempt id"),
            )
          }
          const correctedMessage = deliveredMessages.find(
            (message) => message.to === "fixed@example.com",
          )
          const invitationUrl = correctedMessage?.html?.match(
            /href="([^"]*\/public\/form\/[^"/]+)"/,
          )?.[1]
          if (invitationUrl === undefined) {
            throw new Error("Expected Public Form link in delivered invitation")
          }
          const deliveredToken = decodeURIComponent(
            new URL(invitationUrl).pathname.slice("/public/form/".length),
          )
          const afterCorrectionTodo = yield* db.getTodoById(activeTodo.todoId)
          const oldLinkResult = yield* completePublicTodoEffect(oldToken, {
            comment: "Stale",
          })
          const afterOldLink = yield* db.getTodoById(activeTodo.todoId)
          const newLinkResult = yield* completePublicTodoEffect(
            deliveredToken,
            { comment: "Done" },
          )
          const afterNewLink = yield* db.getTodoById(activeTodo.todoId)
          const externalParticipantIds =
            yield* db.getExternalParticipantIdsByEmail("fixed@example.com")
          const attempts =
            yield* db.getPublicCompletionInvitationAttemptsByTodoId(
              activeTodo.todoId,
            )

          return {
            activeTodo,
            afterCorrectionTodo,
            afterFailureAttempts,
            afterFailureExecution,
            afterFailureTodo,
            afterNewLink,
            afterOldLink,
            attempts,
            correctedMessage,
            correction,
            failureCallbackResult,
            externalParticipantIds,
            freshPayload,
            initialAttemptId,
            initialMessage,
            newLinkResult,
            oldLinkResult,
            submitted,
          }
        }),
      )

      expect(result.initialMessage.to).toBe("wrong@example.com")
      expect(result.failureCallbackResult._tag).toBe("CorrectionRequired")
      const failedAttempt = result.afterFailureAttempts.find(
        (attempt) => attempt.id === result.initialAttemptId,
      )
      expect(failedAttempt).toMatchObject({
        deliveryStatus: "failed",
        deliveryEventId: "msg-recipient-failed",
        deliveryFailureKind: "recipient_address",
      })
      expect(failedAttempt?.deliveryFailureReason).toContain(
        "recipient_not_found",
      )
      expect(result.afterFailureTodo).toMatchObject({
        deleted: false,
        failureReason: null,
      })
      expect(result.afterFailureTodo?.correctionRequiredAt).not.toBeNull()
      expect(result.afterFailureExecution).toMatchObject({
        finishedAt: null,
        abandonedAt: null,
      })
      expect(result.correction).toMatchObject({
        todoId: result.activeTodo.todoId,
        correctedEmail: "wrong@example.com",
      })
      expect(result.submitted).toMatchObject({
        todoId: result.activeTodo.todoId,
        correctedEmail: "fixed@example.com",
      })
      expect(result.freshPayload).toMatchObject({
        recipient: { email: "fixed@example.com" },
        publicTodo: { todoId: result.activeTodo.todoId },
      })
      if (result.correctedMessage === undefined) {
        throw new Error("Expected email sender to capture corrected invitation")
      }
      expect(result.correctedMessage.to).toBe("fixed@example.com")
      expect(result.afterCorrectionTodo).toMatchObject({
        deleted: false,
        correctionRequiredAt: null,
        failureReason: null,
      })
      expect(result.oldLinkResult).toMatchObject({
        todoId: result.activeTodo.todoId,
        status: "UNAVAILABLE",
      })
      expect(result.afterOldLink?.deleted).toBe(false)
      expect(result.newLinkResult).toMatchObject({
        todoId: result.activeTodo.todoId,
        status: "COMPLETED",
      })
      if (result.afterNewLink === null) {
        throw new Error(
          "Expected todo to exist after completing corrected link",
        )
      }
      expect(result.externalParticipantIds).toHaveLength(1)
      const [externalParticipantId] = result.externalParticipantIds
      if (externalParticipantId === undefined) {
        throw new Error("Expected corrected participant id")
      }
      expect(result.afterNewLink.deleted).toBe(true)
      expect(result.afterNewLink.completedByExternalParticipantId).toBe(
        externalParticipantId,
      )
      expect(result.attempts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: result.initialAttemptId,
            email: "wrong@example.com",
            deliveryStatus: "failed",
          }),
          expect.objectContaining({
            email: "fixed@example.com",
            providerSentTo: "fixed@example.com",
          }),
        ]),
      )
    })

    it("rejects old recipient links after correction and accepts the new recipient link", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makePublicTodoOrganisation(
        `${db.name}-stale-recipient-${uniqueSuffix()}`,
        false,
        true,
      )
      const result = await runPublicTodoEffect(
        db,
        enqueuedJobs,
        seed.org,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { parentEmail: "wrong@example.com" },
          })
          const stepCompletionOps = yield* StepCompletionOperations
          const oldAttemptId =
            yield* stepCompletionOps.createPublicCompletionInvitationAttempt({
              todoId: activeTodo.todoId,
              recipientEmail: "wrong@example.com",
            })
          const oldToken = yield* makeToken(
            activeTodo.todoId,
            "wrong@example.com",
            oldAttemptId,
          )
          yield* stepCompletionOps.enterPublicCompletionCorrectionRequired({
            todoId: activeTodo.todoId,
            invitationAttemptId: oldAttemptId,
            failureReason: "Recipient address rejected",
          })

          yield* submitPublicCompletionCorrectionEffect(
            activeTodo.todoId,
            "fixed@example.com",
          )
          const freshPayload = enqueuedJobs[0]?.payload
          if (
            typeof freshPayload !== "object" ||
            freshPayload === null ||
            !("publicTodo" in freshPayload) ||
            typeof freshPayload.publicTodo !== "object" ||
            freshPayload.publicTodo === null ||
            !("token" in freshPayload.publicTodo) ||
            typeof freshPayload.publicTodo.token !== "string"
          ) {
            throw new Error("Expected fresh public todo token job")
          }

          const oldLinkResult = yield* completePublicTodoEffect(oldToken, {
            comment: "Stale",
          })
          const afterOldLink = yield* db.getTodoById(activeTodo.todoId)
          const newLinkResult = yield* completePublicTodoEffect(
            freshPayload.publicTodo.token,
            { comment: "Done" },
          )
          const afterNewLink = yield* db.getTodoById(activeTodo.todoId)
          const externalParticipantIds =
            yield* db.getExternalParticipantIdsByEmail("fixed@example.com")

          return {
            activeTodo,
            afterNewLink,
            afterOldLink,
            externalParticipantIds,
            newLinkResult,
            oldLinkResult,
          }
        }),
      )

      expect(result.oldLinkResult).toMatchObject({
        todoId: result.activeTodo.todoId,
        status: "UNAVAILABLE",
      })
      expect(result.afterOldLink?.deleted).toBe(false)
      expect(result.newLinkResult).toMatchObject({
        todoId: result.activeTodo.todoId,
        status: "COMPLETED",
      })
      expect(result.afterNewLink?.deleted).toBe(true)
      expect(result.afterNewLink?.completedByExternalParticipantId).toBe(
        result.externalParticipantIds[0],
      )
    })
  })
}

it("reads and completes a persisted public Todo through GraphQL as the frontend service", async () => {
  const seed = makePublicTodoOrganisation(`graphql-${uniqueSuffix()}`)
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      sqliteDbCase.layer,
      NodeFileSystem.layer,
      OrganisationProviderTest(seed.org),
      makeQueueLayer([], true),
      LocalCedarAuthorizationLive.pipe(
        Layer.provide(LocalCedarConfigDefault()),
      ),
    ),
  )
  try {
    const { todoId } = await runtime.runPromise(
      seedActiveTodo(sqliteDbCase, {
        ...seed,
        organisation: seed.org,
        state: { child: "Alex" },
      }),
    )
    const token = await runtime.runPromise(makeToken(todoId))
    const system = await runtime.runPromise(systemSchema)
    const schema = transformSchemaWithAuthDirective(
      createSchema<UserContext>({
        typeDefs: [
          readFileSync(
            new URL(
              "../../../../packages/graphql-schema/graphql/rxdb.graphql",
              import.meta.url,
            ),
            "utf8",
          ),
          system.typeDefs,
        ],
        resolvers: system.resolvers,
      }),
      createResolverExecutor(runtime),
    )
    const execute = (source: string) =>
      graphql({
        schema,
        source,
        variableValues: { token },
        contextValue: makeContext(),
      })
    const query = `query($token: String!) {
      publicTodo(token: $token) { todoId status formMetadata { defaultValues requestData } }
    }`
    const active = await execute(query)
    expect(active.errors).toBeUndefined()
    expect(active.data).toMatchObject({
      publicTodo: {
        todoId,
        status: "ACTIVE",
        formMetadata: {
          requestData: {
            inaccessible: ["staff"],
            presentation: { comment: { label: "Comment for Alex" } },
          },
        },
      },
    })
    expect(JSON.stringify(active.data)).not.toContain("protected")
    const submitted = await execute(`mutation($token: String!) {
      completePublicTodo(token: $token, input: { comment: "Done" }) { todoId status }
    }`)
    expect(submitted.errors).toBeUndefined()
    expect(submitted.data).toEqual({
      completePublicTodo: { todoId, status: "COMPLETED" },
    })
    expect((await execute(query)).data).toEqual({
      publicTodo: { todoId, status: "COMPLETED", formMetadata: null },
    })
  } finally {
    await runtime.dispose()
  }
})

runSuite(sqliteDbCase)
if (runPostgresDbSpecs) {
  runSuite(postgresDbCase)
}

const externalMetricsIt =
  businessMetricsOtlpUrl && businessMetricsPrometheusUrl ? it : it.skip

externalMetricsIt(
  "exports real public submissions and Todo completions as external actions through dashboard queries",
  async () => {
    if (!businessMetricsOtlpUrl || !businessMetricsPrometheusUrl) {
      throw new Error("Business metrics integration endpoints are required")
    }
    const prefix = `external-${uniqueSuffix()}`
    const day = 86_400
    const midnight = Math.floor(Date.now() / (day * 1000)) * day
    const reader = new PeriodicExportingMetricReader({
      exporter: makeTimestampedMetricExporter(
        new OTLPMetricExporter({ url: businessMetricsOtlpUrl }),
        [
          (midnight - 2 * day + 60) * 1000,
          (midnight - day - 60) * 1000,
          (midnight - day + 60) * 1000,
          (midnight - 60) * 1000,
        ],
      ),
      exportIntervalMillis: 60_000,
    })
    const telemetry = NodeSdk.layer(() => ({
      resource: { serviceName: "external-action-integration" },
      metricReader: reader,
    }))
    const scopes = [
      {
        accountId: "111111111111",
        account: { name: "CustomerOne", scope: "customer" },
        project: `${prefix}-first`,
        environment: "development",
      },
      {
        accountId: "111111111111",
        account: { name: "CustomerOne", scope: "customer" },
        project: `${prefix}-first`,
        environment: "staging",
      },
      {
        accountId: "222222222222",
        account: { name: "CustomerTwo", scope: "customer" },
        project: `${prefix}-second`,
        environment: "production",
      },
      {
        accountId: "333333333333",
        account: { name: "PFConsole", scope: "internal" },
        project: `${prefix}-console`,
        environment: "production",
      },
      {
        accountId: "444444444444",
        project: `${prefix}-unclassified`,
        environment: "development",
      },
    ] satisfies BusinessMetricDimensionInput[]

    await Effect.runPromise(
      Effect.gen(function* () {
        for (let sample = 0; sample < 4; sample += 1) {
          for (const scope of scopes) {
            const seed = makePublicTodoOrganisation(uniqueSuffix())
            const unit = new OrgUnit(seed.org, "Embed", {
              name: "Embed",
              type: "department",
            })
            const role = new Role(unit, "employee", { name: "Employee" })
            const process = new Process(unit, "Submit", {
              name: "Submit",
              purpose: "Public analytics journey",
            })
            const form = new Form(process, "Submit", {
              role,
              embed: {
                externalParticipantEmailField: "email",
                sites: ["https://example.com"],
                thankYou: "Thanks",
              },
              form: () => ({ email: EmailField() }),
            })
            process.start(form).end()
            yield* Effect.gen(function* () {
              const todo = yield* seedActiveTodo(sqliteDbCase, {
                ...seed,
                organisation: seed.org,
              })
              const processPath = normalizePath(process.node.path)
              const processId =
                yield* sqliteDbCase.getProcessIdByPath(processPath)
              const executionId = `pex-${uniqueSuffix()}`
              const submit = (email: string) =>
                startProcess(
                  processId,
                  processPath,
                  normalizePath(form.node.path),
                  { email },
                  form.submissionEffectSchema,
                  form,
                  executionIdentity(makeContext()),
                  { executionId },
                )
              expect(
                Result.isFailure(yield* submit("invalid").pipe(Effect.result)),
              ).toBe(true)
              const queue = yield* QueueService
              const failingQueue: QueueService["Service"] = {
                ...queue,
                enqueue: (name) =>
                  Effect.fail(
                    new EnqueueError({
                      queue: name,
                      message: "Rollback public action",
                    }),
                  ),
              }
              expect(
                Result.isFailure(
                  yield* submit("parent@example.com").pipe(
                    Effect.provideService(QueueService, failingQueue),
                    Effect.result,
                  ),
                ),
              ).toBe(true)
              expect(
                yield* sqliteDbCase.getProcessStateByExecutionId(executionId),
              ).toBeNull()
              yield* submit("parent@example.com")
              yield* submit("parent@example.com") // existing logical-start replay protection

              const token = yield* makeToken(todo.todoId, "parent@example.com")
              expect(
                Result.isFailure(
                  yield* completePublicTodoEffect("invalid-token", {
                    comment: "Done",
                  }).pipe(Effect.result),
                ),
              ).toBe(true)
              expect(
                Result.isFailure(
                  yield* completePublicTodoEffect(token, { comment: 123 }).pipe(
                    Effect.result,
                  ),
                ),
              ).toBe(true)
              expect(
                Result.isFailure(
                  yield* completePublicTodoEffect(token, {
                    comment: "Done",
                  }).pipe(
                    Effect.provideService(QueueService, failingQueue),
                    Effect.result,
                  ),
                ),
              ).toBe(true)
              expect(
                (yield* (yield* StepCompletionOperations).queryTodoForCompletionById(
                  todo.todoId,
                ))?.completed,
              ).toBe(false)
              yield* completePublicTodoEffect(token, { comment: "Done" })
              yield* completePublicTodoEffect(token, { comment: "Replay" })

              // Old public capabilities lack email, but still represent external actions.
              const legacy = yield* seedActiveTodo(sqliteDbCase, {
                ...seed,
                organisation: seed.org,
              })
              const legacyToken = yield* makeToken(legacy.todoId)
              // Commit succeeds; external dispatch fails. The replay recovers dispatch only.
              expect(
                Result.isFailure(
                  yield* completePublicTodoEffect(legacyToken, {
                    comment: "Done",
                  }).pipe(
                    Effect.provideService(QueueService, {
                      ...failingQueue,
                      queueInTransaction: false,
                    }),
                    Effect.result,
                  ),
                ),
              ).toBe(true)
              expect(
                (yield* (yield* StepCompletionOperations).queryTodoForCompletionById(
                  legacy.todoId,
                ))?.completed,
              ).toBe(true)
              yield* completePublicTodoEffect(legacyToken, {
                comment: "Replay",
              }).pipe(
                Effect.provideService(QueueService, {
                  ...queue,
                  queueInTransaction: false,
                }),
              )

              // Staff completing a public-capable form is not an external action.
              const staff = yield* seedActiveTodo(sqliteDbCase, {
                ...seed,
                organisation: seed.org,
              })
              yield* completeStep(
                staff.todoId,
                { comment: "Staff completion" },
                seed.form,
                seed.form.submissionEffectSchema,
                executionIdentity(makeContext()),
              )
            }).pipe(
              Effect.provide(
                Layer.merge(
                  makePublicTodoLayer(sqliteDbCase, [], seed.org),
                  makeBusinessMetricDimensionsLayer(scope),
                ),
              ),
            )
          }
          yield* Effect.promise(() => reader.forceFlush())
        }
      }).pipe(Effect.provide(telemetry)),
    )

    const selector = `pf_business_external_actions_total{pf_project=~"${prefix}-.+"}`
    const totals = await queryPrometheusUntil({
      prometheusUrl: businessMetricsPrometheusUrl,
      query: selector,
      ready: (rows) =>
        rows.length === 6 &&
        rows.reduce((sum, row) => sum + Number(row.value[1]), 0) === 36,
      time: midnight - 60,
    })
    expect(
      Object.fromEntries(
        totals.map((row) => [
          `${row.metric["pf_account_name"]}|${row.metric["pf_environment"]}|${row.metric["pf_action"]}`,
          Number(row.value[1]),
        ]),
      ),
    ).toEqual({
      "CustomerOne|development|submission": 4,
      "CustomerOne|development|todo_completion": 8,
      "CustomerOne|staging|submission": 4,
      "CustomerOne|staging|todo_completion": 8,
      "CustomerTwo|production|submission": 4,
      "CustomerTwo|production|todo_completion": 8,
    })
    for (const row of totals) {
      expect(row.metric["pf_account_scope"]).toBe("customer")
      expect(row.metric["pf_account_id"]).toBe(
        row.metric["pf_account_name"] === "CustomerOne"
          ? "111111111111"
          : "222222222222",
      )
      expect(
        Object.keys(row.metric)
          .filter((key) => key.startsWith("pf_"))
          .sort(),
      ).toEqual([
        "pf_account_id",
        "pf_account_name",
        "pf_account_scope",
        "pf_action",
        "pf_environment",
        "pf_project",
      ])
      expect(JSON.stringify(row)).not.toContain("parent@example.com")
      expect(JSON.stringify(row)).not.toContain("identity")
      expect(JSON.stringify(row)).not.toContain("human_session")
    }
    const { panels } = ES.decodeUnknownSync(
      ES.Struct({
        panels: ES.Array(
          ES.Struct({
            title: ES.String,
            targets: ES.Array(ES.Struct({ expr: ES.String })),
          }),
        ),
      }),
    )(
      await Bun.file(
        new URL(
          "../../grafana/dashboards/customer-process-starts.json",
          import.meta.url,
        ),
      ).json(),
    )
    for (const title of [
      "Daily external actions (UTC)",
      "External actions by project",
    ]) {
      const expression = panels.find((panel) => panel.title === title)
        ?.targets[0]?.expr
      if (!expression) throw new Error(`Missing ${title}`)
      for (const [account, project, environment, multiplier] of [
        [".*", `${prefix}-.+`, ".*", 3],
        ["CustomerOne", `${prefix}-first`, "staging", 1],
        ["CustomerTwo", `${prefix}-second`, "production", 1],
      ] as const) {
        const query = expression
          .replaceAll("$account", account)
          .replaceAll("$project", project)
          .replaceAll("$environment", environment)
          .replaceAll("$__range", "1d")
        const results = await queryPrometheusRangeUntil({
          prometheusUrl: businessMetricsPrometheusUrl,
          query,
          start: midnight - day,
          end: midnight,
          step: day,
          ready: (rows) =>
            rows.length ===
              (title === "Daily external actions (UTC)" ? 2 : 2 * multiplier) &&
            rows.every((row) => row.values.length === 2),
        })
        for (const row of results) {
          for (const [timestamp, value] of row.values) {
            expect(timestamp % day).toBe(0)
            // Prometheus extrapolates the 23h58m observed interval to 24h.
            expect(Number(value)).toBeCloseTo(
              (day / (day - 120)) *
                (row.metric["pf_action"] === "submission" ? 1 : 2) *
                (title === "Daily external actions (UTC)" ? multiplier : 1),
              2,
            )
          }
        }
      }
    }
  },
  { timeout: 60_000 },
)
