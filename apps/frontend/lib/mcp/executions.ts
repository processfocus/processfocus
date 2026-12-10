import { Data, Effect, Schema } from "effect"
import { defineReadTool } from "./read-tool"
import { graphql } from "@/lib/generated/gql"
import { fetchProcessStateForExecution } from "@/lib/graphql/execution-queries"

const executionsQuery = graphql(`
  query McpExecutions($page: Int!, $limit: Int!, $processPath: String, $status: String) {
    executions(page: $page, limit: $limit, processPath: $processPath, status: $status) {
      page
      limit
      hasNextPage
      nodes { id processPath processName status startedAt finishedAt }
    }
  }
`)

const executionQuery = graphql(`
  query McpExecution($id: ID!) {
    execution(id: $id) {
      id
      processPath
      processName
      status
      startedAt
      finishedAt
      estimatedCompletionAt
      canAbandonExecution
      steps { id name path status startedAt completedAt }
    }
  }
`)

const statuses = ["Running", "Completed", "Failed", "Not started", "Abandoned"]
const maxPage = 2147483647
const maxLimit = 100
const defaultLimit = 25
const pageNumber = (maximum: number) =>
  Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum })))

const ListArguments = Schema.Struct({
  page: Schema.optionalKey(pageNumber(maxPage)),
  limit: Schema.optionalKey(pageNumber(maxLimit)),
  processPath: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description: "Exact Process path, e.g. /finance/purchase-request.",
    }),
  ),
  status: Schema.optionalKey(Schema.Literals(statuses)),
})

const DetailArguments = Schema.Struct({ id: Schema.NonEmptyString })

class ExecutionUnavailable extends Data.TaggedError("ExecutionUnavailable") {}

export const executionLink = (origin: string, id: string): string =>
  new URL(`/executions/${encodeURIComponent(id)}`, origin).href

const executionListTool = defineReadTool({
  name: "list_executions",
  description:
    "List Executions you may view, including work started by others. Optionally filter by Process path and recorded status. Start at page 1 with 25 results by default, and continue while hasNextPage is true.",
  args: ListArguments,
  failure: "The runtime did not authorize or return the Execution list.",
  read: (
    { client, origin },
    { page = 1, limit = defaultLimit, processPath, status },
  ) =>
    Effect.tryPromise(() =>
      client.request(executionsQuery, {
        page,
        limit,
        processPath,
        status,
      }),
    ).pipe(
      Effect.map(({ executions }) => ({
        ...executions,
        nodes: executions.nodes.map((node) => ({
          ...node,
          link: executionLink(origin, node.id),
        })),
      })),
    ),
})

const executionDetailTool = defineReadTool({
  name: "get_execution",
  description:
    "Read the recorded status, timeline, current Steps, Dashboard link, and any runtime completion estimate for an Execution you may view. When abandon_execution is available, canAbandon tells you whether you may abandon this specific Execution.",
  args: DetailArguments,
  failure: "Execution not available.",
  read: ({ client, origin, canAbandonExecutions }, args) =>
    Effect.gen(function* () {
      const { execution } = yield* Effect.tryPromise(() =>
        client.request(executionQuery, args),
      )
      if (!execution) return yield* new ExecutionUnavailable()
      const { steps, estimatedCompletionAt, canAbandonExecution, ...progress } =
        execution
      const isCurrent = (step: (typeof steps)[number]) =>
        step.status === "Waiting" || step.status === "Correction Required"
      return {
        ...progress,
        timeline: steps.filter((step) => step.status !== "Potential"),
        currentSteps:
          progress.status === "Running" ? steps.filter(isCurrent) : [],
        link: executionLink(origin, progress.id),
        ...(estimatedCompletionAt == null ? {} : { estimatedCompletionAt }),
        ...(canAbandonExecutions
          ? { canAbandon: canAbandonExecution === true }
          : {}),
      }
    }),
})

const processStateTool = defineReadTool({
  name: "get_process_state",
  description:
    "Read the stored Process State JSON for one Execution by ID. Requires the showProcessState permission.",
  args: Schema.Struct({ executionId: Schema.NonEmptyString }),
  failure: "The runtime did not authorize or return Process State.",
  read: ({ client }, { executionId }) =>
    Effect.tryPromise(() =>
      fetchProcessStateForExecution(client, executionId),
    ).pipe(
      Effect.map((processState) =>
        processState == null
          ? { executionId, status: "unavailable" }
          : { executionId, processState },
      ),
    ),
})

export const executionTools = [
  executionListTool,
  executionDetailTool,
  processStateTool,
]
