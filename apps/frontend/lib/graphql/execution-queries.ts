import { Schema } from "effect"
import type { GraphQLClient } from "graphql-request"
import { graphql } from "@/lib/generated/gql"

const processStateForExecutionQuery = graphql(`
  query ProcessStateForExecution($executionId: ID!) {
    processStateForExecution(executionId: $executionId)
  }
`)

export const fetchProcessStateForExecution = async (
  client: GraphQLClient,
  executionId: string,
) => {
  const data = await client.request(processStateForExecutionQuery, {
    executionId,
  })
  return data.processStateForExecution
}

const restartExecutionMutation = graphql(`
  mutation RestartExecution($executionId: ID!) {
    restartExecution(executionId: $executionId) {
      success
      restartedCount
      error
    }
  }
`)

/**
 * Restart a failed execution
 * @param client - GraphQL client to use
 * @param executionId - The execution ID to restart
 * @returns The result of the restart operation
 */
export const restartExecution = async (
  client: GraphQLClient,
  executionId: string,
) => {
  const data = await client.request(restartExecutionMutation, { executionId })
  return data.restartExecution
}

const abandonExecutionMutation = graphql(`
  mutation AbandonExecution($executionId: ID!, $reason: String) {
    abandonExecution(executionId: $executionId, reason: $reason) {
      success
      error
    }
  }
`)

/**
 * Abandon a running execution
 * @param client - GraphQL client to use
 * @param executionId - The execution ID to abandon
 * @param reason - Optional reason for abandoning the execution
 * @returns The result of the abandon operation
 */
export const abandonExecution = async (
  client: GraphQLClient,
  executionId: string,
  reason?: string,
) => {
  const data = await client.request(abandonExecutionMutation, {
    executionId,
    reason,
  })
  return data.abandonExecution
}

const triggerStartsQuery = graphql(`
  query ExecutionTriggerStarts($page: Int!) {
    executions(page: $page, limit: 100) {
      hasMoreTriggerStarts
      triggerStarts {
        id
        triggerId
        eventReference
        processPath
        status
        acceptedAt
        nextAttemptAt
        source
        history
        error
        canRetry
        executionId
      }
    }
  }
`)

const decodeSource = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.String),
)
const decodeHistory = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      at: Schema.String,
      status: Schema.String,
      error: Schema.NullOr(Schema.String),
    }),
  ),
)

export async function fetchTriggerStarts(
  client: GraphQLClient,
  signal: AbortSignal,
) {
  const starts = []
  for (let page = 1; ; page++) {
    const { executions } = await client.request({
      document: triggerStartsQuery,
      variables: { page },
      signal,
    })
    for (const start of executions.triggerStarts) {
      starts.push({
        ...start,
        source: decodeSource(start.source),
        // History is append-only; two attempts can share a timestamp and status.
        history: decodeHistory(start.history).map((entry, index) => ({
          ...entry,
          attemptNumber: index + 1,
        })),
      })
    }
    if (!executions.hasMoreTriggerStarts) return starts
  }
}

export type TriggerStart = Awaited<
  ReturnType<typeof fetchTriggerStarts>
>[number]

export const retryTriggerStartMutation = graphql(`
  mutation RetryTriggerStart($id: ID!) {
    retryTriggerStart(id: $id)
  }
`)
