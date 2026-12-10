import { Option, Schema } from "effect"
import { ClientError } from "graphql-request"
import { executionLink } from "./executions"
import { type ReadTool, toolError } from "./read-tool"
import { toolData } from "./result"
import {
  abandonExecution,
  restartExecution,
} from "@/lib/graphql/execution-queries"

const isGraphqlAuthorizationFailure = (cause: unknown): boolean => {
  if (!(cause instanceof ClientError)) return false
  const code = cause.response.errors?.[0]?.extensions?.["code"]
  return code === "NotAuthorized" || code === "UNAUTHENTICATED"
}

const maxReasonLength = 1000
const AbandonArguments = Schema.Struct({
  executionId: Schema.NonEmptyString,
  reason: Schema.optionalKey(
    Schema.Trim.check(Schema.isBetweenCodePoints(1, maxReasonLength)),
  ),
  confirmed: Schema.Literal(true),
})

const unconfirmed =
  "Abandon is unconfirmed. Read the Execution with get_execution before retrying."

export const abandonExecutionTool = {
  metadata: {
    name: "abandon_execution",
    description:
      "Abandon (cancel) one exact Running or Failed Execution only after the person explicitly asks you to. It cannot be undone: open To-Dos are withdrawn and scheduled flows are cancelled. Identify the Execution with list_executions/get_execution first and confirm with the person, by name and start date, which Execution it is. For several Executions, call once per Execution after the person confirms the list. If the reply is lost, read the Execution with get_execution before retrying.",
    inputSchema: {
      type: "object",
      properties: {
        executionId: { type: "string", minLength: 1 },
        reason: {
          type: "string",
          minLength: 1,
          maxLength: maxReasonLength,
          description:
            "Optional reason for abandoning the Execution. Whitespace is trimmed.",
        },
        confirmed: { type: "boolean", const: true },
      },
      required: ["executionId", "confirmed"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    },
  },
  call: async ({ client, origin }, input) => {
    const args = Schema.decodeUnknownOption(AbandonArguments, {
      onExcessProperty: "error",
    })(input)
    if (Option.isNone(args)) return toolError("Invalid tool arguments.")
    const { executionId, reason } = args.value

    try {
      const result = await abandonExecution(client, executionId, reason)
      if (result.success)
        return toolData({
          status: "abandoned",
          executionId,
          ...(reason === undefined ? {} : { reason }),
          executionUrl: executionLink(origin, executionId),
        })

      const error =
        result.error ?? "The runtime rejected abandoning this Execution."
      const text =
        error === "Only running or failed executions can be abandoned"
          ? `${error}. Check get_execution for its current status.`
          : error
      return {
        ...toolError(text),
        structuredContent: { status: "rejected", executionId, error },
      }
    } catch (cause) {
      return toolError(
        isGraphqlAuthorizationFailure(cause)
          ? "The runtime did not authorize abandoning this Execution."
          : unconfirmed,
      )
    }
  },
} satisfies ReadTool

const nonBlank = /\S/
const RestartArguments = Schema.Struct({
  executionId: Schema.NonEmptyString.check(Schema.isPattern(nonBlank)),
  confirmed: Schema.Literal(true),
})
const restartUnconfirmed =
  "Restart is unconfirmed. Read the Execution with get_execution before retrying."

export const restartExecutionTool = {
  metadata: {
    name: "restart_execution",
    description:
      "Restart one failed Execution in place. Identify the exact Execution with get_execution and confirm the target with the user before calling with confirmed: true. If the outcome is unknown, read the Execution again with get_execution before retrying.",
    inputSchema: {
      type: "object",
      properties: {
        executionId: { type: "string", minLength: 1, pattern: nonBlank.source },
        confirmed: { type: "boolean", const: true },
      },
      required: ["executionId", "confirmed"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false },
  },
  call: async ({ client, origin }, input) => {
    const args = Schema.decodeUnknownOption(RestartArguments, {
      onExcessProperty: "error",
    })(input)
    if (Option.isNone(args)) return toolError("Invalid tool arguments.")
    const { executionId } = args.value

    try {
      const result = await restartExecution(client, executionId)
      if (result?.success === false) {
        const error =
          result.error ?? "The runtime rejected restarting this Execution."
        return {
          ...toolError(error),
          structuredContent: { status: "rejected", executionId, error },
        }
      }
      if (result?.success === true && typeof result.restartedCount === "number")
        return toolData({
          status: "restarted",
          executionId,
          executionUrl: executionLink(origin, executionId),
          restartedCount: result.restartedCount,
        })

      return toolError(restartUnconfirmed)
    } catch (cause) {
      return toolError(
        isGraphqlAuthorizationFailure(cause)
          ? "The runtime did not authorize restarting this Execution."
          : restartUnconfirmed,
      )
    }
  },
} satisfies ReadTool
