import { randomUUID } from "node:crypto"
import { NodeFileSystem } from "@effect/platform-node"
import {
  QueueService,
  type ServerPluginRegistration,
  jobHandler,
  makeJobDispatcher,
  parseServerPluginRegistrations,
} from "@processfocus/runtime"
import {
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  ManagedRuntime,
  Option,
} from "effect"
import * as SqlClient from "effect/sql/SqlClient"
import { TestClock } from "effect/testing"
import { createSchema, createYoga } from "graphql-yoga"
import { LocalCedarAuthorizationLive } from "@pf/auth-local-cedar"
import type { AuthorizationService } from "@pf/auth-policy"
import { EmailField, TextField } from "@pf/form-schema"
import {
  ExecutionCollectionOpsLive,
  SlaCalculationServiceLive,
  type UserContext,
  systemSchema,
} from "@pf/graphql-api"
import {
  TRIGGER_START_QUEUE,
  makeServerPluginWebhookRouter,
  triggerStartHandler,
} from "@pf/job-handler"
import {
  Form,
  OrgUnit,
  Organisation,
  OrganisationProviderTest,
  Process,
  Role,
  normalizePath,
} from "@pf/process"
import { recoverTriggerStarts } from "@pf/process-execution/recovery"
import { DatabaseTest as SqliteDatabaseTest } from "@pf/service-drizzle-sqlite/test"
import { transformSchemaWithAuthDirective } from "../../../../packages/graphql-api/src/lib/auth-directive-plugin"
import { createResolverExecutor } from "../../../../packages/graphql-api/src/lib/resolver-utils"
import { LocalQueueServiceLive } from "../services/local-queue-service"
import { organisationCedarConfig } from "../services/organisation-cedar"
import {
  type GraphqlDbCase,
  postgresDbCase,
  sqliteDbCase,
} from "./graphql-db-matrix"
import { expect, it } from "bun:test"

export const makeContext = (
  email: string,
  rolePath: string,
  orgUnitPath: string,
): UserContext => ({
  _requestTime: DateTime.makeUnsafe("2026-04-06T10:00:00.000Z"),
  _userDetails: { by: email, id: email } as UserContext["_userDetails"],
  jwt: {
    mode: "access",
    type: "user",
    properties: {
      userId: email,
      email,
      roles: [rolePath],
      orgUnitPath,
      orgUnitId: orgUnitPath,
    },
    aud: "graphql-api",
    iss: "http://localhost:4020",
    sub: email,
    exp: 0,
    iat: 0,
  },
  userId: email,
})

export const makeEmbeddedStartOrganisation = (
  suffix: string,
  onSubmit?: () => Effect.Effect<void>,
) => {
  const org = new Organisation({ name: `Embedded Start Org ${suffix}` })
  const operations = new OrgUnit(org, `Embedded Start Ops ${suffix}`, {
    name: `Embedded Start Ops ${suffix}`,
    type: "department",
  })
  const employee = new Role(operations, "employee", { name: "Employee" })
  const process = new Process(operations, `embedded-start-${suffix}`, {
    name: `Embedded Start ${suffix}`,
    purpose: "Test embedded starts",
  })
  const submit = new Form(process, "Submit", {
    role: employee,
    ...(onSubmit ? { onSubmit } : {}),
    embed: {
      externalParticipantEmailField: "email",
      sites: ["https://example.com"],
      thankYou: "Thanks",
    },
    form: () => ({
      email: EmailField(),
      title: TextField(),
    }),
  })
  const start = process.start(submit)
  start.end()

  return {
    start,
    form: submit,
    org,
    orgUnitPath: normalizePath(operations.node.path),
    rolePath: normalizePath(employee.node.path),
    processPath: normalizePath(process.node.path),
    startStepPath: normalizePath(submit.node.path),
  }
}

// Keep the local queue separate from the PostgreSQL application store.
export const triggerQueue = (dialect: string) =>
  dialect === "sqlite"
    ? LocalQueueServiceLive
    : Layer.effect(
        QueueService,
        Effect.gen(function* () {
          const queue = yield* QueueService
          const sql = yield* SqlClient.SqlClient
          const withQueueDb = Effect.provideService(SqlClient.SqlClient, sql)
          return QueueService.of({
            ...queue,
            queueInTransaction: false,
            enqueue: (name, payload, options) =>
              queue.enqueue(name, payload, options).pipe(withQueueDb),
            rawClaim: (name, timeout) =>
              queue.rawClaim(name, timeout).pipe(withQueueDb),
            acknowledge: (id, receipt) =>
              queue.acknowledge(id, receipt).pipe(withQueueDb),
          })
        }),
      ).pipe(
        Layer.provide(LocalQueueServiceLive),
        Layer.provide(SqliteDatabaseTest),
      )

type Seed = ReturnType<typeof makeEmbeddedStartOrganisation>
export const triggerQueries = (seed: Seed, id?: string) =>
  Effect.gen(function* () {
    const system = yield* systemSchema
    const services = yield* Effect.context<
      AuthorizationService | QueueService
    >()
    const runtime = yield* Effect.acquireRelease(
      Effect.sync(() => ManagedRuntime.make(Layer.succeedContext(services))),
      (rt) => Effect.promise(() => rt.dispose()),
    )
    const schema = transformSchemaWithAuthDirective(
      createSchema<UserContext>({
        typeDefs: [
          yield* Effect.promise(() =>
            Bun.file(
              new URL(import.meta.resolve("@pf/graphql-schema/rxdb.graphql")),
            ).text(),
          ),
          system.typeDefs,
        ],
        resolvers: system.resolvers,
      }),
      createResolverExecutor(runtime),
    )
    const yoga = createYoga({
      schema,
      logging: false,
      context: ({ request }) =>
        makeContext(
          `${request.headers.get("user")}@example.com`,
          seed.rolePath,
          seed.orgUnitPath,
        ),
    })
    const request = (name: string, query: string) =>
      Effect.promise(async () => {
        const response = await yoga.fetch("http://localhost/graphql", {
          method: "POST",
          headers: { "Content-Type": "application/json", user: name },
          body: JSON.stringify({ query, variables: { id } }),
        })
        const result = await response.json()
        expect(result.errors).toBeUndefined()
        return result.data
      })
    const page = (name = "operator") =>
      request(
        name,
        "{ executions { nodes { id } ...History } } fragment History on ExecutionListPage { triggerStarts { id status error canRetry eventReference triggerId source executionId retryCount } hasMoreTriggerStarts }",
      ).pipe(Effect.map((data) => data.executions))
    const retry = (name: string) =>
      request(name, "mutation($id: ID!) { retryTriggerStart(id:$id) }").pipe(
        Effect.map((data) => data.retryTriggerStart),
      )

    return { request, page, retry }
  })

interface TriggerRuntime {
  readonly post: (request: Request) => Effect.Effect<Response>
  readonly deliver: Effect.Effect<void, unknown, unknown>
  readonly recover: Effect.Effect<number, unknown, unknown>
  readonly page: Effect.Effect<{
    nodes: { id: string }[]
    triggerStarts: { id: string; eventReference: string; status: string }[]
  }>
  readonly state: (
    id: string,
  ) => Effect.Effect<Record<string, unknown> | undefined, unknown, unknown>
}

/** @public Shared with plugin test suites outside the local runtime workspace. */
export function testTriggerPlugin(
  name: string,
  register: (seed: Seed) => ServerPluginRegistration,
  exercise: (runtime: TriggerRuntime) => Effect.Effect<void, unknown, unknown>,
) {
  const run = <R>(db: GraphqlDbCase<R>) =>
    it(`${name} (${db.name})`, async () => {
      const seed = makeEmbeddedStartOrganisation(randomUUID())
      const plugins = await Effect.runPromise(
        parseServerPluginRegistrations([register(seed)]),
      )
      const dispatcher = makeJobDispatcher({
        [TRIGGER_START_QUEUE]: jobHandler(triggerStartHandler),
      })
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.nowUnsafe()))
          yield* db.storeOrganisation(seed.org)
          const fs = yield* FileSystem.FileSystem
          const dir = yield* fs.makeTempDirectoryScoped()
          const policy = `${dir}/starts.cedar`
          yield* fs.writeFileString(
            policy,
            'permit(principal == PF::ProviderUser::"operator@example.com", action == PF::Action::"view", resource is PF::Execution);',
          )
          const queue = yield* QueueService
          const route = yield* makeServerPluginWebhookRouter
          yield* Effect.gen(function* () {
            const { page } = yield* triggerQueries(seed)
            yield* exercise({
              post: (request) =>
                Option.getOrThrow(Option.fromNullishOr(route(request))),
              page: page(),
              deliver: Effect.gen(function* () {
                const job = Option.getOrThrow(
                  yield* queue.rawClaim(
                    TRIGGER_START_QUEUE,
                    Duration.minutes(5),
                  ),
                )
                expect(yield* dispatcher.dispatch(job)).toEqual({
                  kind: "acknowledge",
                })
                yield* queue.acknowledge(job.jobId, job.receipt)
              }),
              recover: TestClock.adjust("15 seconds").pipe(
                Effect.andThen(recoverTriggerStarts()),
              ),
              state: (id) =>
                db
                  .getProcessStateByExecutionId(id)
                  .pipe(Effect.map((row) => row?.state)),
            })
          }).pipe(
            Effect.provide(
              LocalCedarAuthorizationLive.pipe(
                Layer.provide(organisationCedarConfig(seed.org, [policy], [])),
              ),
            ),
          )
        }).pipe(
          Effect.scoped,
          Effect.provide(triggerQueue(db.name)),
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
              plugins,
            ),
          ),
          Effect.provide(NodeFileSystem.layer),
          Effect.provide(db.layer),
        ) as Effect.Effect<void, unknown>,
      )
    }, 60000)
  run(sqliteDbCase)
  if (process.env["PF_RUNTIME_LOCAL_POSTGRES_DB_SPECS"] === "1")
    run(postgresDbCase)
}
