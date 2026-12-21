import { randomUUID } from "node:crypto"
import * as NodeSdk from "@effect/opentelemetry/NodeSdk"
import { NodeFileSystem } from "@effect/platform-node"
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http"
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics"
import {
  EnqueueError,
  type Payload,
  QueueService,
  SERVER_PLUGIN_HOST_INTERFACE_VERSION,
  WebhookCallbackHost,
  jobHandler,
  makeJobDispatcher,
} from "@processfocus/runtime"
import { eq } from "drizzle-orm"
import {
  Data,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  ManagedRuntime,
  Metric,
  Option,
  Ref,
  References,
  Result,
  Schema,
  SchemaGetter,
} from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { SqlError, UnknownError } from "effect/sql/SqlError"
import { TestClock } from "effect/testing"
import { buildSchema, defaultFieldResolver, graphql } from "graphql"
import { createSchema } from "graphql-yoga"
import {
  LocalCedarAuthorizationLive,
  LocalCedarConfig,
  LocalCedarConfigDefault,
} from "@pf/auth-local-cedar"
import {
  AnonymousPagePrincipal,
  Step as AuthStep,
  AuthorizationService,
  TriggerPrincipal,
} from "@pf/auth-policy"
import {
  type TransactionMode,
  concurrentTransactionCommitError,
  concurrentTransactionRequested,
  immediateTransactionRequested,
  transactionMode,
} from "@pf/db-info"
import * as sqliteSchema from "@pf/drizzle-sqlite"
import {
  CurrentProviderUser,
  FileField,
  FormDefault,
  ListField,
  LookupField,
  NumberFieldFrom,
  NumberFromString,
  ProviderUserField,
  TextBlock,
  TextField,
  TextFieldFrom,
  Wrapper,
} from "@pf/form-schema"
import {
  ExecutionCollectionOpsLive,
  SlaCalculationServiceLive,
  type UserContext,
  makeBusinessMetricDimensionsLayer,
  systemSchema,
} from "@pf/graphql-api"
import {
  CompletedJobOperations,
  EXECUTION_EVENT_QUEUE,
  FLOW_EXECUTION_QUEUE,
  FlowExecutionOperations,
  SYSTEM_STEP_EXECUTION_QUEUE,
  ScheduledFlowOperations,
  StepCompletionOperations,
  UserDetails,
  encodeDelegationAudit,
  getStartedSystemStepCompletedJobId,
} from "@pf/graphql-db-operations"
import {
  ExecutionIdConflictError,
  InputValidationError,
  NotAuthorized,
  StepCompletionConflictError,
} from "@pf/graphql-schema"
import {
  TRIGGER_START_QUEUE,
  makeServerPluginWebhookRouter,
  makeWebhookCallbackHost,
  systemStepExecutionHandler,
  triggerStartHandler,
} from "@pf/job-handler"
import { buildDynamicSchema } from "@pf/org-to-graphql-schema"
import {
  ConditionEvaluator,
  Form,
  FormSubmissionError,
  List,
  NodeStep,
  OrgUnit,
  Organisation,
  OrganisationProviderTest,
  Process,
  ProcessTrigger,
  Role,
  SystemStepExecutor,
  cronTriggers,
  makeConditionEvaluator,
  makeSystemStepExecutor,
  normalizePath,
  pathToPascalCase,
} from "@pf/process"
import {
  acceptScheduledEvent,
  completeTodo,
  completeTodoFromChat,
  inspectTodoForm,
  resolveAnonymousPage,
  startProcess as startProcessCommand,
  startTriggeredProcess,
} from "@pf/process-execution"
import {
  buildCronExecutionId,
  getCronBindingFingerprint,
  getCronScheduleFingerprint,
} from "@pf/process-execution/cron"
import {
  recoverPendingExternalCompletionEnqueues,
  recoverTriggerStarts,
} from "@pf/process-execution/recovery"
import { completeAsyncSystemStep } from "@pf/process-execution/worker"
import { TypedSqliteDrizzle } from "@pf/service-drizzle-sqlite"
import { withFormRules } from "../../../../packages/form-submission-schema/src"
import { transformSchemaWithAuthDirective } from "../../../../packages/graphql-api/src/lib/auth-directive-plugin"
import { dynamicSchema } from "../../../../packages/graphql-api/src/lib/dynamic-resolvers"
import { executionIdentity } from "../../../../packages/graphql-api/src/lib/execution-adapter"
import { DynamicSchemaConfig } from "../../../../packages/graphql-api/src/lib/graphql-api"
import { createResolverExecutor } from "../../../../packages/graphql-api/src/lib/resolver-utils"
import {
  completeStep,
  startProcess,
  startProcessExecution,
} from "../../../../packages/process-execution/src/lib/process-operations"
import { organisationCedarConfig } from "../services/organisation-cedar"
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
  makeAuthorizationLayer as makeBaseAuthorizationLayer,
  makeQueueLayer,
} from "../test-support/queue-auth-stubs"
import {
  makeContext,
  makeEmbeddedStartOrganisation,
  triggerQueries,
  triggerQueue,
} from "../test-support/trigger-runtime"
import { describe, expect, it } from "bun:test"

const uniqueSuffix = () => randomUUID().slice(0, 8)
const runPostgresDbSpecs =
  process.env["PF_RUNTIME_LOCAL_POSTGRES_DB_SPECS"] === "1"
const runDbEffect = <R, A, E, RExtra = never, REffect = never>(
  db: GraphqlDbCase<R>,
  enqueuedJobs: EnqueuedJob[],
  effect: Effect.Effect<A, E, REffect>,
  queueInTransaction = true,
  extraLayer?: Layer.Layer<RExtra, unknown, never>,
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mergeAll(
            db.layer,
            makeQueueLayer(enqueuedJobs, queueInTransaction),
          ),
          ...(extraLayer === undefined ? [] : [extraLayer]),
        ),
      ),
    ) as Effect.Effect<A, E, never>,
  )

class SimulatedCommitConflict extends Data.TaggedError(
  "SimulatedCommitConflict",
) {}

const makeConcurrentTestClient = (
  client: SqlClient.SqlClient,
  shouldConflict: (
    transactionAttempt: number,
    mode: TransactionMode,
  ) => boolean = () => false,
) => {
  let transactionAttempts = 0
  const withTransaction: SqlClient.SqlClient["withTransaction"] = (effect) =>
    Effect.gen(function* () {
      transactionAttempts += 1
      const transactionAttempt = transactionAttempts
      const concurrentRequested = yield* concurrentTransactionRequested
      const immediateRequested = yield* immediateTransactionRequested
      const mode =
        concurrentRequested && !immediateRequested ? "concurrent" : "immediate"
      const conflict =
        concurrentRequested && shouldConflict(transactionAttempt, mode)
      const bodyResult = yield* Ref.make(
        Option.none<Effect.Success<typeof effect>>(),
      )
      const commitError = new SqlError({
        reason: new UnknownError({
          message: "Failed to commit transaction",
          cause: new Error("Tursodb error: Write-write conflict"),
        }),
      })

      return yield* client
        .withTransaction(
          Effect.flatMap(transactionMode, (modeRef) =>
            modeRef ? Ref.set(modeRef, mode) : Effect.void,
          ).pipe(
            Effect.andThen(effect),
            Effect.tap((result) => Ref.set(bodyResult, Option.some(result))),
            Effect.tap(() =>
              conflict
                ? Effect.flatMap(concurrentTransactionCommitError, (ref) =>
                    ref ? Ref.set(ref, commitError) : Effect.void,
                  )
                : Effect.void,
            ),
            Effect.flatMap((result) =>
              conflict
                ? Effect.fail(new SimulatedCommitConflict())
                : Effect.succeed(result),
            ),
          ),
        )
        .pipe(
          Effect.catchTag("SimulatedCommitConflict", () =>
            Ref.get(bodyResult).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () =>
                    Effect.die(
                      new Error(
                        "Simulated commit conflict missing transaction result",
                      ),
                    ),
                  onSome: Effect.succeed,
                }),
              ),
            ),
          ),
        )
    })
  const concurrentClient = new Proxy(client, {
    get: (target, property, receiver) =>
      property === "withTransaction"
        ? withTransaction
        : Reflect.get(target, property, receiver),
  })

  return {
    client: concurrentClient,
    transactionAttempts: () => transactionAttempts,
  }
}

/** Process-ops defaults: allow step/todo/public completion; override flags as needed. */
const makeAuthorizationLayer = ({
  canModifyField = false,
  canActOnBehalfOf = false,
  canCompletePublicTodo = true,
}: {
  readonly canModifyField?: boolean
  readonly canActOnBehalfOf?: boolean
  readonly canCompletePublicTodo?: boolean
} = {}) =>
  makeBaseAuthorizationLayer({
    canCompleteStep: (principal) =>
      Effect.succeed(
        principal.uid.type !== "PF::PublicLink" || canCompletePublicTodo,
      ),
    canModifyField: () => Effect.succeed(canModifyField),
    canActOnBehalfOf: (_, _target, action) =>
      Effect.succeed(action === "selectSelf" || canActOnBehalfOf),
  })

const makeServiceAccountContext = (
  rolePath: string,
  orgUnitPath: string,
): UserContext => ({
  _requestTime: DateTime.makeUnsafe("2026-04-06T10:00:00.000Z"),
  _userDetails: {
    by: "ci-client",
    id: "ci-client",
  } as UserContext["_userDetails"],
  jwt: {
    mode: "access",
    type: "user",
    properties: {
      userId: "ci-client",
      clientId: "ci-client",
      roles: [rolePath],
      orgUnitPath,
      orgUnitId: orgUnitPath,
    },
    aud: "graphql-api",
    iss: "http://localhost:4020",
    sub: "ci-client",
    exp: 0,
    iat: 0,
  },
  userId: "ci-client",
})

it("authorizes GraphQL form reads and generated mutations on the actual Step and Todo", async () => {
  const db = sqliteDbCase
  const seed = makeOverlappingTodoOrganisation("process-permission")
  const lookupProcess = new Process(seed.org, "lookup", {
    name: "Lookup",
    purpose: "Check field authorization on a Step-bound lookup",
  })
  const role = new Role(seed.org, "Reader")
  const lookupForm = new Form(lookupProcess, "Select", {
    role,
    form: () => ({
      requestedFor: ProviderUserField(),
      area: LookupField({ label: "Area" }),
      city: LookupField({ label: "City" }),
    }),
  })
  lookupForm.lookups.area.setQuery(() => Effect.succeed([]))
  lookupForm.lookups.city
    .dependsOn([lookupForm.lookups.area])
    .setQuery(() => Effect.succeed([{ value: "city", label: "City" }]))
  lookupProcess.start(lookupForm).end()
  new List(seed.org, "requests", {
    name: "Requests",
    roles: [role],
    output: { id: Schema.String },
    query: () => Effect.succeed({ items: [], totalCount: 0 }),
    create: {
      form: () => ({ requestedFor: ProviderUserField() }),
      submit: ({ requestedFor }) => Effect.succeed(requestedFor),
    },
  })
  const cron = new Process(seed.org, "nightly", {
    name: "Nightly",
    purpose: "Check manual starts of a scheduled process",
    cron: { type: "daily", at: { hour: 2, minute: 0 } },
  })
  const sync = new NodeStep(cron, "Sync", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  cron.start(sync).end()

  const start = `start${pathToPascalCase(seed.processPath)}`
  const complete = `complete${pathToPascalCase(seed.givenNameStepPath)}`
  const wrongComplete = `complete${pathToPascalCase(seed.familyNameStepPath)}`
  const lookup = lookupForm.lookupQueryName("city")
  const completeGrants = [
    seed.startStepPath,
    seed.givenNameStepPath,
    seed.familyNameStepPath,
    lookupForm.node.path,
  ]
    .map(normalizePath)
    .map((path) => `PF::Step::${JSON.stringify(path)}`)
    .join(", ")
  const mutationFields = [start, complete, cron.startMutationName()]
    .map((name) => `PF::GraphQLField::"Mutation.${name}"`)
    .join(", ")
  const policies = `
    permit (principal in PF::Role::"/Administrator", action == PF::Action::"complete", resource == PF::Step::"/nightly/Sync");
    permit (principal == PF::ServiceAccount::"nightly-ci", action == PF::Action::"complete", resource == PF::Step::"/nightly/Sync")
    when { resource.startsProcess && !(context has todoId) };
    forbid (principal == PF::ProviderUser::"blocked@example.com", action == PF::Action::"complete", resource == PF::Step::"/nightly/Sync");
    permit (principal == PF::ProviderUser::"delegate@example.com", action == PF::Action::"complete", resource is PF::Step)
    when { context has todoId && context has assignedTo && context.assignedTo == PF::ProviderUser::"assignee@example.com" };
    forbid (principal == PF::ProviderUser::"blocked@example.com", action == PF::Action::"complete", resource is PF::Step)
    when { context has todoId };
    permit (principal is PF::ServiceAccount, action == PF::Action::"complete", resource is PF::Step)
    when {
      [PF::ServiceAccount::"domain-only", PF::ServiceAccount::"domain-denied"].contains(principal) &&
      [${completeGrants}].contains(resource) &&
      context has graphql && context.graphql.caller == "client" &&
      context.graphql.kind == "mutation" &&
      ["Mutation.${start}", "Mutation.${complete}", "Mutation.${lookupProcess.startMutationName()}"].contains(context.graphql.field)
    }
    unless { context has assignedTo };
    permit (principal in PF::Role::"/Reader", action == PF::Action::"create", resource == PF::List::"/requests");
    permit (principal == PF::ServiceAccount::"domain-only", action == PF::Action::"actOnBehalfOf", resource == PF::ProviderUser::"employee@example.com")
    when { resource has roles && resource.roles.contains(PF::Role::"${seed.rolePath}") && resource has orgUnit && resource.orgUnit == PF::OrgUnit::"${seed.orgUnitPath}" };
    permit (principal == PF::ServiceAccount::"field-only", action == PF::Action::"mutation", resource is PF::GraphQLField)
    when { [${mutationFields}].contains(resource) };
    forbid (principal == PF::ServiceAccount::"domain-denied", action == PF::Action::"complete", resource is PF::Step);
    forbid (principal == PF::ServiceAccount::"domain-only", action == PF::Action::"mutation", resource == PF::GraphQLField::"Mutation.${start}");
  `
  const cedar = LocalCedarAuthorizationLive.pipe(
    Layer.provide(
      Layer.effect(
        LocalCedarConfig,
        Effect.gen(function* () {
          const defaults = yield* LocalCedarConfig
          return {
            ...defaults,
            policiesText: [...defaults.policiesText, policies],
          }
        }),
      ).pipe(Layer.provide(LocalCedarConfigDefault())),
    ),
  )
  const orgLayer = OrganisationProviderTest(seed.org)
  const jobs: EnqueuedJob[] = []
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      db.layer,
      NodeFileSystem.layer,
      cedar,
      orgLayer,
      makeQueueLayer(jobs, true),
    ),
  )
  try {
    const { todoId, executionId, flowId, assignee } = await runtime.runPromise(
      Effect.gen(function* () {
        const todo = yield* seedActiveTodo(db, {
          organisation: seed.org,
          orgUnitPath: seed.orgUnitPath,
          rolePath: seed.rolePath,
          processPath: seed.processPath,
          startStepPath: seed.startStepPath,
          todoStepPath: seed.givenNameStepPath,
          state: { givenName: "Private" },
        })
        const assignee = yield* db.ensureProviderUser({
          id: "pu-assignee",
          email: "assignee@example.com",
          rolePaths: [seed.rolePath],
          orgUnitPath: seed.orgUnitPath,
        })
        return { ...todo, assignee }
      }),
    )
    const sdl = await runtime.runPromise(buildDynamicSchema())
    const generated = await runtime.runPromise(
      dynamicSchema.pipe(
        Effect.provideService(DynamicSchemaConfig, {
          schemaPath: "/generated.graphql",
        }),
        Effect.provideService(
          FileSystem.FileSystem,
          FileSystem.makeNoop({
            exists: () => Effect.succeed(true),
            readFileString: () => Effect.succeed(sdl),
          }),
        ),
      ),
    )
    const system = await runtime.runPromise(systemSchema)
    const typeDefs = `scalar DateTimeISO
        scalar JSON
        type FormMetadata { requestData: JSON }
        directive @auth(tag: String) on FIELD_DEFINITION
        input ListSortInput { field: String! }
        type CatalogPage { nodes: [CatalogProcess!]! }
        type CatalogProcess { path: String! }
        type Query {
          processes(page: Int! = 1, limit: Int! = 50, processPath: String, requireStartMutation: Boolean! = false): CatalogPage!
          formMetadata(stepPath: String!, todoId: ID): FormMetadata
          lookupSuggestions(stepPath: String!, field: String!): [LookupItem!]!
          lookupSelection(stepPath: String!, field: String!, value: String!, listCreate: Boolean): LookupItem
        }
        type LookupItem { value: String!, label: String! }
        ${generated.typeDefs}`
    const executor = createResolverExecutor(runtime)
    const schema = transformSchemaWithAuthDirective(
      createSchema<UserContext>({
        typeDefs,
        resolvers: {
          ...generated.resolvers,
          Query: {
            ...generated.resolvers.Query,
            processes: system.resolvers.Query?.["processes"],
            formMetadata: system.resolvers.Query?.["formMetadata"],
            lookupSuggestions: system.resolvers.Query?.["lookupSuggestions"],
            lookupSelection: system.resolvers.Query?.["lookupSelection"],
          },
        },
      }),
      executor,
    )
    expect(() =>
      transformSchemaWithAuthDirective(
        createSchema<UserContext>({
          typeDefs,
          resolvers: {
            ...generated.resolvers,
            Mutation: {
              ...generated.resolvers.Mutation,
              [start]: () => null,
            },
          },
        }),
        executor,
      ),
    ).toThrow(
      `@processPermission on Mutation.${start} requires a generated process command resolver`,
    )
    const machine = (clientId: string, userId = clientId): UserContext => {
      const context = makeServiceAccountContext(seed.rolePath, seed.orgUnitPath)
      return {
        ...context,
        _userDetails: { by: clientId, id: null },
        userId,
        jwt: {
          ...context.jwt!,
          sub: clientId,
          properties: { userId, clientId, roles: [] },
        },
      }
    }
    const execute = (source: string, contextValue: UserContext) =>
      graphql({ schema, source, contextValue })
    const startMutation = `mutation { ${start}(executionId: "pex-machine-start") { executionId } }`
    const completeTodoMutation = (id: string) =>
      `mutation { ${complete}(todoId: "${id}", input: { givenName: "Done" }) { stepPath } }`
    const completion = completeTodoMutation(todoId)
    const expectPending = async () =>
      expect(await runtime.runPromise(db.getTodoById(todoId))).toMatchObject({
        deleted: false,
      })

    for (const actor of ["field-only", "domain-denied"]) {
      const started = await execute(startMutation, machine(actor))
      expect(started.errors?.[0]?.message).toContain(
        "not authorized to start step",
      )
      expect(
        await runtime.runPromise(
          db.getProcessStateByExecutionId("pex-machine-start"),
        ),
      ).toBeNull()
      expect(
        (await execute(completion, machine(actor))).errors?.[0]?.extensions?.[
          "code"
        ],
      ).toBe("NotAuthorized")
      await expectPending()
    }
    const domain = machine("domain-only")
    expect((await execute(startMutation, domain)).data).toEqual({
      [start]: { executionId: "pex-machine-start" },
    })
    expect(
      (
        await execute(
          `mutation { ${wrongComplete}(todoId: "${todoId}", input: { familyName: "Done" }) { stepPath } }`,
          domain,
        )
      ).errors?.[0]?.extensions?.["code"],
    ).toBe("NotAuthorized")
    await expectPending()

    const assign = (
      assignedToProviderUserId: string | null,
      correctionRequiredAt: DateTime.Utc | null = null,
    ) =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* TypedSqliteDrizzle
          yield* sql
            .update(sqliteSchema.toDo)
            .set({ assignedToProviderUserId, correctionRequiredAt })
            .where(eq(sqliteSchema.toDo.id, todoId))
        }),
      )
    await assign(assignee)
    expect(
      (await execute(completion, domain)).errors?.[0]?.extensions?.["code"],
    ).toBe("NotAuthorized")
    const employee = makeContext(
      "employee@example.com",
      seed.rolePath,
      seed.orgUnitPath,
    )
    expect(
      (await execute(completion, employee)).errors?.[0]?.extensions?.["code"],
    ).toBe("NotAuthorized")
    const metadata = (
      actor: string | UserContext,
      stepPath = seed.givenNameStepPath,
      id = todoId,
    ) =>
      execute(
        `{ formMetadata(stepPath: "${stepPath}", todoId: "${id}") { requestData } }`,
        typeof actor === "string"
          ? makeContext(actor, seed.rolePath, seed.orgUnitPath)
          : actor,
      )
    for (const email of ["assignee@example.com", "delegate@example.com"]) {
      expect((await metadata(email)).data).toMatchObject({
        formMetadata: {
          requestData: { originalValues: { givenName: "Private" } },
        },
      })
    }
    const denied = await metadata("employee@example.com")
    expect(denied.data).toEqual({ formMetadata: null })
    expect(denied.errors?.[0]?.extensions["code"]).toBe("NotAuthorized")
    for (const result of [
      await metadata("assignee@example.com", seed.familyNameStepPath),
      await metadata("employee@example.com", seed.givenNameStepPath, "missing"),
    ]) {
      expect(result.data).toEqual(denied.data)
      expect(result.errors?.[0]?.message).toBe(denied.errors?.[0]?.message)
    }
    await expectPending()
    await assign(assignee, employee._requestTime)
    expect((await metadata("assignee@example.com")).data).toEqual(denied.data)
    await assign(null)
    expect((await metadata("blocked@example.com")).data).toEqual(denied.data)
    if (!employee.jwt || !("email" in employee.jwt.properties))
      throw new Error("Missing provider user fixture")
    const viewer: UserContext = {
      ...employee,
      jwt: {
        ...employee.jwt,
        type: "providerUser",
        properties: {
          ...employee.jwt.properties,
          delegation: {
            id: "dlg-view",
            generationId: "dsg-view",
            name: "viewer",
            expiresAt: 1_900_000_000_000,
            viewOnly: true,
          },
        },
      },
    }
    expect((await metadata(viewer)).data?.["formMetadata"]).toBeTruthy()
    expect(
      (await execute(completion, viewer)).errors?.[0]?.extensions["code"],
    ).toBe("NotAuthorized")
    await expectPending()
    expect((await execute(completion, domain)).data).toEqual({
      [complete]: { stepPath: seed.givenNameStepPath },
    })
    expect(await runtime.runPromise(db.getTodoById(todoId))).toMatchObject({
      deleted: true,
    })
    const otherTodoId = await runtime.runPromise(
      Effect.gen(function* () {
        const flows = yield* FlowExecutionOperations
        return yield* flows.insertToDo({
          processExecutionId: executionId,
          flowId,
          slaTargetAt: null,
          slaWarningAt: null,
          itemData: null,
        })
      }),
    )
    expect(
      (await execute(completeTodoMutation(otherTodoId), employee)).data,
    ).toEqual({
      [complete]: { stepPath: seed.givenNameStepPath },
    })

    const reader = makeContext(
      "assignee@example.com",
      "/Reader",
      seed.orgUnitPath,
    )
    const target = { value: "pu-assignee", label: "assignee@example.com" }
    const choices = `{ lookupSuggestions(stepPath: "/lookup/Select", field: "requestedFor") { value label }
      own: lookupSelection(stepPath: "/requests", listCreate: true, field: "requestedFor", value: "pu-assignee") { value label }
      other: lookupSelection(stepPath: "/requests", listCreate: true, field: "requestedFor", value: "employee@example.com") { value label }
      missing: lookupSelection(stepPath: "/requests", listCreate: true, field: "requestedFor", value: "absent") { value label } }`
    const suggestions = await execute(choices, reader)
    expect(suggestions.errors).toBeUndefined()
    expect(suggestions.data).toEqual({
      lookupSuggestions: [target],
      own: target,
      other: null,
      missing: null,
    })
    const noMatch = makeContext(
      "unknown@example.com",
      "/Reader",
      seed.orgUnitPath,
    )
    expect((await execute(choices, noMatch)).data).toEqual({
      lookupSuggestions: [],
      own: null,
      other: null,
      missing: null,
    })
    const submit = (value: string, actor: UserContext) =>
      execute(
        `mutation { ${lookupProcess.startMutationName()}(input: { area: "north", city: "city", requestedFor: "${value}" }) { executionId } }`,
        actor,
      )
    const client = machine("domain-only", "assignee@example.com")
    const rejected = await submit("assignee@example.com", client)
    expect(rejected.errors?.[0]?.extensions).toMatchObject({
      code: "NotAuthorized",
      action: "actOnBehalfOf",
    })
    expect(JSON.stringify(rejected)).not.toContain("assignee@example.com")
    expect(
      (await submit("employee@example.com", client)).errors,
    ).toBeUndefined()
    expect((await submit("pu-assignee", reader)).errors).toBeUndefined()
    const create = `mutation { createListItemRequests(input: { requestedFor: "assignee@example.com" }) }`
    expect((await execute(create, reader)).data).toEqual({
      createListItemRequests: "assignee@example.com",
    })
    await runtime.runPromise(
      Effect.gen(function* () {
        const sql = yield* TypedSqliteDrizzle
        yield* sql
          .update(sqliteSchema.providerUserRole)
          .set({ _deleted: true })
          .where(eq(sqliteSchema.providerUserRole.providerUserId, assignee))
      }),
    )
    for (const result of [
      await submit("pu-assignee", reader),
      await execute(create, reader),
    ]) {
      expect(result.errors?.[0]?.extensions).toMatchObject({
        code: "NotAuthorized",
        action: "actOnBehalfOf",
      })
    }

    const scheduledStart = (
      actor: UserContext,
      id: string,
      withoutWaiting = false,
    ) =>
      execute(
        `mutation { ${cron.startMutationName()}(executionId: "${id}", withoutWaiting: ${withoutWaiting}) { executionId } }`,
        actor,
      )
    const catalog = (actor: UserContext) =>
      execute(
        '{ processes(processPath: "/nightly", requireStartMutation: true) { nodes { path } } }',
        actor,
      )
    const admin = makeContext(
      "employee@example.com",
      "/Administrator",
      seed.orgUnitPath,
    )
    const blocked = makeContext(
      "blocked@example.com",
      "/Administrator",
      seed.orgUnitPath,
    )
    expect((await catalog(admin)).data).toEqual({
      processes: { nodes: [{ path: "/nightly" }] },
    })
    expect((await catalog(blocked)).data).toEqual({ processes: { nodes: [] } })
    const jobsBeforeDenials = jobs.length
    for (const actor of [
      employee,
      blocked,
      machine("field-only"),
      machine("scheduler"),
    ]) {
      expect(
        (await scheduledStart(actor, "pex-denied")).errors?.[0]?.message,
      ).toContain("not authorized to start step")
    }
    const ci = machine("nightly-ci")
    expect(
      (await scheduledStart(ci, "pex-denied", true)).errors?.[0]?.extensions?.[
        "action"
      ],
    ).toBe("skipScheduleWaits")
    expect(
      await runtime.runPromise(db.getProcessStateByExecutionId("pex-denied")),
    ).toBeNull()
    expect(jobs).toHaveLength(jobsBeforeDenials)
    for (const [actor, by, executionId] of [
      [admin, "employee@example.com", "pex-manual-admin"],
      [ci, "nightly-ci", "pex-manual-ci"],
    ] as const) {
      const result = await scheduledStart(actor, executionId)
      expect(result.errors).toBeUndefined()
      expect(result.data).toEqual({
        [cron.startMutationName()]: { executionId },
      })
      const [execution] = await runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* TypedSqliteDrizzle
          return yield* sql
            .select()
            .from(sqliteSchema.processExecution)
            .where(eq(sqliteSchema.processExecution.id, executionId))
        }),
      )
      expect(execution?.createdBy).toBe(by)
    }
    expect(
      (
        await execute(
          `{ ${lookup}(input: { area: "north" }) { value } }`,
          domain,
        )
      ).errors?.[0]?.message,
    ).toContain("no permission to use field")
  } finally {
    await runtime.dispose()
  }
})

const makeStartOrganisation = (suffix: string, systemStart = false) => {
  const org = new Organisation({ name: `Test Org ${suffix}` })
  const operations = new OrgUnit(org, `Operations ${suffix}`, {
    name: `Operations ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `start-${suffix}`, {
    name: `Start ${suffix}`,
    purpose: "Test process execution starts",
  })

  if (systemStart) {
    const hello = new NodeStep(process, "Hello", {
      input: () => Effect.succeed({}),
      output: {},
      execute: () => Effect.succeed({}),
    })
    process.start(hello).end()
    return {
      org,
      orgUnitPath: normalizePath(operations.node.path),
      rolePath: normalizePath(employee.node.path),
      processPath: normalizePath(process.node.path),
      startStepPath: normalizePath(hello.node.path),
    }
  }

  const submit = new Form(process, "Submit", {
    role: employee,
    form: () => ({}),
  })
  process.start(submit).end()
  return {
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

const makeTwoProcessStartOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Two Process Org ${suffix}` })
  const operations = new OrgUnit(org, `Operations ${suffix}`, {
    name: `Operations ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const firstProcess = new Process(operations, `start-a-${suffix}`, {
    name: `Start A ${suffix}`,
    purpose: "First process for execution-id conflict",
  })
  const secondProcess = new Process(operations, `start-b-${suffix}`, {
    name: `Start B ${suffix}`,
    purpose: "Second process for execution-id conflict",
  })
  const firstSubmit = new Form(firstProcess, "Submit", {
    role: employee,
    form: () => ({}),
  })
  const secondSubmit = new Form(secondProcess, "Submit", {
    role: employee,
    form: () => ({}),
  })
  firstProcess.start(firstSubmit).end()
  secondProcess.start(secondSubmit).end()

  return {
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    firstProcessPath: normalizePath(firstProcess.node.path),
    firstStartStepPath: normalizePath(firstSubmit.node.path),
    secondProcessPath: normalizePath(secondProcess.node.path),
    secondStartStepPath: normalizePath(secondSubmit.node.path),
  }
}

const makeRestrictedStartOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Restricted Start Org ${suffix}` })
  const operations = new OrgUnit(org, `Restricted Start Ops ${suffix}`, {
    name: `Restricted Start Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const manager = new Role(operations, "manager", { name: "Manager" })
  const process = new Process(operations, `restricted-start-${suffix}`, {
    name: `Restricted Start ${suffix}`,
    purpose: "Test restricted process starts",
  })
  const submit = new Form(process, "Submit", {
    role: employee,
    form: () => ({
      title: TextField(),
      requestedFor: ProviderUserField({
        default: CurrentProviderUser,
        permission: { modify: manager },
      }),
    }),
  })
  process.start(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

const makeWrappedRestrictedStartOrganisation = (suffix: string) => {
  const org = new Organisation({
    name: `Wrapped Restricted Start Org ${suffix}`,
  })
  const operations = new OrgUnit(
    org,
    `Wrapped Restricted Start Ops ${suffix}`,
    {
      name: `Wrapped Restricted Start Ops ${suffix}`,
      type: "department",
    },
  )
  const employee = new Role(operations, "employee", { name: "Employee" })
  const manager = new Role(operations, "manager", { name: "Manager" })
  const process = new Process(
    operations,
    `wrapped-restricted-start-${suffix}`,
    {
      name: `Wrapped Restricted Start ${suffix}`,
      purpose: "Test wrapped restricted process starts",
    },
  )
  const submit = new Form(process, "Submit", {
    role: employee,
    form: () => ({
      details: Wrapper({
        title: TextField(),
        requestedFor: ProviderUserField({
          default: CurrentProviderUser,
          permission: { modify: manager },
        }),
      }),
    }),
  })
  process.start(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    managerRolePath: normalizePath(manager.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

const makeOptionalSubmissionOrganisation = (
  suffix: string,
  defaultValue: string | undefined,
  lazy: boolean,
) => {
  const org = new Organisation({ name: `Optional submissions ${suffix}` })
  const operations = new OrgUnit(org, "ops", {
    name: "Operations",
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, "optional", {
    name: "Optional",
    purpose: "Verify submission contracts",
  })
  const children = {
    edit: TextField(),
    display: TextField({ readOnly: true }),
    help: TextBlock("Help"),
  }
  const fields = (resolved: string | undefined) => ({
    count: NumberFieldFrom(
      NumberFromString,
      resolved === undefined ? {} : { default: resolved },
    ).pipe(Schema.withDecodingDefaultType(Effect.succeed(5))),
    leaf: Schema.optional(TextField({ readOnly: true })),
    nested: Schema.optional(Schema.Struct(children)),
    list: Schema.optional(ListField(children)),
  })
  const start = new Form(process, "Start", {
    role: employee,
    form: Schema.Struct(fields(lazy ? undefined : defaultValue)),
    bindings: () => (lazy ? { count: { default: defaultValue } } : {}),
  })
  const flow = process.start(start)
  const complete = new Form(flow, "Complete", {
    role: employee,
    form: Schema.Struct(fields(lazy ? undefined : defaultValue)),
    bindings: () => (lazy ? { count: { default: defaultValue } } : {}),
  })
  flow.next(complete).end()
  return {
    org,
    start,
    complete,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(complete.node.path),
  }
}

const makeRuleStartOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Rule Start Org ${suffix}` })
  const operations = new OrgUnit(org, `Rule Start Ops ${suffix}`, {
    name: `Rule Start Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `rule-start-${suffix}`, {
    name: `Rule Start ${suffix}`,
    purpose: "Test form rule process starts",
  })
  const submit = new Form(process, "Submit", {
    role: employee,
    form: withFormRules(
      Schema.Struct({
        status: TextField(),
        details: Schema.optional(TextField()),
        disabledDefault: Schema.optional(TextField()),
        disabledRequired: Schema.optional(TextField()),
        section: Schema.optional(
          Schema.Struct({ inheritedDisabled: Schema.optional(TextField()) }),
        ),
        alwaysRequired: TextField(),
        choices: Wrapper({
          category: Schema.optional(Schema.Literals(["Member", "Guest"])),
        }),
        approvers: Schema.optional(ListField({ name: TextField() })),
      }),
      (value) => ({
        details: {
          hidden: value.status === "hide" || value.status === "hide-disabled",
          disabled: value.status === "hide-disabled",
          required: value.status === "show",
        },
        choices: {
          $self: {
            hidden: value.status === "hide-choice-wrapper",
            disabled: value.status === "disable-choice-wrapper",
          },
        },
        approvers: { required: value.status === "needs-list" },
        alwaysRequired: {
          ...(value.status === "loosen-static" ? { required: false } : {}),
          hidden: value.status === "invalid-model-state",
        },
        disabledDefault: { disabled: value.status === "disable-default" },
        disabledRequired: {
          disabled: value.status === "disable-required-missing",
          required: value.status === "disable-required-missing",
        },
        section: { disabled: value.status === "disable-section" },
      }),
    ),
    bindings: (_state, ctx) => ({
      disabledDefault: {
        default: ctx.process.startedAt ? "server default" : "unreachable",
      },
    }),
  })
  process.start(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

const makePartialDefaultsOrganisation = (suffix: string, lazy: boolean) => {
  const org = new Organisation({ name: `Partial defaults ${suffix}` })
  const operations = new OrgUnit(org, "ops", {
    name: "Operations",
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, "partial-defaults", {
    name: "Partial defaults",
    purpose: "Verify nested default precedence",
  })
  const fields = (editDefault: string | (() => string)) => ({
    mode: TextField(),
    section: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          edit: Schema.optional(TextField({ default: editDefault })),
          keep: Schema.optional(TextField({ default: "keep default" })),
          details: Schema.optional(TextField({ default: "details default" })),
        }),
      ),
    ),
    rows: Schema.optional(
      ListField({ edit: TextField() }, { default: [{ edit: "list default" }] }),
    ),
  })
  const definition = withFormRules(
    Schema.Struct(fields(lazy ? () => "edit default" : "edit default")),
    (value) => ({
      section: {
        edit: { disabled: value.mode === "locked" },
        details: { hidden: value.mode === "locked" },
      },
    }),
  )
  const start = new Form(process, "Start", {
    role: employee,
    form: definition,
  })
  const flow = process.start(start)
  const complete = new Form(flow, "Complete", {
    role: employee,
    form: definition,
  })
  flow.next(complete).end()
  return {
    org,
    start,
    complete,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(complete.node.path),
  }
}

const makeRuleTodoOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Rule Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `Rule Todo Ops ${suffix}`, {
    name: `Rule Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `rule-todo-${suffix}`, {
    name: `Rule Todo ${suffix}`,
    purpose: "Test form rule todo completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const submit = new Form(startFlow, "Submit", {
    role: employee,
    form: withFormRules(
      Schema.Struct({
        status: TextField(),
        details: Schema.optional(TextField()),
        originalOnly: Schema.optional(TextField()),
        disabledRequired: Schema.optional(TextField()),
        section: Schema.optional(
          Schema.Struct({ inheritedDisabled: Schema.optional(TextField()) }),
        ),
        alwaysRequired: TextField(),
        approvers: Schema.optional(
          ListField({
            name: TextField(),
            secret: Schema.optional(TextField()),
          }),
        ),
      }),
      (value) => ({
        details: {
          hidden: value.status === "hide" || value.status === "hide-disabled",
          disabled: value.status === "hide-disabled",
          required: value.status === "show",
        },
        approvers: {
          required: value.status === "needs-list",
          name: { disabled: value.status === "disable-list-child" },
          secret: { hidden: value.status === "hide" },
        },
        alwaysRequired: { hidden: value.status === "invalid-model-state" },
        originalOnly: { disabled: value.status === "disable-original" },
        disabledRequired: {
          disabled: value.status === "disable-required-missing",
          required: value.status === "disable-required-missing",
        },
        section: { disabled: value.status === "disable-section" },
      }),
    ),
    bindings: (_state, ctx) => ({
      originalOnly: { default: ctx.process.executionId },
    }),
  })
  startFlow.next(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(submit.node.path),
  }
}

const makeNestedRuleStartOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Nested Rule Start Org ${suffix}` })
  const operations = new OrgUnit(org, `Nested Rule Start Ops ${suffix}`, {
    name: `Nested Rule Start Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `nested-rule-start-${suffix}`, {
    name: `Nested Rule Start ${suffix}`,
    purpose: "Test nested form rule process starts",
  })
  const submit = new Form(process, "Submit", {
    role: employee,
    form: withFormRules(
      Schema.Struct({
        section: Schema.Struct({
          status: TextField(),
          details: Schema.optional(TextField()),
          alwaysRequired: TextField(),
        }),
      }),
      (value) => ({
        section: {
          $self: { hidden: value.section?.status === "hide-parent" },
          details: { hidden: value.section?.status === "hide-child" },
        },
      }),
    ),
  })
  process.start(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

const makeHiddenProviderUserRuleStartOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Hidden Provider Rule Org ${suffix}` })
  const operations = new OrgUnit(org, `Hidden Provider Rule Ops ${suffix}`, {
    name: `Hidden Provider Rule Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `hidden-provider-rule-${suffix}`, {
    name: `Hidden Provider Rule ${suffix}`,
    purpose: "Test hidden provider-user rule starts",
  })
  const submit = new Form(process, "Submit", {
    role: employee,
    form: withFormRules(
      Schema.Struct({
        status: TextField(),
        requestedFor: Schema.optional(ProviderUserField()),
      }),
      (value) => ({
        requestedFor: { hidden: value.status === "hide" },
      }),
    ),
  })
  process.start(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

const makeRestrictedTodoOrganisation = (suffix: string, shared = false) => {
  const org = new Organisation({ name: `Restricted Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `Restricted Todo Ops ${suffix}`, {
    name: `Restricted Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const manager = new Role(operations, "manager", { name: "Manager" })
  const process = new Process(operations, `restricted-todo-${suffix}`, {
    name: `Restricted Todo ${suffix}`,
    purpose: "Test restricted todo completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const schema = Schema.Struct({
    title: TextField(),
    requestedFor: ProviderUserField({
      default: CurrentProviderUser,
      permission: { modify: manager },
    }),
    restricted: Schema.optional(
      TextField({
        ...(shared ? { default: "private" } : {}),
        permission: { modify: manager },
      }),
    ),
    details: Schema.optional(TextField()),
  })
  const submit = new Form(startFlow, "Submit", {
    role: employee,
    ...(shared
      ? { browser: { entrypoint: "request.ts", exportName: "request" } }
      : {}),
    form: shared
      ? withFormRules(schema, (values) => ({
          details: {
            hidden: values.restricted !== undefined,
            required: values.requestedFor !== undefined,
          },
        }))
      : schema,
  })
  startFlow.next(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(submit.node.path),
  }
}

const makeWrappedRestrictedTodoOrganisation = (suffix: string) => {
  const org = new Organisation({
    name: `Wrapped Restricted Todo Org ${suffix}`,
  })
  const operations = new OrgUnit(org, `Wrapped Restricted Todo Ops ${suffix}`, {
    name: `Wrapped Restricted Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const manager = new Role(operations, "manager", { name: "Manager" })
  const process = new Process(operations, `wrapped-restricted-todo-${suffix}`, {
    name: `Wrapped Restricted Todo ${suffix}`,
    purpose: "Test wrapped restricted todo completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const submit = new Form(startFlow, "Submit", {
    role: employee,
    form: () => ({
      details: Wrapper({
        title: TextField(),
        requestedFor: ProviderUserField({
          default: CurrentProviderUser,
          permission: { modify: manager },
        }),
      }),
    }),
  })
  startFlow.next(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    managerRolePath: normalizePath(manager.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(submit.node.path),
  }
}

const makeNestedProviderUserTodoOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Nested Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `Nested Todo Ops ${suffix}`, {
    name: `Nested Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `nested-todo-${suffix}`, {
    name: `Nested Todo ${suffix}`,
    purpose: "Test nested provider user completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const submit = new Form(startFlow, "Submit", {
    role: employee,
    form: () => ({
      approvers: ListField({ requestedFor: ProviderUserField() }),
    }),
  })
  startFlow.next(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(submit.node.path),
  }
}

const makeUnionProviderUserTodoOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Union Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `Union Todo Ops ${suffix}`, {
    name: `Union Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `union-todo-${suffix}`, {
    name: `Union Todo ${suffix}`,
    purpose: "Test union provider user completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const submit = new Form(startFlow, "Submit", {
    role: employee,
    form: () => ({
      target: Schema.Union([
        Schema.Struct({
          kind: Schema.Literal("provider-user"),
          requestedFor: ProviderUserField(),
        }),
        Schema.Struct({
          kind: Schema.Literal("note"),
          requestedFor: TextField(),
        }),
      ]),
    }),
  })
  startFlow.next(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(submit.node.path),
  }
}

const makeForEachTodoOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `For Each Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `For Each Todo Ops ${suffix}`, {
    name: `For Each Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `for-each-todo-${suffix}`, {
    name: `For Each Todo ${suffix}`,
    purpose: "Test forEach todo completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const submit = new Form(startFlow, "Submit", {
    role: employee,
    forEach: { items: () => Effect.succeed([{ id: "item-1" }]) },
    form: () => ({ title: TextField() }),
  })
  startFlow.next(submit).end()

  return {
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(submit.node.path),
  }
}

const makeSupportingRoleStartOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Supporting Role Start Org ${suffix}` })
  const operations = new OrgUnit(org, `Supporting Role Start Ops ${suffix}`, {
    name: `Supporting Role Start Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const manager = new Role(operations, "manager", { name: "Manager" })
  const process = new Process(operations, `sr-start-${suffix}`, {
    name: `SR Start ${suffix}`,
    purpose: "Test supporting role completions",
  })
  const submit = new Form(process, "Submit", {
    role: employee,
    supportingRoles: [manager],
    form: () => ({ title: TextField() }),
  })
  process.start(submit).end()
  return {
    org,
    form: submit,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    supportingRolePath: normalizePath(manager.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

const makeSupportingRoleTodoOrganisation = (
  suffix: string,
  nullableChatFields = false,
) => {
  const org = new Organisation({ name: `Supporting Role Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `Supporting Role Todo Ops ${suffix}`, {
    name: `Supporting Role Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const manager = new Role(operations, "manager", { name: "Manager" })
  const process = new Process(operations, `sr-todo-${suffix}`, {
    name: `SR Todo ${suffix}`,
    purpose: "Test supporting role todo completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const fields = { title: TextField() }
  const submit = new Form(startFlow, "Submit", {
    role: employee,
    supportingRoles: [manager],
    form: Schema.Struct({
      ...fields,
      ...(nullableChatFields
        ? {
            items: Schema.NullOr(ListField({ name: TextField() })).annotate({
              [FormDefault]: null,
            }),
            choice: Schema.NullOr(Schema.Literals(["A", "B"])),
            evidence: Schema.NullOr(
              Schema.Struct({
                reason: TextField({ label: "Reason for supplying evidence" }),
                document: FileField({
                  label: "Document",
                  documentStore: { node: { path: "/documents" } },
                }),
              }),
            ),
          }
        : {}),
    }),
  })
  startFlow.next(submit).end()
  return {
    org,
    form: submit,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    supportingRolePath: normalizePath(manager.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    todoStepPath: normalizePath(submit.node.path),
  }
}

const makeOverlappingTodoOrganisation = (suffix: string) => {
  const org = new Organisation({ name: `Overlapping Todo Org ${suffix}` })
  const operations = new OrgUnit(org, `Overlapping Todo Ops ${suffix}`, {
    name: `Overlapping Todo Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `overlapping-todo-${suffix}`, {
    name: `Overlapping Todo ${suffix}`,
    purpose: "Test overlapping todo completions",
  })
  const start = new NodeStep(process, "Start", {
    input: () => Effect.succeed({}),
    output: {},
    execute: () => Effect.succeed({}),
  })
  const startFlow = process.start(start)
  const givenName = new Form(startFlow, "Given Name", {
    role: employee,
    form: () => ({ givenName: TextField() }),
  })
  const familyName = new Form(startFlow, "Family Name", {
    role: employee,
    form: () => ({ familyName: TextField() }),
  })
  startFlow.next(givenName).end()
  startFlow.next(familyName).end()

  return {
    org,
    givenName,
    familyName,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(start.node.path),
    givenNameStepPath: normalizePath(givenName.node.path),
    familyNameStepPath: normalizePath(familyName.node.path),
  }
}

const seedStartOrganisation = <R>(
  db: GraphqlDbCase<R>,
  suffix: string,
  systemStart = false,
) =>
  Effect.gen(function* () {
    const seed = makeStartOrganisation(suffix, systemStart)
    yield* db.storeOrganisation(seed.org)
    yield* db.ensureProviderUser({
      email: "employee@example.com",
      rolePaths: [seed.rolePath],
      orgUnitPath: seed.orgUnitPath,
    })
    const processId = yield* db.getProcessIdByPath(seed.processPath)
    const stepId = yield* db.getStepIdByPath(seed.startStepPath)
    return { ...seed, processId, stepId }
  })

const seedTwoProcessStartOrganisation = <R>(
  db: GraphqlDbCase<R>,
  suffix: string,
) =>
  Effect.gen(function* () {
    const seed = makeTwoProcessStartOrganisation(suffix)
    yield* db.storeOrganisation(seed.org)
    yield* db.ensureProviderUser({
      email: "employee@example.com",
      rolePaths: [seed.rolePath],
      orgUnitPath: seed.orgUnitPath,
    })
    const firstProcessId = yield* db.getProcessIdByPath(seed.firstProcessPath)
    const secondProcessId = yield* db.getProcessIdByPath(seed.secondProcessPath)
    return { ...seed, firstProcessId, secondProcessId }
  })

it("admits Weekly Access Review occurrences under current Cedar and converges with scheduler starts", async () => {
  const seed = makeEmbeddedStartOrganisation(uniqueSuffix())
  const { org } = seed
  const operations = new OrgUnit(org, "operations", {
    name: "Operations",
    type: "department",
  })
  let rejectReceipt = false
  const register = (
    stepName: string,
    hour = 9,
    owner = operations,
    inheritZone = false,
  ) => {
    const model = new Process(owner, "weekly-access-review", {
      name: "Weekly Access Review",
      purpose: "Review access",
      validateActivation: ({ kind }) =>
        kind === "receipt" && rejectReceipt
          ? Effect.fail(
              new FormSubmissionError({
                field: "",
                message: "Receipt rejected",
              }),
            )
          : Effect.void,
      cron: {
        type: "weekly",
        weekday: "monday",
        ...(inheritZone ? {} : { timeZone: "Pacific/Auckland" }),
        at: { hour, minute: 0 },
      },
    })
    const start = model.start(
      new NodeStep(model, stepName, {
        input: () => Effect.void,
        output: {},
        execute: () => Effect.succeed({}),
      }),
    )
    start.end()
    return start
  }
  const start = register("Check")
  expect(
    () => new ProcessTrigger(org, { type: "cron", name: "other", start }),
  ).toThrow("reserved")
  const processPath = "/operations/weekly-access-review"
  const triggerId = "cron:%2Foperations%2Fweekly-access-review"
  const principal = new TriggerPrincipal(triggerId)
  const target = {
    processPath,
    stepPath: `${processPath}/Check`,
    startsProcess: true,
    rolePath: null,
  }
  // Production monitor contract, independently of runtime manifest serialization.
  const event = {
    scheduleFingerprint:
      "c30af0ef58a3f97c88a74e002f271315477bce727a91fca21111b86b3ecc0cc0",
    scheduledFor: "2026-08-02T21:00:00Z",
  }
  const expected = "pex-6a6fafd0-c30a-40ef-98a3-f97c88a74e00"
  const cedar = (...files: string[]) =>
    LocalCedarAuthorizationLive.pipe(
      Layer.provide(organisationCedarConfig(org, files, [])),
      Layer.fresh,
    )
  await runDbEffect(
    sqliteDbCase,
    [],
    Effect.gen(function* () {
      yield* sqliteDbCase.storeOrganisation(org)
      const fs = yield* FileSystem.FileSystem
      const dir = yield* fs.makeTempDirectoryScoped()
      const policy = `${dir}/operators.cedar`
      const denial = `${dir}/deny.cedar`
      yield* fs.writeFileString(
        policy,
        // Reproduce a pre-cutover receipt with an explicit legacy grant.
        `permit(principal == PF::ProviderUser::"operator@example.com", action in [PF::Action::"view",PF::Action::"restart"], resource is PF::Execution);
         permit(principal == PF::ServiceAccount::"scheduler", action == PF::Action::"complete", resource == PF::Step::"${target.stepPath}")
         when { resource.startsProcess && !(context has todoId) };`,
      )
      yield* fs.writeFileString(
        denial,
        `forbid(principal == PF::Trigger::"${triggerId}", action == PF::Action::"complete", resource);`,
      )
      const manualDenial = `${dir}/manual-denial.cedar`
      yield* fs.writeFileString(
        manualDenial,
        'forbid(principal == PF::ServiceAccount::"scheduler", action == PF::Action::"complete", resource);',
      )
      const queue = yield* QueueService
      const deliver = Effect.gen(function* () {
        const job = Option.getOrThrow(
          yield* queue.rawClaim(TRIGGER_START_QUEUE, Duration.minutes(5)),
        )
        const execute = jobHandler(triggerStartHandler).execute(job)
        yield* Effect.all([execute, execute], { concurrency: 2 })
        yield* queue.acknowledge(job.jobId, job.receipt)
      })
      const accept = acceptScheduledEvent(event)
      for (const invalid of [
        { ...event, scheduledFor: "2026-08-02T21:01:00Z" },
        { ...event, scheduledFor: "2026-02-30T21:00:00Z" },
        { ...event, scheduleFingerprint: "a".repeat(64) },
        { ...event, startMutationName: "startOther" },
      ])
        expect(yield* Effect.flip(acceptScheduledEvent(invalid))).toBe(
          "binding",
        )
      expect(yield* Effect.all([accept, accept], { concurrency: 2 })).toEqual([
        expected,
        expected,
      ])
      yield* Effect.gen(function* () {
        const auth = yield* AuthorizationService
        const allowed = auth.canCompleteStep(principal, new AuthStep(target))
        expect(yield* allowed).toBe(true)
        expect(
          yield* auth.canCompleteStep(principal, new AuthStep(target), {
            todoId: "existing",
          }),
        ).toBe(false)
        expect(
          yield* auth.canCompleteStep(
            principal,
            new AuthStep({ ...target, stepPath: `${processPath}/Other` }),
          ),
        ).toBe(false)
        const { page, retry } = yield* triggerQueries(seed, expected)
        yield* deliver.pipe(Effect.provide(cedar(policy, denial)))
        expect(yield* page()).toMatchObject({
          nodes: [],
          triggerStarts: [
            {
              id: expected,
              triggerId,
              status: "Failed",
              error: expect.stringContaining("Cedar"),
            },
          ],
        })
        expect(yield* retry("operator")).toBe(true)
        yield* deliver.pipe(Effect.provide(cedar(policy, manualDenial)))
        yield* accept
        expect(yield* queue.rawClaim(TRIGGER_START_QUEUE)).toEqual(
          Option.none(),
        )
        const eventReference = "2026-08-02T21:00:00.000Z"
        expect(yield* page()).toMatchObject({
          nodes: [{ id: expected }],
          triggerStarts: [
            {
              id: expected,
              triggerId,
              eventReference,
              status: "Started",
              executionId: expected,
              retryCount: 1,
            },
          ],
        })
        const db = yield* TypedSqliteDrizzle
        const [execution] = yield* db
          .select()
          .from(sqliteSchema.processExecution)
        expect(execution?.createdBy).toBe(
          `pf:trigger:${JSON.stringify({ triggerId, eventReference })}`,
        )
        expect(
          (yield* sqliteDbCase.getProcessStateByExecutionId(expected))?.state,
        ).toEqual({})
        const schedulerId = "usr-scheduler"
        yield* db.insert(sqliteSchema.user).values({
          id: schedulerId,
          provider: "client_credentials",
          sub: "scheduler",
        })
        const legacy = (executionId: string) =>
          startProcessCommand({
            processPath,
            executionId,
            identity: {
              session: { clientId: "scheduler", userId: schedulerId },
              userId: schedulerId,
            },
          }).pipe(
            Effect.provideService(UserDetails, {
              by: schedulerId,
              id: schedulerId,
            }),
          )
        expect((yield* legacy(expected)).deduplicated).toBe(true)
        const next = yield* acceptScheduledEvent({
          ...event,
          scheduledFor: "2026-08-09T21:00:00Z",
        })
        expect(
          yield* Effect.flip(
            legacy(next).pipe(Effect.provide(cedar(policy, manualDenial))),
          ),
        ).toMatchObject({ _tag: "NotAuthorized" })
        expect(
          (yield* legacy(next).pipe(Effect.provide(cedar(policy, denial))))
            .deduplicated,
        ).toBe(false)
        const legacyRun = db
          .select()
          .from(sqliteSchema.processExecution)
          .where(eq(sqliteSchema.processExecution.id, next))
        rejectReceipt = true
        yield* deliver
        expect((yield* page()).triggerStarts).toContainEqual(
          expect.objectContaining({
            id: next,
            status: "Failed",
            canRetry: true,
            executionId: null,
          }),
        )
        expect((yield* legacyRun)[0]?.createdBy).toBe(schedulerId)
        rejectReceipt = false
        const nextQueries = yield* triggerQueries(seed, next)
        expect(yield* nextQueries.retry("operator")).toBe(true)
        yield* deliver
        expect((yield* legacyRun)[0]?.createdBy).toBe(
          `pf:trigger:${JSON.stringify({ triggerId, eventReference: "2026-08-09T21:00:00.000Z" })}`,
        )
        expect((yield* page()).triggerStarts).toContainEqual(
          expect.objectContaining({
            id: next,
            status: "Started",
            executionId: next,
          }),
        )
        expect((yield* page()).nodes).toHaveLength(2)
        const fresh = yield* acceptScheduledEvent({
          ...event,
          scheduledFor: "2026-08-16T21:00:00Z",
        })
        yield* deliver
        expect((yield* page()).triggerStarts).toContainEqual(
          expect.objectContaining({
            id: fresh,
            status: "Started",
            executionId: fresh,
          }),
        )
        const pendingEvent = {
          ...event,
          scheduledFor: "2026-08-23T21:00:00Z",
        }
        const pending = yield* acceptScheduledEvent(pendingEvent)
        operations.node.tryRemoveChild("weekly-access-review")
        const reloaded = Effect.gen(function* () {
          const current = yield* AuthorizationService
          return yield* current.canCompleteStep(principal, new AuthStep(target))
        })
        expect(yield* reloaded.pipe(Effect.provide(cedar()))).toBe(false)
        expect(yield* Effect.flip(accept)).toBe("binding")
        register("Check", 10)
        expect(yield* reloaded.pipe(Effect.provide(cedar()))).toBe(true)
        expect(yield* Effect.flip(accept)).toBe("binding")
        operations.node.tryRemoveChild("weekly-access-review")
        register("Replacement")
        const changedStep = yield* Effect.result(
          acceptScheduledEvent(pendingEvent),
        )
        yield* deliver.pipe(Effect.provide(cedar()))
        expect((yield* page()).triggerStarts).toContainEqual(
          expect.objectContaining({
            id: pending,
            status: "Failed",
            error: expect.stringContaining("binding"),
          }),
        )
        expect((yield* page()).nodes).toHaveLength(3)

        // Both zones have the same offset in December. An instant check alone
        // cannot distinguish this reload from the admitted schedule.
        operations.node.tryRemoveChild("weekly-access-review")
        register("Check", 9, operations, true)
        const london = new Organisation({
          name: "Reloaded",
          timeZone: "Europe/London",
        })
        register(
          "Check",
          9,
          new OrgUnit(london, "operations", {
            name: "Operations",
            type: "department",
          }),
          true,
        )
        const entry = cronTriggers(org)[0]!.entry
        const winter = {
          scheduleFingerprint: getCronBindingFingerprint(entry, org.timeZone),
          scheduledFor: "2026-12-14T09:00:00Z",
        }
        const winterId = yield* acceptScheduledEvent(winter)
        expect(winterId).toBe(
          buildCronExecutionId(
            winter.scheduledFor,
            getCronScheduleFingerprint(entry),
          ),
        )
        const reload = OrganisationProviderTest(london)
        yield* deliver.pipe(Effect.provide(reload))
        expect((yield* page()).triggerStarts).toContainEqual(
          expect.objectContaining({
            id: winterId,
            status: "Failed",
            error: expect.stringContaining("binding"),
            executionId: null,
          }),
        )
        expect(
          yield* Effect.flip(
            acceptScheduledEvent(winter).pipe(Effect.provide(reload)),
          ),
        ).toBe("binding")
        const changedZone = yield* Effect.result(
          acceptScheduledEvent({
            ...winter,
            scheduleFingerprint: getCronBindingFingerprint(
              entry,
              london.timeZone,
            ),
          }).pipe(Effect.provide(reload)),
        )
        expect([changedStep, changedZone]).toMatchObject([
          { failure: "binding" },
          { failure: "binding" },
        ])
      }).pipe(Effect.provide(cedar(policy)))
    }).pipe(
      Effect.scoped,
      Effect.provide(triggerQueue("sqlite")),
      Effect.provide(
        ExecutionCollectionOpsLive.pipe(
          Layer.provide(SlaCalculationServiceLive),
        ),
      ),
      Effect.provide(OrganisationProviderTest(org)),
      Effect.provide(NodeFileSystem.layer),
    ),
  )
})

it("accepts initial state rather than future output for a System Step trigger", async () => {
  const org = new Organisation({ name: "Trigger input" })
  const process = new Process(org, "Lookup", {
    name: "Lookup",
    purpose: "Resolve a reference",
  })
  const start = process.start(
    new NodeStep(process, "Fetch", {
      input: (state: { reference: string }) => Effect.succeed(state.reference),
      output: { found: Schema.Boolean },
      execute: () => Effect.succeed({ found: true }),
    }),
  )
  start.end()
  const trigger = new ProcessTrigger(org, {
    type: "event",
    name: "lookup",
    start,
  })
  // @ts-expect-error Result fields cannot replace the required initial state.
  startTriggeredProcess(trigger, { found: true }, "invalid")
  await runDbEffect(
    sqliteDbCase,
    [],
    Effect.gen(function* () {
      yield* sqliteDbCase.storeOrganisation(org)
      const started = yield* startTriggeredProcess(
        trigger,
        { reference: "123" },
        "lookup-1",
      )
      const state = yield* sqliteDbCase.getProcessStateByExecutionId(
        started.executionId,
      )
      expect(state?.state).toEqual({ reference: "123" })
    }).pipe(Effect.provide(OrganisationProviderTest(org))),
    true,
    LocalCedarAuthorizationLive.pipe(
      Layer.provide(organisationCedarConfig(org, [], [])),
    ),
  )
})

it("isolates Anonymous Page starts and drops a removed registration on reload", async () => {
  const org = new Organisation({ name: "Pages" })
  const role = new Role(org, "Staff")
  const page = (id: string, address: string) => {
    const process = new Process(org, id, {
      name: id,
      purpose: "Collect requests",
    })
    process
      .start(
        new Form(process, "Submit", {
          role,
          form: Schema.Struct({}),
          anonymousPage: { address, afterSubmit: "restart" },
        }),
      )
      .end()
    return process
  }
  const requests = page("Requests", "first")
  page("Feedback", "second")
  const principal = new AnonymousPagePrincipal("/Requests/Submit")
  const target = {
    processPath: "/Requests",
    stepPath: "/Requests/Submit",
    rolePath: "/Staff",
    startsProcess: true,
  }
  const step = new AuthStep(target)
  const cedar = () =>
    LocalCedarAuthorizationLive.pipe(
      Layer.provide(organisationCedarConfig(org, [], [])),
      Layer.fresh,
    )
  await runDbEffect(
    sqliteDbCase,
    [],
    Effect.gen(function* () {
      yield* sqliteDbCase.storeOrganisation(org)
      const auth = yield* AuthorizationService
      expect((yield* resolveAnonymousPage("first")).stepPath).toBe(
        target.stepPath,
      )
      expect(yield* auth.canCompleteStep(principal, step)).toBe(true)
      expect(
        yield* auth.canCompleteStep(principal, step, { todoId: "todo" }),
      ).toBe(false)
      expect(
        yield* auth.canCompleteStep(
          principal,
          new AuthStep({ ...target, startsProcess: false }),
        ),
      ).toBe(false)
      expect(
        yield* auth.canCompleteStep(
          principal,
          new AuthStep({
            ...target,
            processPath: "/Feedback",
            stepPath: "/Feedback/Submit",
          }),
        ),
      ).toBe(false)
      org.node.tryRemoveChild(requests.node.id)
      expect(
        yield* resolveAnonymousPage("first").pipe(Effect.flip),
      ).toMatchObject({ _tag: "NotAuthorized" })
      const reloaded = yield* AuthorizationService.pipe(Effect.provide(cedar()))
      expect(yield* reloaded.canCompleteStep(principal, step)).toBe(false)
    }).pipe(Effect.provide(OrganisationProviderTest(org))),
    true,
    cedar(),
  )
})

it("authorizes Process Trigger starts under current Cedar grants and records their origin", async () => {
  const org = new Organisation({ name: "Trigger starts" })
  const unit = new OrgUnit(org, "Support", {
    name: "Support",
    type: "department",
  })
  const process = new Process(unit, "Requests", {
    name: "Requests",
    purpose: "Start from events",
  })
  const role = new Role(unit, "Staff")
  const start = process.start(
    new Form(process, "Submit", {
      role,
      form: Schema.Struct({
        title: TextFieldFrom(Schema.String.check(Schema.isMinLength(1))),
        count: NumberFieldFrom(NumberFromString),
      }),
    }),
  )
  const next = start.next(
    new Form(process, "Review", { role, form: Schema.Struct({}) }),
  )
  next.end()
  const props = { type: "inbox", name: "support", start }
  new ProcessTrigger(org, { ...props, type: "webhook" })
  const trigger = new ProcessTrigger(org, props)
  expect(() => new ProcessTrigger(org, props)).toThrow()
  expect(
    () => new ProcessTrigger(org, { ...props, name: "other", start: next }),
  ).toThrow()
  expect(
    () => new ProcessTrigger(org, { ...props, name: "other:inbox" }),
  ).toThrow()
  const principal = new TriggerPrincipal("inbox:support")
  const target = {
    processPath: "/Support/Requests",
    stepPath: "/Support/Requests/Submit",
    startsProcess: true,
    rolePath: "/Support/Staff",
  }
  const step = new AuthStep(target)
  const cedar = (files: string[] = []) =>
    LocalCedarAuthorizationLive.pipe(
      Layer.provide(organisationCedarConfig(org, files, [])),
      Layer.fresh,
    )
  // @ts-expect-error Trigger submissions take the encoded field, not decoded state.
  startTriggeredProcess(trigger, { title: "Help", count: 25 }, "decoded")
  const submit = startTriggeredProcess(
    trigger,
    { title: "Help", count: "25", processPath: "/Other", principal: "SYSTEM" },
    "message-1",
  )
  await runDbEffect(
    sqliteDbCase,
    [],
    Effect.gen(function* () {
      yield* sqliteDbCase.storeOrganisation(org)
      const auth = yield* AuthorizationService
      expect(yield* auth.canCompleteStep(principal, step)).toBe(true)
      expect(
        yield* auth.canCompleteStep(principal, step, { todoId: "existing" }),
      ).toBe(false)
      expect(
        yield* auth.canCompleteStep(
          principal,
          new AuthStep({ ...target, startsProcess: false }),
        ),
      ).toBe(false)
      expect(
        yield* auth.canCompleteStep(
          principal,
          new AuthStep({ ...target, stepPath: "/Support/Requests/Review" }),
        ),
      ).toBe(false)
      expect(
        yield* startTriggeredProcess(
          trigger,
          { title: "", count: "25" },
          "invalid",
        ).pipe(Effect.flip),
      ).toMatchObject({ _tag: "InputValidationError" })
      for (const reference of [" ", "a".repeat(1025)]) {
        expect(
          yield* startTriggeredProcess(
            trigger,
            { title: "Help", count: "25" },
            reference,
          ).pipe(Effect.flip),
        ).toMatchObject({
          _tag: "InputValidationError",
          errors: [{ field: "eventReference" }],
        })
      }
      const started = yield* submit
      expect(started.processPath).toBe(target.processPath)
      expect(started.origin).toEqual({
        triggerId: "inbox:support",
        eventReference: "message-1",
      })
      const db = yield* TypedSqliteDrizzle
      const [execution] = yield* db
        .select()
        .from(sqliteSchema.processExecution)
        .where(eq(sqliteSchema.processExecution.id, started.executionId))
      expect(execution?.createdBy).toBe(
        'pf:trigger:{"triggerId":"inbox:support","eventReference":"message-1"}',
      )
      const [state] = yield* db
        .select()
        .from(sqliteSchema.processState)
        .where(eq(sqliteSchema.processState.id, execution!.processStateId))
      expect(state?.state).toEqual({ title: "Help", count: 25 })
      expect(state?.startedByRoleId).toBeNull()
      const flow = yield* sqliteDbCase.getFirstScheduledFlowForExecution(
        started.executionId,
      )
      expect(flow?.completedByRoleId).toBeNull()
      const fs = yield* FileSystem.FileSystem
      const dir = yield* fs.makeTempDirectoryScoped()
      const file = `${dir}/custom.cedar`
      yield* fs.writeFileString(
        file,
        'forbid (principal == PF::Trigger::"inbox:support", action == PF::Action::"complete", resource);',
      )
      yield* Effect.gen(function* () {
        const custom = yield* AuthorizationService
        expect(
          yield* custom.canCompleteStep(
            new TriggerPrincipal("webhook:support"),
            step,
          ),
        ).toBe(true)
        expect(yield* submit.pipe(Effect.flip)).toMatchObject({
          _tag: "NotAuthorized",
        })
      }).pipe(Effect.provide(cedar([file])))
      org.node.tryRemoveChild(trigger.node.id)
      expect(yield* submit.pipe(Effect.flip)).toMatchObject({
        _tag: "NotAuthorized",
      })
      const reloaded = yield* AuthorizationService.pipe(Effect.provide(cedar()))
      expect(yield* reloaded.canCompleteStep(principal, step)).toBe(false)
      const replacement = new ProcessTrigger(org, props)
      process
        .start(new Form(process, "Another", { role, form: Schema.Struct({}) }))
        .end()
      expect(
        yield* startTriggeredProcess(
          replacement,
          { title: "Help", count: "25" },
          "message-2",
        ).pipe(Effect.flip),
      ).toMatchObject({ _tag: "NotAuthorized" })
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(OrganisationProviderTest(org)),
    ),
    true,
    cedar(),
  )
})

it("persists delegated command starts with owner FKs and immutable generation audit", async () => {
  const seed = makeRestrictedStartOrganisation(`delegation-${uniqueSuffix()}`)
  const context = makeContext(
    "employee@example.com",
    seed.rolePath,
    seed.orgUnitPath,
  )
  if (!context.jwt || !("email" in context.jwt.properties))
    throw new Error("Missing provider user fixture")
  context.jwt = {
    ...context.jwt,
    type: "providerUser",
    properties: {
      ...context.jwt.properties,
      delegation: {
        id: "dlg-start",
        generationId: "dsg-start",
        name: "process-agent",
        expiresAt: 1_900_000_000_000,
      },
    },
  }
  const by = encodeDelegationAudit({
    version: 1,
    ownerUserId: "employee@example.com",
    ownerEmail: "employee@example.com",
    delegationId: "dlg-start",
    generationId: "dsg-start",
    name: "process-agent",
  })
  context._userDetails = { by, id: "employee@example.com" }
  await runDbEffect(
    sqliteDbCase,
    [],
    Effect.gen(function* () {
      yield* sqliteDbCase.storeOrganisation(seed.org)
      yield* sqliteDbCase.ensureProviderUser({
        email: "employee@example.com",
        rolePaths: [seed.rolePath],
        orgUnitPath: seed.orgUnitPath,
      })
      const started = yield* startProcessCommand({
        processPath: seed.processPath,
        input: { title: "Delegated request" },
        identity: executionIdentity(context),
      }).pipe(
        Effect.provideService(UserDetails, context._userDetails),
        Effect.provide(OrganisationProviderTest(seed.org)),
      )
      const db = yield* TypedSqliteDrizzle
      const executions = yield* db
        .select()
        .from(sqliteSchema.processExecution)
        .where(eq(sqliteSchema.processExecution.id, started.executionId))
      expect(executions[0]?.createdBy).toBe(by)
      const states = yield* db
        .select()
        .from(sqliteSchema.processState)
        .where(eq(sqliteSchema.processState.id, executions[0]!.processStateId))
      expect(states[0]?.startedByUserId).toBe("employee@example.com")
      expect(states[0]?.createdBy).toBe(by)
      const handoffs = yield* db
        .select()
        .from(sqliteSchema.scheduledFlow)
        .where(
          eq(
            sqliteSchema.scheduledFlow.processExecutionId,
            started.executionId,
          ),
        )
      expect(handoffs[0]?.createdBy).toBe(by)
    }),
    true,
    LocalCedarAuthorizationLive.pipe(Layer.provide(LocalCedarConfigDefault())),
  )
})

it("persists delegated Todo command completion and its outgoing handoff with owner FKs", async () => {
  const seed = makeRuleTodoOrganisation(`delegation-todo-${uniqueSuffix()}`)
  const context = makeContext(
    "employee@example.com",
    seed.rolePath,
    seed.orgUnitPath,
  )
  if (!context.jwt || !("email" in context.jwt.properties))
    throw new Error("Missing provider user fixture")
  context.jwt = {
    ...context.jwt,
    type: "providerUser",
    properties: {
      ...context.jwt.properties,
      delegation: {
        id: "dlg-todo",
        generationId: "dsg-todo",
        name: "todo-agent",
        expiresAt: 1_900_000_000_000,
      },
    },
  }
  const by = encodeDelegationAudit({
    version: 1,
    ownerUserId: "employee@example.com",
    ownerEmail: "employee@example.com",
    delegationId: "dlg-todo",
    generationId: "dsg-todo",
    name: "todo-agent",
  })
  context._userDetails = { by, id: "employee@example.com" }
  await runDbEffect(
    sqliteDbCase,
    [],
    Effect.gen(function* () {
      const active = yield* seedActiveTodo(sqliteDbCase, {
        organisation: seed.org,
        orgUnitPath: seed.orgUnitPath,
        rolePath: seed.rolePath,
        processPath: seed.processPath,
        startStepPath: seed.startStepPath,
        todoStepPath: seed.todoStepPath,
        state: {},
      })
      yield* completeTodo({
        todoId: active.todoId,
        input: { status: "hide", alwaysRequired: "present" },
        actor: { kind: "authenticated", identity: executionIdentity(context) },
      }).pipe(
        Effect.provideService(UserDetails, context._userDetails),
        Effect.provide(OrganisationProviderTest(seed.org)),
      )
      const db = yield* TypedSqliteDrizzle
      const todos = yield* db
        .select()
        .from(sqliteSchema.toDo)
        .where(eq(sqliteSchema.toDo.id, active.todoId))
      expect(todos[0]?.completedByUserId).toBe("employee@example.com")
      expect(todos[0]?.updatedBy).toBe(by)
      const state = yield* sqliteDbCase.getProcessStateByExecutionId(
        active.executionId,
      )
      expect(state?.state).toMatchObject({
        _completionIdentity: {
          [seed.todoStepPath]: {
            userId: "employee@example.com",
            email: "employee@example.com",
            rolePath: seed.rolePath,
          },
        },
      })
      const handoffs = yield* db
        .select()
        .from(sqliteSchema.scheduledFlow)
        .where(
          eq(sqliteSchema.scheduledFlow.processExecutionId, active.executionId),
        )
      expect(handoffs[0]?.createdBy).toBe(by)
    }),
    true,
    LocalCedarAuthorizationLive.pipe(Layer.provide(LocalCedarConfigDefault())),
  )
})

it("logs formMetadata for a completed Todo as a warning", async () => {
  const db = sqliteDbCase
  const seed = makeSupportingRoleTodoOrganisation(
    `completed-form-${uniqueSuffix()}`,
  )
  const context = makeContext(
    "employee@example.com",
    seed.rolePath,
    seed.orgUnitPath,
  )
  const logs: Array<ReturnType<typeof Logger.formatStructured.log>> = []
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      db.layer,
      NodeFileSystem.layer,
      OrganisationProviderTest(seed.org),
      makeQueueLayer([]),
      makeBaseAuthorizationLayer({
        canCompleteStep: () => Effect.succeed(true),
        canAccessField: () => Effect.succeed(true),
      }),
      Logger.layer([
        Logger.map(Logger.formatStructured, (entry) => {
          logs.push(entry)
        }),
      ]),
    ),
  )
  try {
    const { todoId } = await runtime.runPromise(
      Effect.gen(function* () {
        const todo = yield* seedActiveTodo(db, {
          ...seed,
          organisation: seed.org,
        })
        yield* completeStep(
          todo.todoId,
          { title: "Finished" },
          seed.form,
          seed.form.submissionEffectSchema,
          executionIdentity(context),
        )
        return todo
      }),
    )
    expect(await runtime.runPromise(db.getTodoById(todoId))).toMatchObject({
      deleted: true,
    })

    const { resolvers } = await runtime.runPromise(systemSchema)
    const schema = transformSchemaWithAuthDirective(
      createSchema<UserContext>({
        typeDefs: `
          directive @auth(tag: String) on FIELD_DEFINITION
          type Query { formMetadata(stepPath: String!, todoId: ID): FormMetadata }
          type FormMetadata { stepPath: String! }
        `,
        resolvers: {
          Query: { formMetadata: resolvers.Query?.["formMetadata"] },
        },
      }),
      createResolverExecutor(runtime),
    )
    logs.length = 0
    const result = await graphql({
      schema,
      source: `query($stepPath: String!, $todoId: ID!) {
        formMetadata(stepPath: $stepPath, todoId: $todoId) { stepPath }
      }`,
      contextValue: context,
      variableValues: { stepPath: seed.todoStepPath, todoId },
    })
    expect(result).toMatchObject({
      data: { formMetadata: null },
      errors: [
        {
          path: ["formMetadata"],
          extensions: {
            code: "NotAuthorized",
          },
        },
      ],
    })
    expect(logs.filter((entry) => entry.level === "ERROR")).toEqual([])
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: "WARN",
        message: [
          "GraphQL field failure",
          expect.objectContaining({
            field: "formMetadata",
            userId: context.userId,
          }),
        ],
      }),
    )
  } finally {
    await runtime.dispose()
  }
})

const runSuite = <R>(db: GraphqlDbCase<R>) => {
  describe(`startProcess and completeStep (${db.name})`, () => {
    for (const { label, hasFields, input } of [
      { label: "preserves no-input", hasFields: false, input: undefined },
      { label: "submits zero-field", hasFields: false, input: {} },
      {
        label: "validates field-bearing",
        hasFields: true,
        input: { title: "Request" },
      },
      {
        label: "rejects omitted-input field-bearing",
        hasFields: true,
        input: undefined,
      },
    ]) {
      it(`${label} form starts with an authored submission callback`, async () => {
        const org = new Organisation({ name: `Start hooks ${uniqueSuffix()}` })
        const operations = new OrgUnit(org, "Operations", {
          name: "Operations",
          type: "department",
        })
        const orgUnitPath = normalizePath(operations.node.path)
        const employee = new Role(operations, "Employee")
        const process = new Process(operations, "start-hooks", {
          name: "Start hooks",
          purpose: "Preserve no-input start behavior",
        })
        const fields: Schema.Struct.Fields = hasFields
          ? { title: TextField() }
          : {}
        const form = new Form(process, "Start", {
          role: employee,
          form: Schema.Struct(fields),
          onSubmit: () =>
            Effect.fail(
              new FormSubmissionError({ field: "", message: "Start hook ran" }),
            ),
        })
        process.start(form).end()
        const rolePath = normalizePath(employee.node.path)
        const processPath = normalizePath(process.node.path)
        const context = makeContext(
          "employee@example.com",
          rolePath,
          orgUnitPath,
        )
        const jobs: EnqueuedJob[] = []
        await runDbEffect(
          db,
          jobs,
          Effect.gen(function* () {
            yield* db.storeOrganisation(org)
            yield* db.ensureProviderUser({
              email: "employee@example.com",
              rolePaths: [rolePath],
              orgUnitPath,
            })
            const submit = Effect.gen(function* () {
              if (hasFields || input !== undefined)
                return yield* startProcessCommand({
                  processPath,
                  ...(input === undefined ? {} : { input }),
                  identity: executionIdentity(context),
                })

              // Exercise omission through the actual generated GraphQL adapter.
              const sdl = yield* buildDynamicSchema()
              const generated = yield* dynamicSchema.pipe(
                Effect.provide(
                  Layer.mergeAll(
                    Layer.succeed(DynamicSchemaConfig, {
                      schemaPath: "/tmp/opencode/start-hooks.graphql",
                    }),
                    Layer.succeed(
                      FileSystem.FileSystem,
                      FileSystem.makeNoop({
                        exists: () => Effect.succeed(true),
                        readFileString: () => Effect.succeed(sdl),
                      }),
                    ),
                  ),
                ),
              )
              const runtime =
                yield* Effect.context<
                  Effect.Services<ReturnType<typeof startProcessCommand>>
                >()
              const response = yield* Effect.promise(() =>
                graphql({
                  schema: buildSchema(
                    `scalar DateTimeISO\ntype Query { ready: Boolean }\n${sdl}`,
                  ),
                  source: `mutation { ${process.startMutationName()} { executionId } }`,
                  contextValue: context,
                  fieldResolver: (parent, args, ctx, info) => {
                    const entry =
                      info.parentType.name === "Mutation"
                        ? generated.resolvers?.Mutation?.[info.fieldName]
                        : undefined
                    const resolver = entry?.resolve ?? entry
                    return typeof resolver === "function"
                      ? Effect.runPromiseWith(runtime)(
                          resolver(parent, args, ctx, info),
                        )
                      : defaultFieldResolver(parent, args, ctx, info)
                  },
                }),
              )
              expect(response.errors).toBeUndefined()
              return response.data
            })
            const result = yield* submit.pipe(
              Effect.provide(OrganisationProviderTest(org)),
              Effect.provideService(UserDetails, context._userDetails),
              Effect.result,
            )
            const processId = yield* db.getProcessIdByPath(processPath)
            const states = yield* db.getProcessStatesByProcessId(processId)
            if (hasFields || input !== undefined) {
              expect(Result.isFailure(result)).toBe(true)
              if (Result.isFailure(result))
                expect(result.failure).toMatchObject({
                  _tag: "InputValidationError",
                })
              if (Result.isFailure(result) && input !== undefined)
                expect(result.failure).toMatchObject({
                  _tag: "InputValidationError",
                  errors: [{ field: "", message: "Start hook ran" }],
                })
              expect(states).toHaveLength(0)
              expect(jobs).toHaveLength(0)
            } else {
              if (Result.isFailure(result)) throw result.failure
              expect(Result.isSuccess(result)).toBe(true)
              expect(states).toHaveLength(1)
              expect(states[0]?.state).toEqual({})
              expect(
                jobs.some((job) => job.queue === FLOW_EXECUTION_QUEUE),
              ).toBe(true)
            }
          }),
          true,
          makeAuthorizationLayer(),
        )
      })
    }

    it("rejects explicit restricted start fields before writing process state", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedStartOrganisation(
        `${db.name}-restricted-start-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const error = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { title: "Request", requestedFor: "other@example.com" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processStates = yield* db.getProcessStatesByProcessId(processId)
          return { error, processStates }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.resource).toBe(`${seed.startStepPath}/requestedFor`)
      expect(result.processStates).toEqual([])
      expect(enqueuedJobs).toEqual([])
    })

    for (const lazy of [false, true]) {
      for (const phase of ["start", "completion"] as const) {
        for (const scenario of [
          {
            name: "partial object and replaced list",
            input: {
              mode: "edit",
              section: { edit: "client" },
              rows: [{ edit: "client row" }],
            },
            expected: {
              mode: "edit",
              section: {
                edit: "client",
                keep: "keep default",
                details: "details default",
              },
              rows: [{ edit: "client row" }],
            },
          },
          {
            name: "omitted nested keys and empty list",
            input: { mode: "edit", section: {}, rows: [] },
            expected: {
              mode: "edit",
              section: {
                edit: "edit default",
                keep: "keep default",
                details: "details default",
              },
              rows: [],
            },
          },
          {
            name: "explicit null without backfilling defaults",
            input: { mode: "edit", section: null, rows: [] },
            // Completion uses JSON Merge Patch: an explicit null deletes the existing key.
            expected:
              phase === "start"
                ? { mode: "edit", section: null, rows: [] }
                : { mode: "edit", rows: [] },
          },
          {
            name: "disabled original and hidden default",
            input: {
              mode: "locked",
              section: { edit: "tampered", details: "tampered" },
              rows: [],
            },
            expected: {
              mode: "locked",
              section: {
                edit: phase === "start" ? "edit default" : "original",
                keep: "keep default",
              },
              rows: [],
            },
          },
        ]) {
          it(`preserves ${lazy ? "lazy" : "static"} ${scenario.name} at ${phase}`, async () => {
            const seed = makePartialDefaultsOrganisation(uniqueSuffix(), lazy)
            const context = makeContext(
              "employee@example.com",
              seed.rolePath,
              seed.orgUnitPath,
            )
            const stored = await runDbEffect(
              db,
              [],
              Effect.gen(function* () {
                if (phase === "start") {
                  yield* db.storeOrganisation(seed.org)
                  yield* db.ensureProviderUser({
                    email: "employee@example.com",
                    rolePaths: [seed.rolePath],
                    orgUnitPath: seed.orgUnitPath,
                  })
                  const processId = yield* db.getProcessIdByPath(
                    seed.processPath,
                  )
                  const started = yield* startProcess(
                    processId,
                    seed.processPath,
                    seed.startStepPath,
                    scenario.input,
                    seed.start.submissionEffectSchema,
                    seed.start,
                    executionIdentity(context),
                  )
                  return yield* db.getProcessStateByExecutionId(
                    started.executionId,
                  )
                }
                const active = yield* seedActiveTodo(db, {
                  organisation: seed.org,
                  orgUnitPath: seed.orgUnitPath,
                  rolePath: seed.rolePath,
                  processPath: seed.processPath,
                  startStepPath: seed.startStepPath,
                  todoStepPath: seed.todoStepPath,
                  state: {
                    section: { edit: "original", details: "old hidden" },
                  },
                })
                yield* completeStep(
                  active.todoId,
                  scenario.input,
                  seed.complete,
                  seed.complete.submissionEffectSchema,
                  executionIdentity(context),
                )
                return yield* db.getProcessStateByExecutionId(
                  active.executionId,
                )
              }),
              true,
              makeAuthorizationLayer(),
            )
            expect(stored?.state).toEqual({
              ...scenario.expected,
              ...(phase === "completion"
                ? { _completionIdentity: expect.any(Object) }
                : {}),
            })
          })
        }
        for (const scenario of [
          {
            name: "resolved default",
            defaultValue: "12",
            input: {},
            expected: 12,
          },
          {
            name: "explicit input",
            defaultValue: "12",
            input: { count: "7" },
            expected: 7,
          },
          {
            name: "intrinsic fallback",
            defaultValue: undefined,
            input: {},
            expected: 5,
          },
          {
            name: "invalid default",
            defaultValue: "invalid",
            input: {},
            expected: undefined,
          },
          {
            name: "invalid input",
            defaultValue: "12",
            input: { count: "invalid" },
            expected: undefined,
          },
        ]) {
          it(`validates optional ${lazy ? "lazy" : "static"} ${scenario.name} at ${phase} and omits read-only client values`, async () => {
            const seed = makeOptionalSubmissionOrganisation(
              uniqueSuffix(),
              scenario.defaultValue,
              lazy,
            )
            const context = makeContext(
              "employee@example.com",
              seed.rolePath,
              seed.orgUnitPath,
            )
            const supplied = { edit: "ok", display: "client", help: "client" }
            const input = {
              ...scenario.input,
              leaf: "client",
              nested: supplied,
              list: [supplied, supplied],
            }
            expect(
              Schema.decodeUnknownSync(
                Schema.make<Schema.Codec<unknown>>(
                  seed.start.submissionEffectSchema.ast,
                ),
              )({}),
            ).toEqual({ count: 5 })
            const result = await runDbEffect(
              db,
              [],
              Effect.gen(function* () {
                if (phase === "start") {
                  yield* db.storeOrganisation(seed.org)
                  yield* db.ensureProviderUser({
                    email: "employee@example.com",
                    rolePaths: [seed.rolePath],
                    orgUnitPath: seed.orgUnitPath,
                  })
                  const processId = yield* db.getProcessIdByPath(
                    seed.processPath,
                  )
                  const started = yield* startProcess(
                    processId,
                    seed.processPath,
                    seed.startStepPath,
                    input,
                    seed.start.submissionEffectSchema,
                    seed.start,
                    executionIdentity(context),
                  ).pipe(Effect.result)
                  if (Result.isFailure(started)) {
                    expect(
                      yield* db.getProcessStatesByProcessId(processId),
                    ).toEqual([])
                    return started.failure
                  }
                  return (yield* db.getProcessStateByExecutionId(
                    started.success.executionId,
                  ))?.state
                }
                const active = yield* seedActiveTodo(db, {
                  organisation: seed.org,
                  orgUnitPath: seed.orgUnitPath,
                  rolePath: seed.rolePath,
                  processPath: seed.processPath,
                  startStepPath: seed.startStepPath,
                  todoStepPath: seed.todoStepPath,
                  state: {},
                })
                const completed = yield* completeStep(
                  active.todoId,
                  input,
                  seed.complete,
                  seed.complete.submissionEffectSchema,
                  executionIdentity(context),
                ).pipe(Effect.result)
                const stored = yield* db.getProcessStateByExecutionId(
                  active.executionId,
                )
                if (Result.isFailure(completed)) {
                  expect(stored?.state).toEqual({})
                  return completed.failure
                }
                return stored?.state
              }),
              true,
              makeAuthorizationLayer(),
            )
            if (scenario.expected === undefined)
              expect(result).toBeInstanceOf(InputValidationError)
            else
              expect(result).toEqual({
                ...(phase === "completion"
                  ? { _completionIdentity: expect.any(Object) }
                  : {}),
                count: scenario.expected,
                nested: { edit: "ok" },
                list: [{ edit: "ok" }, { edit: "ok" }],
              })
          })
        }
      }
    }

    it("defaults omitted CurrentProviderUser start fields before validation", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedStartOrganisation(
        `${db.name}-default-start-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { title: "Request" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          const processState = yield* db.getProcessStateByExecutionId(
            started.executionId,
          )
          return { processState, started }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.processState?.state).toEqual({
        title: "Request",
        requestedFor: "employee@example.com",
      })
      expect(result.started.deduplicated).toBe(false)
    })

    it("rejects explicit wrapped restricted start fields before writing process state", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeWrappedRestrictedStartOrganisation(
        `${db.name}-wrapped-restricted-start-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const error = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { title: "Request", requestedFor: "other@example.com" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processStates = yield* db.getProcessStatesByProcessId(processId)
          return { error, processStates }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.resource).toBe(`${seed.startStepPath}/requestedFor`)
      expect(result.processStates).toEqual([])
    })

    it("leaves CurrentProviderUser unresolved for service-account process starts", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedStartOrganisation(
        `${db.name}-service-start-${uniqueSuffix()}`,
      )
      const context = makeServiceAccountContext(seed.rolePath, seed.orgUnitPath)

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const error = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { title: "Request" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processStates = yield* db.getProcessStatesByProcessId(processId)
          return { error, processStates }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.error).toBeInstanceOf(InputValidationError)
      if (!(result.error instanceof InputValidationError)) {
        throw result.error
      }
      expect(
        result.error.errors.some((item) => item.field === "requestedFor"),
      ).toBe(true)
      expect(result.processStates).toEqual([])
    })

    it("rejects non-self provider-user targets during process start when actOnBehalfOf denies", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedStartOrganisation(
        `${db.name}-start-behalf-deny-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "other@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const error = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { title: "Request", requestedFor: "other@example.com" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processStates = yield* db.getProcessStatesByProcessId(processId)
          return { error, processStates }
        }),
        true,
        makeAuthorizationLayer({
          canModifyField: true,
          canActOnBehalfOf: false,
        }),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.action).toBe("actOnBehalfOf")
      expect(result.processStates).toEqual([])
    })

    it("recovers durable trigger starts through the authorised Executions query", async () => {
      let broken = true
      const seed = makeEmbeddedStartOrganisation(uniqueSuffix(), () => {
        if (broken) throw new Error("sensitive submission data")
        return Effect.void
      })
      const queueLayer = triggerQueue(db.name)
      const resolving = Deferred.makeUnsafe<void>()
      let calls = 0
      const registration = { type: "inbox", name: "support", start: seed.start }
      const trigger = new ProcessTrigger(seed.org, {
        ...registration,
        resolve: ({ eventReference }) => {
          if (eventReference === "filtered") return Effect.succeed(null)
          if (eventReference !== "temporary")
            return Effect.succeed({
              email: "sender@example.org",
              title: "Original",
            })
          calls++
          if (calls > 1) return Effect.fail("transient" as const)
          // A slow provider must enter bounded retry before the two-minute lease expires.
          return Deferred.succeed(resolving, undefined).pipe(
            Effect.andThen(Effect.sleep("3 minutes")),
            Effect.as(null),
          )
        },
      })
      const event = {
        eventReference: "email-1",
        source: { inbox: "support", thread: "original" },
      }
      const dispatcher = makeJobDispatcher({
        [TRIGGER_START_QUEUE]: jobHandler(triggerStartHandler),
      })
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-14T00:00:00Z")),
          )
          const queue = yield* QueueService
          const claim = queue
            .rawClaim(TRIGGER_START_QUEUE, Duration.minutes(5))
            .pipe(Effect.map(Option.getOrThrow))
          const deliver = Effect.gen(function* () {
            const job = yield* claim
            expect(yield* dispatcher.dispatch(job)).toEqual({
              kind: "acknowledge",
            })
            yield* queue.acknowledge(job.jobId, job.receipt)
          })
          yield* db.storeOrganisation(seed.org)
          const fs = yield* FileSystem.FileSystem
          const dir = yield* fs.makeTempDirectoryScoped()
          const { acceptTriggerEvent } = yield* makeWebhookCallbackHost
          const route = yield* makeServerPluginWebhookRouter
          const intake = Effect.suspend(
            () =>
              route(
                new Request("https://test/webhooks/inbox", { method: "POST" }),
              )!,
          )
          const policy = `${dir}/starts.cedar`
          yield* fs.writeFileString(
            policy,
            `
          permit(principal == PF::ProviderUser::"operator@example.com", action in [PF::Action::"view",PF::Action::"restart"], resource is PF::Execution);
          permit(principal == PF::ProviderUser::"viewer@example.com", action == PF::Action::"view", resource is PF::Execution);
        `,
          )
          const denial = `${dir}/deny.cedar`
          yield* fs.writeFileString(
            denial,
            'forbid(principal == PF::Trigger::"inbox:support", action == PF::Action::"complete", resource);',
          )
          const cedar = (files: string[]) =>
            LocalCedarAuthorizationLive.pipe(
              Layer.provide(organisationCedarConfig(seed.org, files, [])),
              Layer.fresh,
            )
          const sql = yield* SqlClient.SqlClient
          yield* sql`ALTER TABLE pf_trigger_start_attempt RENAME TO unavailable_attempts`
          expect((yield* intake).status).toBe(503)
          expect(yield* queue.rawClaim(TRIGGER_START_QUEUE)).toEqual(
            Option.none(),
          )
          yield* sql`ALTER TABLE unavailable_attempts RENAME TO pf_trigger_start_attempt`
          const accepted = intake.pipe(
            Effect.flatMap((response) => {
              expect(response.status).toBe(202)
              return Effect.promise(() => response.text())
            }),
          )
          const [id, duplicate] = yield* Effect.all([accepted, accepted], {
            concurrency: 2,
          })
          expect(duplicate).toBe(id)
          const lost = yield* claim
          yield* queue.acknowledge(lost.jobId, lost.receipt)
          expect(yield* queue.rawClaim(TRIGGER_START_QUEUE)).toEqual(
            Option.none(),
          )
          yield* Effect.gen(function* () {
            const { request, page, retry } = yield* triggerQueries(seed, id)
            // Queries for ordinary executions must not depend on trigger history.
            yield* sql`ALTER TABLE pf_trigger_start_attempt RENAME TO unavailable_attempts`
            expect(
              yield* request("operator", "{ executions { nodes { id } } }"),
            ).toMatchObject({ executions: { nodes: [] } })
            yield* sql`ALTER TABLE unavailable_attempts RENAME TO pf_trigger_start_attempt`
            expect((yield* page()).triggerStarts).toMatchObject([
              { id, status: "Pending" },
            ])
            expect((yield* page("outsider")).triggerStarts).toEqual([])
            // Lose the initial handoff; a later sweep must resume from storage.
            yield* TestClock.adjust("3 minutes")
            expect(yield* recoverTriggerStarts()).toBe(1)
            yield* deliver.pipe(Effect.provide(cedar([policy, denial])))
            expect((yield* page()).triggerStarts).toMatchObject([
              {
                id,
                status: "Failed",
                error: expect.stringContaining("Cedar"),
                canRetry: true,
              },
            ])
            expect(yield* retry("viewer")).toBe(false)
            seed.org.node.tryRemoveChild(trigger.node.id)
            expect(yield* retry("operator")).toBe(true)
            yield* deliver
            expect((yield* page()).triggerStarts).toMatchObject([
              { status: "Failed", error: expect.stringContaining("binding") },
            ])
            const fixed = new ProcessTrigger(seed.org, {
              ...registration,
              resolve: ({ source }) =>
                Effect.succeed({
                  email: "sender@example.org",
                  title: `Corrected ${source["thread"]}`,
                }),
            })
            expect(
              yield* acceptTriggerEvent(fixed, {
                ...event,
                source: { thread: "replacement" },
              }),
            ).toBe(id)
            expect(yield* retry("operator")).toBe(true)
            yield* deliver
            expect(yield* page()).toMatchObject({
              nodes: [],
              triggerStarts: [
                {
                  id,
                  status: "Failed",
                  canRetry: true,
                  error: expect.stringContaining("starting Step"),
                },
              ],
            })
            expect((yield* page()).triggerStarts[0].error).not.toContain(
              "sensitive",
            )
            broken = false
            expect(yield* retry("operator")).toBe(true)
            expect(yield* retry("operator")).toBe(false)
            const job = yield* claim
            // The original delivery reaches the worker after a recovery sweep.
            yield* TestClock.adjust("3 minutes")
            expect(yield* recoverTriggerStarts()).toBe(1)
            const replay = dispatcher.dispatch(job)
            yield* Effect.all([replay, replay], { concurrency: 2 }).pipe(
              Effect.provideService(QueueService, {
                ...queue,
                queueInTransaction: false,
                enqueue: (queue) =>
                  Effect.fail(
                    new EnqueueError({ queue, message: "handoff interrupted" }),
                  ),
              }),
            )
            yield* replay
            yield* queue.acknowledge(job.jobId, job.receipt)
            expect((yield* page()).nodes).toEqual([{ id }])
            yield* deliver
            expect(
              yield* recoverPendingExternalCompletionEnqueues.pipe(
                Effect.provideService(QueueService, {
                  ...queue,
                  queueInTransaction: false,
                }),
              ),
            ).toBe(1)
            expect(
              Option.isSome(yield* queue.rawClaim(FLOW_EXECUTION_QUEUE)),
            ).toBe(true)
            expect(yield* retry("operator")).toBe(false)
            expect(
              (yield* db.getProcessStateByExecutionId(id))?.state,
            ).toMatchObject({ title: "Corrected original" })
            expect(yield* page()).toMatchObject({
              nodes: [{ id }],
              triggerStarts: [
                {
                  id,
                  status: "Started",
                  executionId: id,
                  retryCount: 3,
                  source: event.source,
                },
              ],
            })
            seed.org.node.tryRemoveChild(fixed.node.id)
            const filter = new ProcessTrigger(seed.org, {
              ...registration,
              resolve: trigger.resolve!,
            })
            const excluded = acceptTriggerEvent(filter, {
              ...event,
              eventReference: "filtered",
            })
            yield* excluded
            yield* deliver
            yield* excluded
            expect(yield* queue.rawClaim(TRIGGER_START_QUEUE)).toEqual(
              Option.none(),
            )
            expect((yield* page()).triggerStarts).toHaveLength(1)
            yield* acceptTriggerEvent(filter, {
              ...event,
              eventReference: "temporary",
            })
            const fiber = yield* Effect.forkChild(deliver)
            yield* Deferred.await(resolving)
            yield* TestClock.adjust("95 seconds")
            yield* Fiber.join(fiber)
            expect(yield* recoverTriggerStarts()).toBe(0)
            expect((yield* page()).triggerStarts).toContainEqual(
              expect.objectContaining({ status: "Retrying" }),
            )
            for (const delay of [
              "11 seconds",
              "61 seconds",
              "301 seconds",
            ] as const) {
              yield* TestClock.adjust(delay)
              expect(yield* recoverTriggerStarts()).toBe(1)
              yield* deliver
              expect(yield* recoverTriggerStarts()).toBe(0)
            }
            yield* TestClock.adjust("1 hour")
            expect(yield* recoverTriggerStarts()).toBe(0)
            expect((yield* page()).triggerStarts).toContainEqual(
              expect.objectContaining({
                eventReference: "temporary",
                status: "Failed",
                retryCount: 3,
              }),
            )
          }).pipe(Effect.provide(cedar([policy])))
        }).pipe(
          Effect.scoped,
          Effect.provide(queueLayer),
          Effect.provide(TestClock.layer()),
          Effect.provide(
            ExecutionCollectionOpsLive.pipe(
              Layer.provide(SlaCalculationServiceLive),
            ),
          ),
          Effect.provide(
            OrganisationProviderTest(
              seed.org,
              undefined,
              undefined,
              undefined,
              undefined,
              [
                {
                  identity: "test.inbox",
                  hostInterfaceVersion: SERVER_PLUGIN_HOST_INTERFACE_VERSION,
                  webhooks: [
                    {
                      path: "/webhooks/inbox",
                      handle: () =>
                        Effect.gen(function* () {
                          const host = yield* WebhookCallbackHost
                          return yield* host.acceptTriggerEvent!(
                            trigger,
                            event,
                          ).pipe(
                            Effect.match({
                              onSuccess: (id) =>
                                new Response(id, { status: 202 }),
                              onFailure: () =>
                                new Response(null, { status: 503 }),
                            }),
                          )
                        }),
                    },
                  ],
                },
              ],
            ),
          ),
          Effect.provide(NodeFileSystem.layer),
          Effect.provide(db.layer),
        ) as Effect.Effect<void, unknown>,
      )
    }, 60000)

    it("keeps a triggered Embedded Form email as data without counting an external submission", async () => {
      const project = `trigger-${db.name}-${uniqueSuffix()}`
      const seed = makeEmbeddedStartOrganisation(project)
      const trigger = new ProcessTrigger(seed.org, {
        type: "inbox",
        name: "support",
        start: seed.start,
      })
      const input = { email: "sender@example.com", title: "Request" }
      const state = await runDbEffect(
        db,
        [],
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          const started = yield* startTriggeredProcess(
            trigger,
            input,
            "message-1",
          )
          return yield* db.getProcessStateByExecutionId(started.executionId)
        }),
        true,
        Layer.mergeAll(
          OrganisationProviderTest(seed.org),
          LocalCedarAuthorizationLive.pipe(
            Layer.provide(organisationCedarConfig(seed.org, [], [])),
          ),
          makeBusinessMetricDimensionsLayer({
            account: { name: "CustomerOne", scope: "customer" },
            accountId: "111111111111",
            project,
            environment: "development",
          }),
        ),
      )
      expect(state?.startedByExternalParticipantId).toBeNull()
      const metrics = (await Effect.runPromise(Metric.snapshot)).filter(
        (metric) => metric.attributes?.["pf_project"] === project,
      )
      expect(
        metrics.find((metric) => metric.id === "pf.business.process.starts")
          ?.attributes?.["pf_trigger"],
      ).toBe("automated")
      expect(
        metrics.some((metric) => metric.id === "pf.business.external.actions"),
      ).toBe(false)
      expect(state?.state).toEqual(input)
    })
    it("attributes embedded starts to the configured external email", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeEmbeddedStartOrganisation(
        `${db.name}-embedded-start-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { email: " Parent@Example.com ", title: "Request" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          const processState = yield* db.getProcessStateByExecutionId(
            started.executionId,
          )
          const externalParticipantIds =
            yield* db.getExternalParticipantIdsByEmail("parent@example.com")
          return { externalParticipantIds, processState }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.externalParticipantIds).toHaveLength(1)
      expect(result.processState?.startedByExternalParticipantId).toBe(
        result.externalParticipantIds[0],
      )
      expect(result.processState?.state).toEqual({
        email: "Parent@Example.com",
        title: "Request",
      })
    })

    it("sanitizes hidden stale values during process start", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-hidden-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "hide",
              details: "stale client value",
              alwaysRequired: "present",
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          const processState = yield* db.getProcessStateByExecutionId(
            started.executionId,
          )
          return processState
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        disabledDefault: "server default",
        status: "hide",
        alwaysRequired: "present",
      })
    })

    it("keeps hidden disabled start fields filtered", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-hidden-disabled-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "hide-disabled",
              details: "tampered client value",
              alwaysRequired: "present",
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(started.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        disabledDefault: "server default",
        status: "hide-disabled",
        alwaysRequired: "present",
      })
    })

    it("preserves disabled default values during process start", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-disabled-default-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "disable-default",
              disabledDefault: "tampered client value",
              alwaysRequired: "present",
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(started.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        status: "disable-default",
        disabledDefault: "server default",
        alwaysRequired: "present",
      })
    })

    it("rejects disabled required start fields without preservable values", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-disabled-required-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          return yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "disable-required-missing",
              disabledRequired: "tampered client value",
              alwaysRequired: "present",
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "disabledRequired",
        message: "Required",
      })
    })

    it.each(["hide-choice-wrapper", "disable-choice-wrapper"])(
      "ignores flattened Select input for %s",
      async (status) => {
        const enqueuedJobs: EnqueuedJob[] = []
        const seed = makeRuleStartOrganisation(
          `${db.name}-choice-${uniqueSuffix()}`,
        )
        const context = makeContext(
          "employee@example.com",
          seed.rolePath,
          seed.orgUnitPath,
        )
        const result = await runDbEffect(
          db,
          enqueuedJobs,
          Effect.gen(function* () {
            yield* db.storeOrganisation(seed.org)
            yield* db.ensureProviderUser({
              email: "employee@example.com",
              rolePaths: [seed.rolePath],
              orgUnitPath: seed.orgUnitPath,
            })
            const processId = yield* db.getProcessIdByPath(seed.processPath)
            const started = yield* startProcess(
              processId,
              seed.processPath,
              seed.startStepPath,
              { status, category: "Guest", alwaysRequired: "present" },
              seed.form.submissionEffectSchema,
              seed.form,
              executionIdentity(context),
            )
            return yield* db.getProcessStateByExecutionId(started.executionId)
          }),
          true,
          makeAuthorizationLayer(),
        )
        expect(result?.state).toMatchObject({
          status,
          alwaysRequired: "present",
        })
        expect(result?.state).not.toHaveProperty("category")
        expect(result?.state).not.toHaveProperty("choices")
      },
    )

    it("ignores inherited disabled child edits during process start", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-disabled-section-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "disable-section",
              section: { inheritedDisabled: "tampered client value" },
              alwaysRequired: "present",
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(started.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        disabledDefault: "server default",
        status: "disable-section",
        alwaysRequired: "present",
      })
    })

    it("ignores hidden stale provider-user targets during process start", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeHiddenProviderUserRuleStartOrganisation(
        `${db.name}-rule-start-hidden-provider-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          yield* db.ensureProviderUser({
            email: "other@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { status: "hide", requestedFor: "other@example.com" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(started.executionId)
        }),
        true,
        makeAuthorizationLayer({ canActOnBehalfOf: false }),
      )

      expect(result?.state).toEqual({ status: "hide" })
    })

    it("requires conditionally required fields from authoritative start rules", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-required-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const error = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { status: "show", alwaysRequired: "present" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processStates = yield* db.getProcessStatesByProcessId(processId)
          return { error, processStates }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.error).toBeInstanceOf(InputValidationError)
      if (!(result.error instanceof InputValidationError)) {
        throw result.error
      }
      expect(result.error.errors).toContainEqual({
        field: "details",
        message: "Required",
      })
      expect(result.processStates).toEqual([])
    })

    it("rejects whitespace-only conditionally required start fields", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-whitespace-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          return yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { status: "show", details: "   ", alwaysRequired: "present" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "details",
        message: "Required",
      })
    })

    it("rejects empty conditionally required arrays during process start", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-empty-array-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          return yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "needs-list",
              approvers: [],
              alwaysRequired: "present",
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "approvers",
        message: "Required",
      })
    })

    it("ignores tampered client rule state during process start", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-tamper-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          return yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "show",
              alwaysRequired: "present",
              details: "",
              rules: [{ target: ["details"], state: { hidden: true } }],
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "details",
        message: "Required",
      })
    })

    it("rejects effective required fields that are also hidden", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-conflict-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          return yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              status: "invalid-model-state",
              details: "not relevant",
              alwaysRequired: "present",
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "alwaysRequired",
        message: "Field cannot be required while hidden",
      })
    })

    it("does not let rules loosen static required start fields", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleStartOrganisation(
        `${db.name}-rule-start-static-required-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          return yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { status: "loosen-static" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "alwaysRequired",
        message: "Required",
      })
    })

    it("sanitizes nested hidden values without mutating submitted input", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeNestedRuleStartOrganisation(
        `${db.name}-nested-rule-start-hidden-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )
      const input = {
        section: {
          status: "hide-child",
          details: "stale nested value",
          alwaysRequired: "present",
        },
      }

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            input,
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          )
          const processState = yield* db.getProcessStateByExecutionId(
            started.executionId,
          )
          return processState
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        section: { status: "hide-child", alwaysRequired: "present" },
      })
      expect(input.section.details).toBe("stale nested value")
    })

    it("enforces executable normalized rules before persisting a direct start", async () => {
      const jobs: EnqueuedJob[] = []
      const org = new Organisation({ name: "Executable rules" })
      const unit = new OrgUnit(org, `executable-${uniqueSuffix()}`, {
        name: "Operations",
        type: "department",
      })
      const role = new Role(unit, "employee", { name: "Employee" })
      const manager = new Role(unit, "manager", { name: "Manager" })
      const process = new Process(unit, "request", {
        name: "Request",
        purpose: "Executable rules contract",
      })
      const schema = withFormRules(
        Schema.Struct({
          status: Schema.Trim,
          display: Wrapper({
            status: TextField({ readOnly: true }),
            nickname: TextField({ readOnly: true }),
            note: Schema.optional(TextField()),
          }),
          nickname: Schema.optional(TextField()),
          restricted: TextField({
            permission: { modify: manager },
            default: "private",
          }).pipe(Schema.withDecodingDefaultType(Effect.sync(() => "private"))),
          details: Schema.optional(TextField()),
          restrictedDetails: Schema.optional(TextField()),
          group: Wrapper({
            locked: Schema.optional(
              TextFieldFrom(
                Schema.String.pipe(
                  Schema.decodeTo(Schema.String, {
                    decode: SchemaGetter.transform((value) => `${value}!`),
                    encode: SchemaGetter.transform((value) =>
                      value.slice(0, -1),
                    ),
                  }),
                ),
                { default: "server value" },
              ),
            ),
          }),
        }),
        (values) => ({
          details: {
            hidden: values.status === "hide" || values.status === "conflict",
            required: values.status === "show" || values.status === "conflict",
          },
          restricted: { required: true },
          restrictedDetails: { required: values.restricted === "private" },
          group: { $self: { disabled: true } },
        }),
      )
      const form = new Form(process, "Submit", {
        role,
        form: schema,
        browser: { entrypoint: "request.ts", exportName: "request" },
      })
      process.start(form).end()
      const rolePath = normalizePath(role.node.path)
      const orgUnitPath = normalizePath(unit.node.path)
      const processPath = normalizePath(process.node.path)
      const context = makeContext("employee@example.com", rolePath, orgUnitPath)
      const result = await runDbEffect(
        db,
        jobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [rolePath],
            orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(processPath)
          const unauthorized = yield* startProcess(
            processId,
            processPath,
            normalizePath(form.node.path),
            { status: "hide", restricted: "forged" },
            form.submissionEffectSchema,
            form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          expect(unauthorized).toBeInstanceOf(NotAuthorized)
          const rejected = yield* startProcess(
            processId,
            processPath,
            normalizePath(form.node.path),
            { status: " show ", locked: "forged" },
            form.submissionEffectSchema,
            form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const conflict = yield* startProcess(
            processId,
            processPath,
            normalizePath(form.node.path),
            { status: "conflict", details: "draft" },
            form.submissionEffectSchema,
            form,
            executionIdentity(context),
          ).pipe(Effect.flip)
          expect(conflict).toBeInstanceOf(InputValidationError)
          if (conflict instanceof InputValidationError)
            expect(conflict.errors).toContainEqual({
              field: "details",
              message: "Field cannot be required while hidden",
            })
          expect(yield* db.getProcessStatesByProcessId(processId)).toEqual([])
          yield* startProcess(
            processId,
            processPath,
            normalizePath(form.node.path),
            {
              status: " hide ",
              nickname: "kept",
              details: "private",
              locked: "forged",
            },
            form.submissionEffectSchema,
            form,
            executionIdentity(context),
          )
          return {
            rejected,
            states: yield* db.getProcessStatesByProcessId(processId),
          }
        }),
        true,
        makeAuthorizationLayer(),
      )
      expect(result.rejected).toBeInstanceOf(InputValidationError)
      expect(result.states).toHaveLength(1)
      expect(result.states[0]?.state).toEqual({
        status: "hide",
        nickname: "kept",
        locked: "server value!",
        restricted: "private",
      })
    })

    it("rejects static required children hidden by parent rules", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeNestedRuleStartOrganisation(
        `${db.name}-nested-rule-start-conflict-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          return yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            {
              section: {
                status: "hide-parent",
                alwaysRequired: "present",
              },
            },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "section.alwaysRequired",
        message: "Field cannot be required while hidden",
      })
    })

    it("rejects explicit restricted completion fields before updating state", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-restricted-complete-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { title: "Request", requestedFor: "other@example.com" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.resource).toBe(`${seed.todoStepPath}/requestedFor`)
      expect(result.processState?.state).toEqual({})
      expect(enqueuedJobs).toEqual([])
    })

    it("evaluates completion rules only on accessible values and preserves protected originals", async () => {
      const jobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `shared-${uniqueSuffix()}`,
        true,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )
      const state = await runDbEffect(
        db,
        jobs,
        Effect.gen(function* () {
          const active = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { restricted: "original" },
          })
          yield* completeStep(
            active.todoId,
            { title: "Request", details: "visible" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(active.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )
      expect(state?.state).toEqual({
        _completionIdentity: expect.any(Object),
        title: "Request",
        details: "visible",
        restricted: "original",
        requestedFor: "employee@example.com",
      })
    })

    it("sanitizes hidden stale values during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-hidden-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: {
              details: "previous details",
              approvers: [
                { name: "previous approver", secret: "previous secret" },
              ],
            },
          })
          yield* completeStep(
            activeTodo.todoId,
            {
              status: "hide",
              details: "stale client value",
              approvers: [
                {
                  name: "first visible approver",
                  secret: "first hidden value",
                },
                {
                  name: "second visible approver",
                  secret: "second hidden value",
                },
              ],
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        _completionIdentity: expect.any(Object),
        originalOnly: expect.stringMatching(/^pex-/),
        status: "hide",
        approvers: [
          { name: "first visible approver" },
          { name: "second visible approver" },
        ],
        alwaysRequired: "present",
      })
    })

    it("keeps hidden disabled completion fields filtered", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-hidden-disabled-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { details: "original value" },
          })
          yield* completeStep(
            activeTodo.todoId,
            {
              status: "hide-disabled",
              details: "tampered client value",
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        originalOnly: expect.stringMatching(/^pex-/),
        status: "hide-disabled",
        _completionIdentity: expect.any(Object),
        alwaysRequired: "present",
      })
    })

    it("preserves original disabled values during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-disabled-original-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { originalOnly: "original value" },
          })
          yield* completeStep(
            activeTodo.todoId,
            {
              status: "disable-original",
              originalOnly: "tampered client value",
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        status: "disable-original",
        _completionIdentity: expect.any(Object),
        originalOnly: "original value",
        alwaysRequired: "present",
      })
    })

    it("persists a decorated default from the actual execution when a disabled field has no original", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-decorated-default-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: {},
          })
          yield* completeStep(
            activeTodo.todoId,
            {
              status: "disable-original",
              originalOnly: "tampered client value",
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return {
            executionId: activeTodo.executionId,
            stored: yield* db.getProcessStateByExecutionId(
              activeTodo.executionId,
            ),
          }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.stored?.state).toEqual({
        status: "disable-original",
        _completionIdentity: expect.any(Object),
        originalOnly: result.executionId,
        alwaysRequired: "present",
      })
    })

    it("rejects disabled required completion fields without preservable values", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-disabled-required-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          return yield* completeStep(
            activeTodo.todoId,
            {
              status: "disable-required-missing",
              disabledRequired: "tampered client value",
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "disabledRequired",
        message: "Required",
      })
    })

    it("preserves inherited disabled child values during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-disabled-section-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { section: { inheritedDisabled: "original value" } },
          })
          yield* completeStep(
            activeTodo.todoId,
            {
              status: "disable-section",
              section: { inheritedDisabled: "tampered client value" },
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        originalOnly: expect.stringMatching(/^pex-/),
        status: "disable-section",
        _completionIdentity: expect.any(Object),
        section: { inheritedDisabled: "original value" },
        alwaysRequired: "present",
      })
    })

    it("preserves disabled list item child values during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-disabled-list-child-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { approvers: [{ name: "original approver" }] },
          })
          yield* completeStep(
            activeTodo.todoId,
            {
              status: "disable-list-child",
              approvers: [{ name: "tampered approver" }],
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        originalOnly: expect.stringMatching(/^pex-/),
        status: "disable-list-child",
        _completionIdentity: expect.any(Object),
        approvers: [{ name: "original approver" }],
        alwaysRequired: "present",
      })
    })

    it("rejects extra disabled list item child values without preserved rows", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-disabled-list-extra-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            state: { approvers: [{ name: "original approver" }] },
          })
          return yield* completeStep(
            activeTodo.todoId,
            {
              status: "disable-list-child",
              approvers: [
                { name: "tampered approver" },
                { name: "extra tampered approver" },
              ],
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual(
        expect.objectContaining({ field: "approvers.1.name" }),
      )
    })

    it("rejects whitespace-only conditionally required fields during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-required-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          return yield* completeStep(
            activeTodo.todoId,
            { status: "show", details: "   ", alwaysRequired: "present" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "details",
        message: "Required",
      })
    })

    it("rejects empty conditionally required arrays during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-empty-array-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          return yield* completeStep(
            activeTodo.todoId,
            {
              status: "needs-list",
              approvers: [],
              alwaysRequired: "present",
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "approvers",
        message: "Required",
      })
    })

    it("ignores tampered client rule state during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-tamper-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          return yield* completeStep(
            activeTodo.todoId,
            {
              status: "show",
              details: "",
              alwaysRequired: "present",
              rules: [{ target: ["details"], state: { hidden: true } }],
            },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "details",
        message: "Required",
      })
    })

    it("rejects required fields hidden by rules during todo completion", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRuleTodoOrganisation(
        `${db.name}-rule-complete-conflict-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          return yield* completeStep(
            activeTodo.todoId,
            { status: "invalid-model-state", alwaysRequired: "present" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result).toBeInstanceOf(InputValidationError)
      if (!(result instanceof InputValidationError)) {
        throw result
      }
      expect(result.errors).toContainEqual({
        field: "alwaysRequired",
        message: "Field cannot be required while hidden",
      })
    })

    it("defaults omitted CurrentProviderUser completion fields before validation", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-default-complete-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          yield* completeStep(
            activeTodo.todoId,
            { title: "Request" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result?.state).toEqual({
        title: "Request",
        requestedFor: "employee@example.com",
        _completionIdentity: expect.any(Object),
      })
    })

    it("rejects explicit wrapped restricted completion fields before updating state", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeWrappedRestrictedTodoOrganisation(
        `${db.name}-wrapped-restricted-complete-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { title: "Request", requestedFor: "other@example.com" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.resource).toBe(`${seed.todoStepPath}/requestedFor`)
      expect(result.processState?.state).toEqual({})
    })

    it("leaves CurrentProviderUser unresolved for service-account step completions", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-service-complete-${uniqueSuffix()}`,
      )
      const context = makeServiceAccountContext(seed.rolePath, seed.orgUnitPath)

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { title: "Request" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.error).toBeInstanceOf(InputValidationError)
      if (!(result.error instanceof InputValidationError)) {
        throw result.error
      }
      expect(
        result.error.errors.some((item) => item.field === "requestedFor"),
      ).toBe(true)
      expect(result.processState?.state).toEqual({})
    })

    it("allows non-self provider-user targets when actOnBehalfOf permits", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-complete-behalf-allow-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          yield* db.ensureProviderUser({
            email: "other@example.com",
            id: "pu-other",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          yield* completeStep(
            activeTodo.todoId,
            { title: "Request", requestedFor: "pu-other" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer({
          canModifyField: true,
          canActOnBehalfOf: true,
        }),
      )

      expect(result?.state).toEqual({
        title: "Request",
        requestedFor: "pu-other",
        _completionIdentity: expect.any(Object),
      })
    })

    it("rejects non-self provider-user targets when actOnBehalfOf denies", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-complete-behalf-deny-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          yield* db.ensureProviderUser({
            email: "other@example.com",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { title: "Request", requestedFor: "other@example.com" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer({
          canModifyField: true,
          canActOnBehalfOf: false,
        }),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.action).toBe("actOnBehalfOf")
      expect(result.processState?.state).toEqual({})
    })

    it("rejects nested list provider-user targets when actOnBehalfOf denies", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeNestedProviderUserTodoOrganisation(
        `${db.name}-nested-behalf-deny-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          yield* db.ensureProviderUser({
            email: "other@example.com",
            id: "pu-other",
            rolePaths: [seed.rolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { approvers: [{ requestedFor: "pu-other" }] },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer({ canActOnBehalfOf: false }),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.action).toBe("actOnBehalfOf")
      expect(result.processState?.state).toEqual({})
    })

    it("does not authorize provider-user targets from non-matching union branches", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeUnionProviderUserTodoOrganisation(
        `${db.name}-union-non-provider-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          yield* completeStep(
            activeTodo.todoId,
            { target: { kind: "note", requestedFor: "free text" } },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          return yield* db.getProcessStateByExecutionId(activeTodo.executionId)
        }),
        true,
        makeAuthorizationLayer({ canActOnBehalfOf: false }),
      )

      expect(result?.state).toEqual({
        target: { kind: "note", requestedFor: "free text" },
        _completionIdentity: expect.any(Object),
      })
    })

    it("rejects clearing provider-user targets with an empty value", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-empty-provider-target-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { title: "Request", requestedFor: "" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer({
          canModifyField: true,
          canActOnBehalfOf: true,
        }),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.action).toBe("actOnBehalfOf")
      expect(result.error.message).toBe(
        "Provider user field requestedFor requires a non-empty value",
      )
      expect(result.processState?.state).toEqual({})
    })

    it("rejects roleless provider-user targets", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-roleless-provider-target-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          yield* db.ensureProviderUser({
            email: "other@example.com",
            rolePaths: [],
            orgUnitPath: seed.orgUnitPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { title: "Request", requestedFor: "other@example.com" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer({
          canModifyField: true,
          canActOnBehalfOf: true,
        }),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.action).toBe("actOnBehalfOf")
      expect(result.processState?.state).toEqual({})
    })

    it("rejects unknown provider-user targets", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeRestrictedTodoOrganisation(
        `${db.name}-unknown-provider-target-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "manager@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const error = yield* completeStep(
            activeTodo.todoId,
            { title: "Request", requestedFor: "unknown@example.com" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(Effect.flip)
          const processState = yield* db.getProcessStateByExecutionId(
            activeTodo.executionId,
          )
          return { error, processState }
        }),
        true,
        makeAuthorizationLayer({
          canModifyField: true,
          canActOnBehalfOf: true,
        }),
      )

      expect(result.error).toBeInstanceOf(NotAuthorized)
      if (!(result.error instanceof NotAuthorized)) {
        throw result.error
      }
      expect(result.error.action).toBe("actOnBehalfOf")
      expect(result.processState?.state).toEqual({})
    })

    it("retries the full completion after a state conflict", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const completionLogs: Array<Record<string, unknown>> = []
      const capturingLogger = Logger.make(({ message, fiber }) => {
        if (String(message) === "Completing step transaction") {
          completionLogs.push(fiber.getRef(References.CurrentLogAnnotations))
        }
      })
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-complete-retry-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const operations = yield* StepCompletionOperations
          let stateUpdateAttempts = 0
          const retryingOperations: StepCompletionOperations["Service"] = {
            ...operations,
            updateProcessStateIfUnchanged: (stateId, updatedAt, state) =>
              Effect.gen(function* () {
                stateUpdateAttempts += 1
                if (stateUpdateAttempts === 1) {
                  return { kind: "conflict" as const }
                }
                return yield* operations.updateProcessStateIfUnchanged(
                  stateId,
                  updatedAt,
                  state,
                )
              }),
          }

          const completed = yield* completeStep(
            todo.todoId,
            { title: "Request" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(
            Effect.provideService(StepCompletionOperations, retryingOperations),
            Effect.provide(Logger.layer([capturingLogger])),
            Effect.provideService(References.MinimumLogLevel, "Info"),
          )
          const processState = yield* db.getProcessStateByExecutionId(
            todo.executionId,
          )
          const scheduledFlowIds = yield* db.getScheduledFlowIdsForExecution(
            todo.executionId,
          )
          return {
            completed,
            processState,
            scheduledFlowIds,
            stateUpdateAttempts,
            todoId: todo.todoId,
          }
        }),
        false,
        makeAuthorizationLayer(),
      )

      expect(result.stateUpdateAttempts).toBe(2)
      expect(completionLogs).toEqual([
        {
          todoId: result.todoId,
          txMode: "immediate",
          completeStepAttempt: 1,
          completeStepRetryCount: 0,
        },
        {
          todoId: result.todoId,
          txMode: "immediate",
          completeStepAttempt: 2,
          completeStepRetryCount: 1,
        },
      ])
      expect(result.processState?.state).toEqual({
        title: "Request",
        _completionIdentity: expect.any(Object),
      })
      expect(result.scheduledFlowIds).toEqual([result.todoId])
      expect(enqueuedJobs).toHaveLength(4)
      expect(
        enqueuedJobs.filter((job) => job.queue === FLOW_EXECUTION_QUEUE),
      ).toHaveLength(1)
    })

    it("completes a double-submitted todo once", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-complete-double-submit-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const sqlClient = yield* SqlClient.SqlClient
          const concurrent = makeConcurrentTestClient(sqlClient)
          const complete = completeStep(
            todo.todoId,
            { title: "Request" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          const completions = yield* Effect.all([complete, complete], {
            concurrency: "unbounded",
          }).pipe(Effect.provideService(SqlClient.SqlClient, concurrent.client))
          const processState = yield* db.getProcessStateByExecutionId(
            todo.executionId,
          )
          const scheduledFlowIds = yield* db.getScheduledFlowIdsForExecution(
            todo.executionId,
          )
          return {
            completions,
            processState,
            scheduledFlowIds,
            transactionAttempts: concurrent.transactionAttempts(),
          }
        }),
        false,
        makeAuthorizationLayer(),
      )

      expect(result.completions).toHaveLength(2)
      expect(result.transactionAttempts).toBeGreaterThanOrEqual(2)
      expect(result.processState?.state).toEqual({
        title: "Request",
        _completionIdentity: expect.any(Object),
      })
      expect(result.scheduledFlowIds).toHaveLength(1)
      expect(enqueuedJobs).toHaveLength(4)
      expect(
        enqueuedJobs.filter((job) => job.queue === FLOW_EXECUTION_QUEUE),
      ).toHaveLength(1)
    })

    it("preserves both state patches from overlapping todo completions", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const completionLogs: Array<Record<string, unknown>> = []
      const capturingLogger = Logger.make(({ message, fiber }) => {
        if (String(message) === "Completing step transaction") {
          completionLogs.push(fiber.getRef(References.CurrentLogAnnotations))
        }
      })
      const seed = makeOverlappingTodoOrganisation(
        `${db.name}-overlapping-completions-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const firstTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.givenNameStepPath,
          })
          const secondFlowId = yield* db.getFlowIdByStepPaths(
            seed.startStepPath,
            seed.familyNameStepPath,
          )
          const flowOps = yield* FlowExecutionOperations
          const secondTodoId = yield* flowOps.insertToDo({
            processExecutionId: firstTodo.executionId,
            flowId: secondFlowId,
            slaTargetAt: null,
            slaWarningAt: null,
            itemData: null,
          })
          const operations = yield* StepCompletionOperations
          const sqlClient = yield* SqlClient.SqlClient
          const concurrent = makeConcurrentTestClient(
            sqlClient,
            (transactionAttempt) => transactionAttempt === 1,
          )
          const bothInitialStatesRead = yield* Deferred.make<void>()
          let initialStateReads = 0
          const overlappingOperations: StepCompletionOperations["Service"] = {
            ...operations,
            getProcessStateByTodoId: (todoId) =>
              operations.getProcessStateByTodoId(todoId).pipe(
                Effect.tap(() =>
                  Effect.gen(function* () {
                    initialStateReads += 1
                    if (initialStateReads === 2) {
                      yield* Deferred.succeed(bothInitialStatesRead, undefined)
                    }
                    if (initialStateReads <= 2) {
                      yield* Deferred.await(bothInitialStatesRead)
                    }
                  }),
                ),
              ),
          }

          const completions = yield* Effect.all(
            [
              completeStep(
                firstTodo.todoId,
                { givenName: "Ada" },
                seed.givenName,
                seed.givenName.submissionEffectSchema,
                executionIdentity(context),
              ),
              completeStep(
                secondTodoId,
                { familyName: "Lovelace" },
                seed.familyName,
                seed.familyName.submissionEffectSchema,
                executionIdentity(context),
              ),
            ],
            { concurrency: "unbounded" },
          ).pipe(
            Effect.provideService(
              StepCompletionOperations,
              overlappingOperations,
            ),
            Effect.provideService(SqlClient.SqlClient, concurrent.client),
            Effect.provide(Logger.layer([capturingLogger])),
            Effect.provideService(References.MinimumLogLevel, "Info"),
          )
          const processState = yield* db.getProcessStateByExecutionId(
            firstTodo.executionId,
          )
          return {
            completions,
            initialStateReads,
            processState,
            transactionAttempts: concurrent.transactionAttempts(),
          }
        }),
        false,
        makeAuthorizationLayer(),
      )

      expect(result.completions).toHaveLength(2)
      expect(result.transactionAttempts).toBeGreaterThanOrEqual(3)
      expect(completionLogs).toContainEqual(
        expect.objectContaining({
          txMode: "immediate",
          completeStepAttempt: 2,
          completeStepRetryCount: 1,
        }),
      )
      expect(result.initialStateReads).toBeGreaterThanOrEqual(3)
      expect(result.processState?.state).toEqual({
        givenName: "Ada",
        familyName: "Lovelace",
        _completionIdentity: expect.any(Object),
      })
      expect(enqueuedJobs).toHaveLength(8)
    })

    it("accepts a sequential replay of a completed todo", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-complete-replay-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const complete = () =>
            completeStep(
              todo.todoId,
              { title: "Request" },
              seed.form,
              seed.form.submissionEffectSchema,
              executionIdentity(context),
            )
          const first = yield* complete()
          const replayed = yield* complete()
          const processState = yield* db.getProcessStateByExecutionId(
            todo.executionId,
          )
          const scheduledFlowIds = yield* db.getScheduledFlowIdsForExecution(
            todo.executionId,
          )
          return { first, processState, replayed, scheduledFlowIds }
        }),
        false,
        makeAuthorizationLayer(),
      )

      expect(result.replayed).toEqual(result.first)
      expect(result.processState?.state).toEqual({
        title: "Request",
        _completionIdentity: expect.any(Object),
      })
      expect(result.scheduledFlowIds).toHaveLength(1)
      expect(enqueuedJobs).toHaveLength(4)
    })

    it("recovers a chat completion after the same caller signs in with a supporting role", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-chat-replay-${uniqueSuffix()}`,
      )
      const email = "employee@example.com"
      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            providerEmail: email,
          })
          const submit = (role: string, title: string) => {
            const identity = executionIdentity(
              makeContext(email, role, seed.orgUnitPath),
            )
            return completeTodoFromChat({
              todoId: todo.todoId,
              input: { title },
              // New sign-ins have different JWT subjects, even for the same user.
              identity: {
                ...identity,
                subject:
                  role === seed.rolePath
                    ? "providerUser:first"
                    : "providerUser:new",
              },
            }).pipe(Effect.provide(OrganisationProviderTest(seed.org)))
          }
          const accepted = yield* submit(seed.rolePath, "Original")
          const replayed = yield* submit(seed.supportingRolePath, "Original")
          const changed = yield* submit(
            seed.supportingRolePath,
            "Changed",
          ).pipe(Effect.flip)
          const unauthorized = yield* submit("/unrelated", "Original").pipe(
            Effect.flip,
          )
          const stored = yield* db.getTodoById(todo.todoId)
          const originalRoleId = yield* db.getRoleIdByPath(seed.rolePath)
          return {
            accepted,
            replayed,
            changed,
            unauthorized,
            stored,
            originalRoleId,
          }
        }),
        true,
        LocalCedarAuthorizationLive.pipe(
          Layer.provide(LocalCedarConfigDefault()),
        ),
      )
      expect(result.replayed).toEqual(result.accepted)
      expect(result.changed).toBeInstanceOf(StepCompletionConflictError)
      expect(result.unauthorized).toBeInstanceOf(NotAuthorized)
      expect(result.stored?.completedByRoleId).toBe(result.originalRoleId)
      expect(enqueuedJobs).toHaveLength(4)
    })

    it("completes a chat form without the Dashboard when nullable answers are null", async () => {
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-nullable-chat-${uniqueSuffix()}`,
        true,
      )
      await runDbEffect(
        db,
        [],
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const identity = executionIdentity(
            makeContext(
              "employee@example.com",
              seed.rolePath,
              seed.orgUnitPath,
            ),
          )
          const input = { title: "Request", choice: null, evidence: null }
          const inspected = yield* inspectTodoForm({
            todoId: todo.todoId,
            input,
            identity,
          })
          expect(inspected).toMatchObject({ needsDashboard: false, errors: [] })
          expect(inspected.fields).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                name: "items",
                defaultValue: null,
                required: true,
              }),
              expect.objectContaining({
                name: "choice",
                choices: [{ value: "A" }, { value: "B" }, { value: null }],
                required: true,
              }),
            ]),
          )
          expect(inspected.fields).not.toEqual(
            expect.arrayContaining([
              expect.objectContaining({ name: "evidence.document" }),
            ]),
          )
          const omitted = yield* inspectTodoForm({
            todoId: todo.todoId,
            input: { title: input.title },
            identity,
          })
          expect(omitted).toMatchObject({
            needsDashboard: false,
            errors: expect.arrayContaining([
              expect.objectContaining({ field: "choice" }),
              expect.objectContaining({ field: "evidence" }),
            ]),
            fields: expect.arrayContaining([
              expect.objectContaining({ name: "choice", required: true }),
              expect.objectContaining({
                name: "evidence",
                required: true,
                choices: [{ value: null }],
              }),
              expect.objectContaining({
                name: "evidence.document",
                label: "Document",
                whenObjectSupplied: ["evidence"],
                required: false,
                requiredWhenObjectSupplied: true,
                needsDashboard: false,
              }),
              expect.objectContaining({
                name: "evidence.reason",
                label: "Reason for supplying evidence",
                whenObjectSupplied: ["evidence"],
                required: false,
                requiredWhenObjectSupplied: true,
                supported: true,
              }),
            ]),
          })
          const evidenceRequired = yield* inspectTodoForm({
            todoId: todo.todoId,
            input: { ...input, evidence: {} },
            identity,
          })
          expect(evidenceRequired).toMatchObject({
            needsDashboard: true,
            fields: expect.arrayContaining([
              expect.objectContaining({
                name: "evidence.document",
                required: true,
                needsDashboard: true,
              }),
            ]),
          })
          const handoff = yield* inspectTodoForm({
            todoId: todo.todoId,
            input: { ...input, items: [{ name: "Unsupported value" }] },
            identity,
          })
          expect(handoff.needsDashboard).toBe(true)
          yield* completeTodoFromChat({
            todoId: todo.todoId,
            input: { ...input, items: null },
            identity,
          })
          const stored = yield* db.getProcessStateByExecutionId(
            todo.executionId,
          )
          expect(stored?.state).toMatchObject({ title: "Request" })
          expect(
            yield* db.getScheduledFlowIdsForExecution(todo.executionId),
          ).toHaveLength(1)
        }).pipe(Effect.provide(OrganisationProviderTest(seed.org))),
        true,
        makeAuthorizationLayer(),
      )
    })

    it("recovers external enqueue after the completion commit", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-complete-enqueue-recovery-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const queueService = yield* QueueService
          let enqueueAttempts = 0
          const failingQueueService = {
            ...queueService,
            enqueue: (
              queue: string,
              payload: Payload,
              enqueueOptions?: {
                readonly logicalJobId?: string
                readonly retryLimit?: number
              },
            ) => {
              enqueueAttempts += 1
              return enqueueAttempts === 2
                ? Effect.fail(
                    new EnqueueError({
                      queue,
                      message: "Simulated post-commit enqueue failure",
                    }),
                  )
                : queueService.enqueue(queue, payload, enqueueOptions)
            },
          } as unknown as QueueService["Service"]
          const complete = () =>
            completeStep(
              todo.todoId,
              { title: "Request" },
              seed.form,
              seed.form.submissionEffectSchema,
              executionIdentity(context),
            )

          const firstError = yield* complete().pipe(
            Effect.provideService(QueueService, failingQueueService),
            Effect.flip,
          )
          const flowExecutionOps = yield* FlowExecutionOperations
          const pendingAfterFailure =
            yield* flowExecutionOps.queryFlowDispatchJobs(
              `step-completion:${todo.todoId}`,
            )
          const claimTime = yield* DateTime.now
          yield* flowExecutionOps.claimFlowDispatchJobs(
            `step-completion:${todo.todoId}`,
            claimTime,
            DateTime.add(claimTime, { minutes: 5 }),
            "held-by-another-drainer",
          )
          const deferredDispatches =
            yield* recoverPendingExternalCompletionEnqueues
          yield* flowExecutionOps.releaseFlowDispatchJobs(
            `step-completion:${todo.todoId}`,
            "held-by-another-drainer",
          )
          const recoveredDispatches =
            yield* recoverPendingExternalCompletionEnqueues
          const pendingAfterReplay =
            yield* flowExecutionOps.queryFlowDispatchJobs(
              `step-completion:${todo.todoId}`,
            )
          const scheduledFlowIds = yield* db.getScheduledFlowIdsForExecution(
            todo.executionId,
          )
          return {
            firstError,
            deferredDispatches,
            pendingAfterFailure,
            pendingAfterReplay,
            recoveredDispatches,
            scheduledFlowIds,
          }
        }),
        false,
        makeAuthorizationLayer(),
      )

      expect(result.firstError).toBeInstanceOf(EnqueueError)
      expect(result.deferredDispatches).toBe(0)
      expect(result.pendingAfterFailure).toHaveLength(3)
      expect(result.pendingAfterReplay).toEqual([])
      expect(result.recoveredDispatches).toBe(1)
      expect(result.scheduledFlowIds).toHaveLength(1)
      expect(enqueuedJobs).toHaveLength(4)
      expect(enqueuedJobs.at(-1)?.queue).toBe(FLOW_EXECUTION_QUEUE)
    })

    it("publishes external completion jobs once across concurrent replays", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-concurrent-enqueue-replay-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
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
          const complete = () =>
            completeStep(
              todo.todoId,
              { title: "Request" },
              seed.form,
              seed.form.submissionEffectSchema,
              executionIdentity(context),
            )

          yield* complete().pipe(
            Effect.provideService(QueueService, failingQueueService),
            Effect.flip,
          )
          const replayed = yield* Effect.all([complete(), complete()], {
            concurrency: "unbounded",
          })
          return { replayed }
        }),
        false,
        makeAuthorizationLayer(),
      )

      expect(result.replayed).toHaveLength(2)
      expect(enqueuedJobs).toHaveLength(4)
      expect(
        enqueuedJobs.filter((job) => job.queue === FLOW_EXECUTION_QUEUE),
      ).toHaveLength(1)
    })

    it.each([
      {
        outcome: "completes once after concurrent commits conflict",
        immediateConflicts: false,
      },
      {
        outcome: "returns a client conflict when both modes keep failing",
        immediateConflicts: true,
      },
    ])("$outcome", async ({ immediateConflicts }) => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeSupportingRoleTodoOrganisation(
        `${db.name}-complete-conflict-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const sqlClient = yield* SqlClient.SqlClient
          const concurrent = makeConcurrentTestClient(
            sqlClient,
            (_, mode) => immediateConflicts || mode === "concurrent",
          )

          const completion = yield* completeStep(
            todo.todoId,
            { title: "Request" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(
            Effect.provideService(SqlClient.SqlClient, concurrent.client),
            Effect.result,
          )
          const processState = yield* db.getProcessStateByExecutionId(
            todo.executionId,
          )
          const storedTodo = yield* db.getTodoById(todo.todoId)
          const scheduledFlowIds = yield* db.getScheduledFlowIdsForExecution(
            todo.executionId,
          )
          return {
            completion,
            executionId: todo.executionId,
            processState,
            scheduledFlowIds,
            transactionAttempts: concurrent.transactionAttempts(),
            storedTodo,
          }
        }),
        false,
        makeAuthorizationLayer(),
      )

      if (immediateConflicts) {
        expect(result.completion).toEqual(
          Result.fail(expect.any(StepCompletionConflictError)),
        )
        expect(result.transactionAttempts).toBe(5)
        expect(result.processState?.state).toEqual({})
        expect(result.storedTodo?.deleted).toBe(false)
        expect(result.scheduledFlowIds).toEqual([])
        expect(enqueuedJobs).toEqual([])
      } else {
        expect(result.completion).toEqual(
          Result.succeed(
            expect.objectContaining({ executionId: result.executionId }),
          ),
        )
        expect(result.transactionAttempts).toBe(2)
        expect(result.processState?.state).toEqual({
          title: "Request",
          _completionIdentity: expect.any(Object),
        })
        expect(result.storedTodo?.deleted).toBe(true)
        expect(result.scheduledFlowIds).toHaveLength(1)
        expect(
          enqueuedJobs.filter((job) => job.queue === FLOW_EXECUTION_QUEUE),
        ).toHaveLength(1)
      }
    })

    it("appends forEach completion output once after an in-transaction retry", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const seed = makeForEachTodoOrganisation(
        `${db.name}-for-each-complete-${uniqueSuffix()}`,
      )
      const context = makeContext(
        "employee@example.com",
        seed.rolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const activeTodo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
          })
          const operations = yield* StepCompletionOperations
          let todoCompletionAttempts = 0
          const retryingOperations: StepCompletionOperations["Service"] = {
            ...operations,
            completeToDoIfOpen: (completion) =>
              Effect.gen(function* () {
                todoCompletionAttempts += 1
                if (todoCompletionAttempts === 1) {
                  return { kind: "conflict" as const }
                }
                return yield* operations.completeToDoIfOpen(completion)
              }),
          }
          yield* completeStep(
            activeTodo.todoId,
            { title: "Request" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          ).pipe(
            Effect.provideService(StepCompletionOperations, retryingOperations),
          )
          return {
            processState: yield* db.getProcessStateByExecutionId(
              activeTodo.executionId,
            ),
            todoCompletionAttempts,
          }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.todoCompletionAttempts).toBe(2)
      expect(result.processState?.state).toEqual({
        _completionIdentity: {
          [seed.todoStepPath]: expect.objectContaining({
            email: "employee@example.com",
            rolePath: seed.rolePath,
          }),
        },
        submit: [{ title: "Request" }],
      })
    })
  })

  describe(`supporting roles (${db.name})`, () => {
    it("stores completingRolePath on scheduled_flow when starting a process", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-sr-start-${uniqueSuffix()}`
      const seed = makeSupportingRoleStartOrganisation(suffix)

      const context = makeContext(
        "employee@example.com",
        seed.supportingRolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          yield* db.storeOrganisation(seed.org)
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath, seed.supportingRolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const processId = yield* db.getProcessIdByPath(seed.processPath)
          const started = yield* startProcess(
            processId,
            seed.processPath,
            seed.startStepPath,
            { title: "Request" },
            seed.form.submissionEffectSchema,
            seed.form,
            executionIdentity(context),
            { completingRolePath: seed.supportingRolePath },
          )
          const sf = yield* db.getFirstScheduledFlowForExecution(
            started.executionId,
          )
          const managerRoleId = yield* db.getRoleIdByPath(
            seed.supportingRolePath,
          )
          const employeeRoleId = yield* db.getRoleIdByPath(seed.rolePath)
          const startedByRole = yield* db.getProcessStateStartedByRole(
            started.executionId,
          )
          return {
            started,
            scheduledFlow: sf,
            managerRoleId,
            employeeRoleId,
            startedByRole,
          }
        }),
        true,
        makeAuthorizationLayer(),
      )

      expect(result.scheduledFlow).not.toBeNull()
      expect(result.scheduledFlow!.completedByRoleId).toBe(result.managerRoleId)
      expect(result.scheduledFlow!.completedByRoleId).not.toBe(
        result.employeeRoleId,
      )
      expect(result.startedByRole).toBe(result.managerRoleId)
      expect(enqueuedJobs).toHaveLength(2)
      expect(enqueuedJobs[0]?.queue).toBe(FLOW_EXECUTION_QUEUE)
      expect(enqueuedJobs[1]?.queue).toBe(EXECUTION_EVENT_QUEUE)
    })

    it("completes a Todo through an exact Step Cedar grant and records the authorized supporting role", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-sr-todo-${uniqueSuffix()}`
      const seed = makeSupportingRoleTodoOrganisation(suffix)

      const context = makeContext(
        "employee@example.com",
        seed.supportingRolePath,
        seed.orgUnitPath,
      )

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const todo = yield* seedActiveTodo(db, {
            organisation: seed.org,
            orgUnitPath: seed.orgUnitPath,
            rolePath: seed.rolePath,
            processPath: seed.processPath,
            startStepPath: seed.startStepPath,
            todoStepPath: seed.todoStepPath,
            providerEmail: "employee@example.com",
            state: {},
          })
          // Also grant supporting role to the user
          yield* db.ensureProviderUser({
            email: "employee@example.com",
            rolePaths: [seed.rolePath, seed.supportingRolePath],
            orgUnitPath: seed.orgUnitPath,
          })
          const completed = yield* completeStep(
            todo.todoId,
            { title: "Done" },
            seed.form,
            seed.form.submissionEffectSchema,
            executionIdentity(context),
          )
          const storedTodo = yield* db.getTodoById(todo.todoId)
          const managerRoleId = yield* db.getRoleIdByPath(
            seed.supportingRolePath,
          )
          const employeeRoleId = yield* db.getRoleIdByPath(seed.rolePath)
          return {
            completed,
            storedTodo,
            managerRoleId,
            employeeRoleId,
          }
        }),
        true,
        LocalCedarAuthorizationLive.pipe(
          Layer.provide(
            Layer.effect(
              LocalCedarConfig,
              Effect.gen(function* () {
                const defaults = yield* LocalCedarConfig
                return {
                  ...defaults,
                  policiesText: [
                    `permit (
                  principal == PF::ProviderUser::"employee@example.com",
                  action == PF::Action::"complete",
                  resource == PF::Step::"${seed.todoStepPath}"
                ) when {
                  resource has role &&
                  resource.role == PF::Role::"${seed.supportingRolePath}"
                };`,
                  ],
                }
              }),
            ).pipe(Layer.provide(LocalCedarConfigDefault())),
          ),
        ),
      )

      expect(result.storedTodo).not.toBeNull()
      expect(result.storedTodo!.completedByRoleId).toBe(result.managerRoleId)
      expect(result.storedTodo!.completedByRoleId).not.toBe(
        result.employeeRoleId,
      )
    })
  })

  describe(`startProcessExecution (${db.name})`, () => {
    it("counts only committed, non-deduplicated starts", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-metric-${uniqueSuffix()}`
      const project = `metric-${suffix}`
      const executionId = `pex-${db.name}-metric-${uniqueSuffix()}`

      await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId, trigger: "human" },
          )
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId, trigger: "human" },
          )
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            `${seed.startStepPath}/missing`,
            {},
            { trigger: "human" },
          ).pipe(Effect.result)
        }),
        true,
        makeBusinessMetricDimensionsLayer({
          account: { name: "CustomerOne", scope: "customer" },
          accountId: "111111111111",
          project,
          environment: "development",
        }),
      )

      const series = (await Effect.runPromise(Metric.snapshot)).filter(
        (metric) =>
          metric.id === "pf.business.process.starts" &&
          metric.attributes?.["pf_project"] === project,
      )
      expect(series).toHaveLength(1)
      const counter = series[0]
      expect(counter?.type).toBe("Counter")
      if (counter?.type !== "Counter")
        throw new Error("Expected process starts to be a counter")
      expect(counter.state.count).toBe(1)
    })

    it("keeps ordinary starts on the flow-execution path", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-ordinary-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
          )
          const scheduledFlowIds = yield* db.getScheduledFlowIdsForExecution(
            started.executionId,
          )
          return { started, scheduledFlowIds }
        }),
      )

      expect(result.started.deduplicated).toBe(false)
      expect(result.scheduledFlowIds).toHaveLength(1)
      expect(enqueuedJobs).toEqual([
        {
          queue: FLOW_EXECUTION_QUEUE,
          payload: { scheduledFlowId: result.scheduledFlowIds[0] },
        },
        {
          queue: EXECUTION_EVENT_QUEUE,
          payload: { executionId: result.started.executionId },
        },
      ])
    })

    it("enqueues system-start steps for worker execution instead of flow evaluation", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-system-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix, true)
          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { enqueueStartSystemStep: true },
          )
          return { seed, started }
        }),
      )

      expect(result.started.deduplicated).toBe(false)
      expect(enqueuedJobs).toEqual([
        {
          queue: SYSTEM_STEP_EXECUTION_QUEUE,
          payload: {
            startsProcess: true,
            processExecutionId: result.started.executionId,
            stepId: result.seed.stepId,
            stepPath: result.seed.startStepPath,
          },
        },
        {
          queue: EXECUTION_EVENT_QUEUE,
          payload: { executionId: result.started.executionId },
        },
      ])
    })

    it("persists a caller-supplied executionId when provided", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-caller-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-caller-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId },
          )
          const processState =
            yield* db.getProcessStateByExecutionId(executionId)
          return { started, processState }
        }),
      )

      expect(result.started.executionId).toBe(executionId)
      expect(result.started.deduplicated).toBe(false)
      expect(result.processState?.state).toEqual({})
      expect(enqueuedJobs.at(-1)).toEqual({
        queue: EXECUTION_EVENT_QUEUE,
        payload: { executionId },
      })
    })

    it("accepts a caller-supplied executionId at the 41-character limit", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-limit-${uniqueSuffix()}`
      const executionId = `pex-${"a".repeat(37)}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          return yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId },
          )
        }),
      )

      expect(result.executionId).toBe(executionId)
      expect(result.deduplicated).toBe(false)
    })

    it("returns the existing execution for a duplicate caller-supplied executionId", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-duplicate-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-dup-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId },
          )
          enqueuedJobs.length = 0

          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId },
          )
          const processStates = yield* db.getProcessStatesByProcessId(
            seed.processId,
          )
          return { started, processStates }
        }),
      )

      expect(result.started.executionId).toBe(executionId)
      expect(result.started.deduplicated).toBe(true)
      expect(result.processStates).toHaveLength(1)
      expect(enqueuedJobs).toEqual([])
    })

    it("returns the existing execution when reused with different inbound start state", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-state-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-state-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "different" },
            { executionId },
          )
          enqueuedJobs.length = 0

          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId },
          )
          const processStates = yield* db.getProcessStatesByProcessId(
            seed.processId,
          )
          return { started, processStates }
        }),
      )

      expect(result.started.executionId).toBe(executionId)
      expect(result.started.deduplicated).toBe(true)
      expect(result.processStates).toHaveLength(1)
      expect(result.processStates[0]?.state).toEqual({ hello: "different" })
      expect(enqueuedJobs).toEqual([])
    })

    it("does not require CompletedJobOperations for auto-generated executionIds", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-autogen-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          return yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
          )
        }),
      )

      expect(result.executionId).toStartWith("pex-")
      expect(result.deduplicated).toBe(false)
    })

    it("re-enqueues the pending start flow for duplicate external-queue replays", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-external-flow-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-ext-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId },
          )
          const scheduledFlowIds =
            yield* db.getScheduledFlowIdsForExecution(executionId)
          enqueuedJobs.length = 0

          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId },
          )
          return { scheduledFlowIds, started, seed }
        }),
        false,
      )

      expect(result.started.deduplicated).toBe(true)
      expect(enqueuedJobs).toEqual([
        {
          queue: FLOW_EXECUTION_QUEUE,
          payload: { scheduledFlowId: result.scheduledFlowIds[0] },
        },
        {
          queue: EXECUTION_EVENT_QUEUE,
          payload: { executionId },
        },
      ])
    })

    it("re-enqueues a missed started-system-step job for duplicate external-queue replays", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-external-system-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-sys-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix, true)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId, enqueueStartSystemStep: true },
          )
          enqueuedJobs.length = 0

          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId, enqueueStartSystemStep: true },
          )
          return { seed, started }
        }),
        false,
      )

      expect(result.started.deduplicated).toBe(true)
      expect(enqueuedJobs).toEqual([
        {
          queue: SYSTEM_STEP_EXECUTION_QUEUE,
          payload: {
            startsProcess: true,
            processExecutionId: executionId,
            stepId: result.seed.stepId,
            stepPath: result.seed.startStepPath,
          },
        },
        {
          queue: EXECUTION_EVENT_QUEUE,
          payload: { executionId },
        },
      ])
    })

    it("re-enqueues the downstream flow when a started system step already completed", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-system-downstream-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-down-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix, true)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId, enqueueStartSystemStep: true },
          )
          const scheduledFlowOps = yield* ScheduledFlowOperations
          const scheduledFlowId = yield* scheduledFlowOps.insertScheduledFlow(
            executionId,
            seed.stepId,
          )
          enqueuedJobs.length = 0

          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId, enqueueStartSystemStep: true },
          )
          return { scheduledFlowId, started }
        }),
        false,
      )

      expect(result.started.deduplicated).toBe(true)
      expect(enqueuedJobs).toEqual([
        {
          queue: FLOW_EXECUTION_QUEUE,
          payload: { scheduledFlowId: result.scheduledFlowId },
        },
      ])
    })

    it("does not re-enqueue a completed started-system-step replay", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-system-completed-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-done-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix, true)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId, enqueueStartSystemStep: true },
          )
          const completedJobOps = yield* CompletedJobOperations
          yield* completedJobOps.markJobCompleted(
            SYSTEM_STEP_EXECUTION_QUEUE,
            getStartedSystemStepCompletedJobId(executionId),
          )
          enqueuedJobs.length = 0

          return yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            { hello: "world" },
            { executionId, enqueueStartSystemStep: true },
          )
        }),
        false,
      )

      expect(result.deduplicated).toBe(true)
      expect(enqueuedJobs).toEqual([])
    })

    it("returns the existing execution after the start system step has written output", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-patched-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-patch-${uniqueSuffix()}`

      const result = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix, true)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId, enqueueStartSystemStep: true },
          )
          const processState =
            yield* db.getProcessStateByExecutionId(executionId)
          if (processState === null) {
            return yield* Effect.die(
              new Error("Expected process state after start"),
            )
          }
          const stepCompletionOps = yield* StepCompletionOperations
          yield* stepCompletionOps.updateProcessState(processState.id, {
            evaluation: "done",
          })
          enqueuedJobs.length = 0

          const started = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId, enqueueStartSystemStep: true },
          )
          const patchedProcessState =
            yield* db.getProcessStateByExecutionId(executionId)
          return { started, patchedProcessState }
        }),
      )

      expect(result.started.executionId).toBe(executionId)
      expect(result.started.deduplicated).toBe(true)
      expect(result.patchedProcessState?.state).toEqual({
        evaluation: "done",
      })
      expect(enqueuedJobs).toEqual([])
    })

    it("rejects reusing a caller-supplied executionId for a different process or start step", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-conflict-${uniqueSuffix()}`
      const executionId = `pex-${db.name}-conf-${uniqueSuffix()}`

      const error = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedTwoProcessStartOrganisation(db, suffix)
          yield* startProcessExecution(
            seed.firstProcessId,
            seed.firstProcessPath,
            seed.firstStartStepPath,
            {},
            { executionId },
          )
          enqueuedJobs.length = 0

          return yield* startProcessExecution(
            seed.secondProcessId,
            seed.secondProcessPath,
            seed.secondStartStepPath,
            {},
            { executionId },
          ).pipe(Effect.flip)
        }),
      )

      expect(error).toBeInstanceOf(ExecutionIdConflictError)
      if (!(error instanceof ExecutionIdConflictError)) {
        throw error
      }
      expect(error.executionId).toBe(executionId)
      expect(enqueuedJobs).toEqual([])
    })

    it("rejects invalid caller-supplied executionIds before insert", async () => {
      const enqueuedJobs: EnqueuedJob[] = []
      const suffix = `${db.name}-invalid-${uniqueSuffix()}`

      const errors = await runDbEffect(
        db,
        enqueuedJobs,
        Effect.gen(function* () {
          const seed = yield* seedStartOrganisation(db, suffix)
          const invalid = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId: "invalid" },
          ).pipe(Effect.flip)
          const tooLong = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId: `pex-${"a".repeat(38)}` },
          ).pipe(Effect.flip)
          const onlyHyphens = yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId: "pex----" },
          ).pipe(Effect.flip)
          const processStates = yield* db.getProcessStatesByProcessId(
            seed.processId,
          )
          return { invalid, tooLong, onlyHyphens, processStates }
        }),
      )

      for (const error of [
        errors.invalid,
        errors.tooLong,
        errors.onlyHyphens,
      ]) {
        expect(error).toBeInstanceOf(InputValidationError)
        if (!(error instanceof InputValidationError)) {
          throw error
        }
        expect(error.errors).toEqual([
          {
            field: "executionId",
            message:
              "must start with 'pex-', be followed by a letter or number, contain only letters, numbers, and hyphens, and be at most 41 characters",
          },
        ])
      }
      expect(errors.processStates).toEqual([])
      expect(enqueuedJobs).toEqual([])
    })
  })
}

runSuite(sqliteDbCase)
if (runPostgresDbSpecs) {
  runSuite(postgresDbCase)
}

const businessMetricsIntegrationIt =
  businessMetricsOtlpUrl !== null && businessMetricsPrometheusUrl !== null
    ? it
    : it.skip

businessMetricsIntegrationIt(
  "exports persisted process starts through OTLP and returns dashboard query results",
  async () => {
    if (
      businessMetricsOtlpUrl === null ||
      businessMetricsPrometheusUrl === null
    ) {
      throw new Error("Business metrics integration endpoints are required")
    }

    const suffix = `analytics-${uniqueSuffix()}`
    const projectPrefix = `metric-${suffix}`
    const primaryProject = `${projectPrefix}-primary`
    const stagingProject = `${projectPrefix}-staging`
    const secondAccountProject = `${projectPrefix}-second-account`
    const consoleProject = `${projectPrefix}-console`
    const firstHumanExecutionId = `pex-human-a-${uniqueSuffix()}`
    const secondHumanExecutionId = `pex-human-b-${uniqueSuffix()}`
    const secondsPerDay = 24 * 60 * 60
    const currentUtcDayStart =
      Math.floor(Date.now() / (secondsPerDay * 1_000)) * secondsPerDay
    const boundarySampleTimestamps: [number, ...number[]] = [
      (currentUtcDayStart - 2 * secondsPerDay + 60) * 1_000,
      (currentUtcDayStart - secondsPerDay - 60) * 1_000,
      (currentUtcDayStart - secondsPerDay + 60) * 1_000,
      (currentUtcDayStart - 60) * 1_000,
    ]
    const metricReader = new PeriodicExportingMetricReader({
      exporter: makeTimestampedMetricExporter(
        new OTLPMetricExporter({ url: businessMetricsOtlpUrl }),
        boundarySampleTimestamps,
      ),
      exportIntervalMillis: 60_000,
    })
    const telemetryLayer = NodeSdk.layer(() => ({
      resource: { serviceName: "process-start-analytics-integration" },
      metricReader,
    }))

    await runDbEffect(
      sqliteDbCase,
      [],
      Effect.gen(function* () {
        const seed = yield* seedStartOrganisation(sqliteDbCase, suffix)

        yield* Effect.gen(function* () {
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId: firstHumanExecutionId, trigger: "human" },
          )
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { trigger: "automated" },
          )
        }).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "CustomerOne", scope: "customer" },
              accountId: "111111111111",
              project: primaryProject,
              environment: "development",
            }),
          ),
        )
        yield* startProcessExecution(
          seed.processId,
          seed.processPath,
          seed.startStepPath,
          {},
          { trigger: "human" },
        ).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "CustomerOne", scope: "customer" },
              accountId: "111111111111",
              project: stagingProject,
              environment: "staging",
            }),
          ),
        )
        yield* startProcessExecution(
          seed.processId,
          seed.processPath,
          seed.startStepPath,
          {},
          { trigger: "automated" },
        ).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "CustomerTwo", scope: "customer" },
              accountId: "222222222222",
              project: secondAccountProject,
              environment: "production",
            }),
          ),
        )
        yield* startProcessExecution(
          seed.processId,
          seed.processPath,
          seed.startStepPath,
          {},
          { trigger: "human" },
        ).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "Internal", scope: "internal" },
              accountId: "333333333333",
              project: consoleProject,
              environment: "production",
            }),
          ),
        )
        yield* Effect.promise(() => metricReader.forceFlush())
        yield* Effect.sleep("100 millis")

        yield* Effect.gen(function* () {
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId: firstHumanExecutionId, trigger: "human" },
          )
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            `${seed.startStepPath}/missing`,
            {},
            { trigger: "human" },
          ).pipe(Effect.result)
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { executionId: secondHumanExecutionId, trigger: "human" },
          )
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { trigger: "automated" },
          )
        }).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "CustomerOne", scope: "customer" },
              accountId: "111111111111",
              project: primaryProject,
              environment: "development",
            }),
          ),
        )
        yield* startProcessExecution(
          seed.processId,
          seed.processPath,
          seed.startStepPath,
          {},
          { trigger: "human" },
        ).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "CustomerOne", scope: "customer" },
              accountId: "111111111111",
              project: stagingProject,
              environment: "staging",
            }),
          ),
        )
        yield* startProcessExecution(
          seed.processId,
          seed.processPath,
          seed.startStepPath,
          {},
          { trigger: "automated" },
        ).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "CustomerTwo", scope: "customer" },
              accountId: "222222222222",
              project: secondAccountProject,
              environment: "production",
            }),
          ),
        )
        yield* startProcessExecution(
          seed.processId,
          seed.processPath,
          seed.startStepPath,
          {},
          { trigger: "human" },
        ).pipe(
          Effect.provide(
            makeBusinessMetricDimensionsLayer({
              account: { name: "Internal", scope: "internal" },
              accountId: "333333333333",
              project: consoleProject,
              environment: "production",
            }),
          ),
        )
        yield* Effect.promise(() => metricReader.forceFlush())

        for (let boundarySample = 0; boundarySample < 2; boundarySample += 1) {
          yield* startProcessExecution(
            seed.processId,
            seed.processPath,
            seed.startStepPath,
            {},
            { trigger: "automated" },
          ).pipe(
            Effect.provide(
              makeBusinessMetricDimensionsLayer({
                account: { name: "CustomerOne", scope: "customer" },
                accountId: "111111111111",
                project: primaryProject,
                environment: "development",
              }),
            ),
          )
          yield* Effect.promise(() => metricReader.forceFlush())
        }
      }),
      true,
      telemetryLayer,
    )

    const selector = `pf_business_process_starts_total{pf_account_scope="customer",pf_project=~"${projectPrefix}-.+"}`
    const totals = await queryPrometheusUntil({
      prometheusUrl: businessMetricsPrometheusUrl,
      query: selector,
      ready: (results) =>
        results.length === 4 &&
        results.reduce(
          (total, result) => total + Number(result.value[1]),
          0,
        ) === 10,
      time: currentUtcDayStart - 60,
    })
    const totalBySeries = Object.fromEntries(
      totals.map((result) => [
        [
          result.metric["pf_account_name"],
          result.metric["pf_project"],
          result.metric["pf_environment"],
          result.metric["pf_trigger"],
        ].join("|"),
        Number(result.value[1]),
      ]),
    )
    expect(totalBySeries).toEqual({
      [`CustomerOne|${primaryProject}|development|automated`]: 4,
      [`CustomerOne|${primaryProject}|development|human`]: 2,
      [`CustomerOne|${stagingProject}|staging|human`]: 2,
      [`CustomerTwo|${secondAccountProject}|production|automated`]: 2,
    })

    const startCompletions = await queryPrometheusUntil({
      prometheusUrl: businessMetricsPrometheusUrl,
      query: selector.replace(
        "pf_business_process_starts_total",
        "pf_business_step_completions_total",
      ),
      ready: (results) =>
        results.length === 4 &&
        results.reduce((sum, row) => sum + Number(row.value[1]), 0) === 10,
      time: currentUtcDayStart - 60,
    })
    expect(startCompletions.map((row) => Number(row.value[1])).sort()).toEqual([
      2, 2, 2, 4,
    ])

    const excluded = await queryPrometheusUntil({
      prometheusUrl: businessMetricsPrometheusUrl,
      query: `pf_business_process_starts_total{pf_project="${consoleProject}"}`,
      ready: (results) => results.length === 0,
      time: currentUtcDayStart - 60,
    })
    expect(excluded).toEqual([])

    const utcDaily = await queryPrometheusRangeUntil({
      prometheusUrl: businessMetricsPrometheusUrl,
      query: `increase(pf_business_process_starts_total{pf_project="${primaryProject}",pf_trigger="automated"}[1d])`,
      start: currentUtcDayStart - secondsPerDay,
      end: currentUtcDayStart,
      step: secondsPerDay,
      ready: (results) =>
        results.length === 1 &&
        results[0]?.values.length === 2 &&
        results[0].values.every((value) => Number(value[1]) > 0),
    })
    expect(utcDaily[0]?.values).toEqual([
      [currentUtcDayStart - secondsPerDay, expect.any(String)],
      [currentUtcDayStart, expect.any(String)],
    ])
    for (const [, value] of utcDaily[0]?.values ?? []) {
      expect(Number(value)).toBeCloseTo(1, 2)
    }
  },
  { timeout: 30_000 },
)

businessMetricsIntegrationIt(
  "exports persisted step completions through OTLP and returns dashboard query results",
  async () => {
    if (
      businessMetricsOtlpUrl === null ||
      businessMetricsPrometheusUrl === null
    ) {
      throw new Error("Business metrics integration endpoints are required")
    }
    const projectPrefix = `completions-${uniqueSuffix()}`
    const day = 86_400
    const midnight = Math.floor(Date.now() / (day * 1000)) * day
    const metricReader = new PeriodicExportingMetricReader({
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
      resource: { serviceName: "step-completion-analytics-integration" },
      metricReader,
    }))
    const scopes = [
      {
        account: { name: "CustomerOne", scope: "customer" as const },
        accountId: "111111111111",
        project: `${projectPrefix}-first`,
        environment: "development",
      },
      {
        account: { name: "CustomerOne", scope: "customer" as const },
        accountId: "111111111111",
        project: `${projectPrefix}-first`,
        environment: "staging",
      },
      {
        account: { name: "CustomerTwo", scope: "customer" as const },
        accountId: "222222222222",
        project: `${projectPrefix}-second`,
        environment: "production",
      },
      {
        account: { name: "Internal", scope: "internal" as const },
        accountId: "333333333333",
        project: `${projectPrefix}-console`,
        environment: "production",
      },
    ]

    await runDbEffect(
      sqliteDbCase,
      [],
      Effect.gen(function* () {
        for (let sample = 0; sample < 4; sample += 1) {
          for (const scope of scopes) {
            yield* Effect.gen(function* () {
              const suffix = uniqueSuffix()
              const seed = makeRestrictedTodoOrganisation(suffix)
              const context = makeContext(
                "employee@example.com",
                seed.rolePath,
                seed.orgUnitPath,
              )
              const todo = yield* seedActiveTodo(sqliteDbCase, {
                ...seed,
                organisation: seed.org,
              })
              const complete = completeStep(
                todo.todoId,
                { title: "Request" },
                seed.form,
                seed.form.submissionEffectSchema,
                executionIdentity(context),
              )
              const queue = yield* QueueService
              // The real completion writes are rolled back when transactional enqueue fails.
              const rejected = yield* complete.pipe(
                Effect.provideService(QueueService, {
                  ...queue,
                  enqueue: (name) =>
                    Effect.fail(
                      new EnqueueError({
                        queue: name,
                        message: "Rollback completion",
                      }),
                    ),
                }),
                Effect.result,
              )
              expect(Result.isFailure(rejected)).toBe(true)
              expect(
                (yield* (yield* StepCompletionOperations).queryTodoForCompletionById(
                  todo.todoId,
                ))?.completed,
              ).toBe(false)
              // Also exercise a whole-operation retry following an actual rollback.
              const sqlClient = yield* SqlClient.SqlClient
              const concurrent = makeConcurrentTestClient(
                sqlClient,
                (attempt) => attempt === 1,
              )
              yield* complete.pipe(
                Effect.provideService(SqlClient.SqlClient, concurrent.client),
              )
              expect(concurrent.transactionAttempts()).toBe(2)
              // Replaying a completed human todo must not increase the successful count.
              yield* complete.pipe(Effect.result)
              expect(
                (yield* (yield* StepCompletionOperations).queryTodoForCompletionById(
                  todo.todoId,
                ))?.completed,
              ).toBe(true)

              const org = new Organisation({ name: `System metrics ${suffix}` })
              const unit = new OrgUnit(org, "Operations", {
                name: "Operations",
                type: "department",
              })
              const role = new Role(unit, "employee", { name: "Employee" })
              const process = new Process(unit, `automated-${suffix}`, {
                name: "Automated",
                purpose: "Completion analytics",
              })
              const start = new Form(process, "Start", {
                role,
                form: () => ({}),
              })
              const success = new NodeStep(process, "Success", {
                input: () => Effect.succeed({}),
                output: {},
                execute: () => Effect.succeed({}),
              })
              const failed = new NodeStep(process, "Failed", {
                input: () => Effect.succeed({}),
                output: {},
                execute: () =>
                  Effect.fail({
                    _tag: "ExpectedFailure",
                    message: "Failed business operation",
                    retryable: false,
                  }),
              })
              process.start(start).next(success).end()
              process.start(start).next(failed).end()
              const systemLayers = Layer.mergeAll(
                OrganisationProviderTest(org),
                Layer.succeed(SystemStepExecutor, makeSystemStepExecutor(org)),
                Layer.succeed(ConditionEvaluator, makeConditionEvaluator(org)),
              )
              const seedSystemTodo = (stepPath: string) =>
                seedActiveTodo(sqliteDbCase, {
                  organisation: org,
                  orgUnitPath: normalizePath(unit.node.path),
                  rolePath: normalizePath(role.node.path),
                  processPath: normalizePath(process.node.path),
                  startStepPath: normalizePath(start.node.path),
                  todoStepPath: stepPath,
                })
              for (const step of [success, failed]) {
                const stepPath = normalizePath(step.node.path)
                const active = yield* seedSystemTodo(stepPath)
                const now = yield* DateTime.now
                const job = {
                  jobId: `job-${uniqueSuffix()}`,
                  receipt: "test-receipt",
                  queue: SYSTEM_STEP_EXECUTION_QUEUE,
                  payload: { todoId: active.todoId, stepPath },
                  attempts: 1,
                  maxAttempts: 1,
                  availableAt: now,
                  lockedUntil: now,
                }
                yield* systemStepExecutionHandler
                  .handle(job)
                  .pipe(Effect.provide(systemLayers))
                yield* systemStepExecutionHandler
                  .handle(job)
                  .pipe(Effect.provide(systemLayers))
                const persisted = yield* sqliteDbCase.getTodoById(active.todoId)
                expect(persisted?.failureReason !== null).toBe(step === failed)
              }
              const asyncTodo = yield* seedSystemTodo(
                normalizePath(success.node.path),
              )
              const stepCompletionOps = yield* StepCompletionOperations
              const todoInfo = yield* stepCompletionOps.queryTodoById(
                asyncTodo.todoId,
              )
              if (!todoInfo)
                return yield* Effect.die(new Error("Missing callback todo"))
              const callback = completeAsyncSystemStep({
                todoId: asyncTodo.todoId,
                output: {},
              })
              expect(yield* callback).toBe(true)
              expect(yield* callback).toBe(false)

              // Starting automation is not itself a completion: only its successful worker result is.
              const systemStart = yield* seedStartOrganisation(
                sqliteDbCase,
                `system-start-${suffix}`,
                true,
              )
              const execution = yield* startProcessExecution(
                systemStart.processId,
                systemStart.processPath,
                systemStart.startStepPath,
                {},
                { enqueueStartSystemStep: true, trigger: "automated" },
              )
              const now = yield* DateTime.now
              const job = {
                jobId: `start-${suffix}`,
                receipt: "test-receipt",
                queue: SYSTEM_STEP_EXECUTION_QUEUE,
                payload: {
                  startsProcess: true as const,
                  processExecutionId: execution.executionId,
                  stepId: systemStart.stepId,
                  stepPath: systemStart.startStepPath,
                },
                attempts: 1,
                maxAttempts: 1,
                availableAt: now,
                lockedUntil: now,
              }
              const startLayers = Layer.mergeAll(
                OrganisationProviderTest(systemStart.org),
                Layer.succeed(
                  SystemStepExecutor,
                  makeSystemStepExecutor(systemStart.org),
                ),
              )
              yield* systemStepExecutionHandler
                .handle(job)
                .pipe(Effect.provide(startLayers))
              yield* systemStepExecutionHandler
                .handle(job)
                .pipe(Effect.provide(startLayers))
            }).pipe(Effect.provide(makeBusinessMetricDimensionsLayer(scope)))
          }
          yield* Effect.promise(() => metricReader.forceFlush())
        }
      }),
      true,
      Layer.merge(telemetry, makeAuthorizationLayer()),
    )

    const selector = `pf_business_step_completions_total{pf_project=~"${projectPrefix}-.+"}`
    const totals = await queryPrometheusUntil({
      prometheusUrl: businessMetricsPrometheusUrl,
      query: selector,
      ready: (results) =>
        results.length === 6 &&
        results.reduce((sum, row) => sum + Number(row.value[1]), 0) === 48,
      time: midnight - 60,
    })
    expect(
      Object.fromEntries(
        totals.map((row) => [
          [
            row.metric["pf_account_name"],
            row.metric["pf_environment"],
            row.metric["pf_trigger"],
          ].join("|"),
          Number(row.value[1]),
        ]),
      ),
    ).toEqual({
      "CustomerOne|development|human": 4,
      "CustomerOne|development|automated": 12,
      "CustomerOne|staging|human": 4,
      "CustomerOne|staging|automated": 12,
      "CustomerTwo|production|human": 4,
      "CustomerTwo|production|automated": 12,
    })
    const dashboard = await Bun.file(
      new URL(
        "../../grafana/dashboards/customer-process-starts.json",
        import.meta.url,
      ),
    ).json()
    const DashboardQueries = Schema.Struct({
      panels: Schema.Array(
        Schema.Struct({
          title: Schema.String,
          targets: Schema.Array(Schema.Struct({ expr: Schema.String })),
        }),
      ),
    })
    const { panels } = Schema.decodeUnknownSync(DashboardQueries)(dashboard)
    for (const title of [
      "Daily completed steps (UTC)",
      "Completed steps by project",
    ]) {
      const expression = panels.find((panel) => panel.title === title)
        ?.targets[0]?.expr
      if (!expression) throw new Error(`Missing ${title} query`)
      const query = expression
        .replaceAll("$account", "CustomerTwo")
        .replaceAll("$project", `${projectPrefix}-second`)
        .replaceAll("$environment", "production")
        .replaceAll("$__range", "1d")
      const results = await queryPrometheusRangeUntil({
        prometheusUrl: businessMetricsPrometheusUrl,
        query,
        start: midnight - day,
        end: midnight,
        step: day,
        ready: (rows) =>
          rows.length === 2 && rows.every((row) => row.values.length === 2),
      })
      for (const row of results) {
        for (const [, value] of row.values) {
          expect(Number(value)).toBeCloseTo(
            row.metric["pf_trigger"] === "human" ? 1 : 3,
            2,
          )
        }
      }
    }
  },
  { timeout: 60_000 },
)

it.each(["start", "completion"])(
  "form onSubmit commits, rolls back and avoids replay writes for %s",
  async (kind) => {
    const org = new Organisation({ name: "Submission callback" })
    const unit = new OrgUnit(org, `submission-${uniqueSuffix()}`, {
      name: "Submissions",
      type: "department",
    })
    const role = new Role(unit, "employee", { name: "Employee" })
    const process = new Process(unit, "request", {
      name: "Request",
      purpose: "Callback transaction test",
    })
    let submissionCalls = 0
    const onSubmit = ({ value }: { readonly value: string }) => {
      submissionCalls += 1
      return Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO callback_records (value) VALUES (${value})`
        if (value === "reject")
          return yield* new FormSubmissionError({
            field: "value",
            message: "Rejected",
          })
      }).pipe(
        Effect.catchTag("SqlError", () =>
          Effect.fail(
            new FormSubmissionError({ field: "", message: "Write failed" }),
          ),
        ),
      )
    }
    const first = new Form(process, "Submit", {
      role,
      form: () => ({ value: Schema.String }),
      ...(kind === "start" ? { onSubmit } : {}),
    })
    const flow = process.start(first)
    const next = new Form(flow, "Confirm", {
      role,
      form: () => ({ value: Schema.String }),
      onSubmit,
    })
    flow.next(next).end()
    const processPath = normalizePath(process.node.path)
    const startStepPath = normalizePath(first.node.path)
    const orgUnitPath = normalizePath(unit.node.path)
    const rolePath = normalizePath(role.node.path)
    const context = makeContext("employee@example.com", rolePath, orgUnitPath)
    await runDbEffect(
      sqliteDbCase,
      [],
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`CREATE TABLE callback_records (value TEXT NOT NULL)`
        yield* sqliteDbCase.storeOrganisation(org)
        yield* sqliteDbCase.ensureProviderUser({
          email: "employee@example.com",
          rolePaths: [rolePath],
          orgUnitPath,
        })
        const processId = yield* sqliteDbCase.getProcessIdByPath(processPath)
        const active =
          kind === "completion"
            ? yield* seedActiveTodo(sqliteDbCase, {
                organisation: org,
                orgUnitPath,
                rolePath,
                processPath,
                startStepPath,
                todoStepPath: normalizePath(next.node.path),
              })
            : undefined
        const executionId = `pex-callback-${uniqueSuffix()}`
        const submit = (value: unknown) =>
          Effect.gen(function* () {
            if (active) {
              yield* completeStep(
                active.todoId,
                { value },
                next,
                next.submissionEffectSchema,
                executionIdentity(context),
              )
            } else {
              yield* startProcess(
                processId,
                processPath,
                startStepPath,
                { value },
                first.submissionEffectSchema,
                first,
                executionIdentity(context),
                { executionId },
              )
            }
          })
        expect((yield* submit(17).pipe(Effect.flip))._tag).toBe(
          "InputValidationError",
        )
        expect(yield* sql`SELECT * FROM callback_records`).toEqual([])
        expect(submissionCalls).toBe(0)
        const rejected = yield* submit("reject").pipe(Effect.flip)
        expect(rejected).toBeInstanceOf(InputValidationError)
        expect(submissionCalls).toBe(1)
        expect(yield* sql`SELECT * FROM callback_records`).toEqual([])
        if (kind === "start")
          expect(
            yield* sqliteDbCase.getProcessStatesByProcessId(processId),
          ).toEqual([])
        yield* submit("saved")
        expect(submissionCalls).toBe(2)
        expect(yield* sql`SELECT * FROM callback_records`).toEqual([
          { value: "saved" },
        ])
        yield* submit("saved")
        expect(submissionCalls).toBe(2)
        expect(yield* sql`SELECT * FROM callback_records`).toEqual([
          { value: "saved" },
        ])
      }),
      true,
      makeAuthorizationLayer(),
    )
  },
)
