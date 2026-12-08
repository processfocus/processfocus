import {
  CallToolResultSchema,
  JSONRPCResultResponseSchema,
  ListToolsResultSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Schema } from "effect"
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"

mock.module("server-only", () => ({}))

const { handleMcp } = await import("../lib/mcp/server")
const origin = "https://dashboard.example.test"
const abandon = { executionId: "pex-123", confirmed: true }
const capabilityOperation = "McpAbandonCapability"
const mutationOperation = "AbandonExecution"
const graphQL = mock<(operation: string, variables: unknown) => Response>()
const GraphqlRequest = Schema.Struct({
  operationName: Schema.String,
  variables: Schema.optionalKey(Schema.Unknown),
})

beforeEach(() => {
  graphQL.mockReset()
  spyOn(globalThis, "fetch").mockImplementation(async (_request, init) => {
    const { operationName, variables } = Schema.decodeUnknownSync(
      GraphqlRequest,
    )(JSON.parse(String(init?.body)))
    return graphQL(operationName, variables)
  })
})
afterEach(() => mock.restore())

async function connect(canAct: boolean) {
  const rpc = (message: object) =>
    handleMcp(
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      }),
      { canAct, accessToken: "test-token", generationId: "generation" },
      origin,
    )
  const initialized = await rpc({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      clientInfo: { name: "test", version: "1" },
      capabilities: {},
    },
  })
  expect(initialized.status).toBe(200)
  expect((await rpc({ method: "notifications/initialized" })).status).toBe(202)
  return {
    listTools: async () => {
      const response = await rpc({ id: 2, method: "tools/list" })
      const { result } = JSONRPCResultResponseSchema.parse(
        await response.json(),
      )
      return ListToolsResultSchema.parse(result).tools
    },
    callAbandon: async (args: object) => {
      const response = await rpc({
        id: 3,
        method: "tools/call",
        params: { name: "abandon_execution", arguments: args },
      })
      const { result } = JSONRPCResultResponseSchema.parse(
        await response.json(),
      )
      return CallToolResultSchema.parse(result)
    },
  }
}

function replyWith(capability: boolean | Error, mutation?: object | Error) {
  graphQL.mockImplementation((operation) => {
    if (operation === capabilityOperation) {
      if (capability instanceof Error) throw capability
      return Response.json({ data: { canAbandonExecutions: capability } })
    }
    if (operation === mutationOperation && mutation !== undefined) {
      if (mutation instanceof Error) throw mutation
      return Response.json(mutation)
    }
    throw new Error(`Unexpected GraphQL operation: ${operation}`)
  })
}

test("lists the confirmed, single-Execution abandon tool for a permitted acting client", async () => {
  replyWith(true)
  const { listTools } = await connect(true)
  expect(
    (await listTools()).find((tool) => tool.name === "abandon_execution"),
  ).toMatchObject({
    inputSchema: {
      type: "object",
      properties: {
        executionId: { type: "string", minLength: 1 },
        reason: { type: "string", minLength: 1, maxLength: 1000 },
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
  })
})

test.each([
  { name: "no Step permission", canAct: true, capability: false },
  {
    name: "unavailable permission check",
    canAct: true,
    capability: new Error("offline"),
  },
  { name: "view-only access", canAct: false, capability: true },
])("hides and refuses abandon with $name", async ({ canAct, capability }) => {
  replyWith(capability)
  const { listTools, callAbandon } = await connect(canAct)
  expect((await listTools()).map((tool) => tool.name)).not.toContain(
    "abandon_execution",
  )
  expect(await callAbandon(abandon)).toMatchObject({
    isError: true,
    content: [{ type: "text", text: "Unknown tool." }],
  })
  const operations = graphQL.mock.calls.map(([operation]) => operation)
  expect(operations).not.toContain(mutationOperation)
  if (!canAct) expect(operations).toEqual([])
})

test("abandons through the runtime mutation and reports the exact Execution", async () => {
  replyWith(true, {
    data: { abandonExecution: { success: true, error: null } },
  })
  const { callAbandon } = await connect(true)
  expect(
    await callAbandon({ ...abandon, reason: "  No longer needed  " }),
  ).toMatchObject({
    structuredContent: {
      status: "abandoned",
      executionId: "pex-123",
      reason: "No longer needed",
      executionUrl: `${origin}/executions/pex-123`,
    },
  })
  expect(graphQL).toHaveBeenLastCalledWith(mutationOperation, {
    executionId: "pex-123",
    reason: "No longer needed",
  })
})

test.each([
  {
    error: "Not authorized to abandon this execution",
    text: "Not authorized to abandon this execution",
  },
  {
    error: "Only running or failed executions can be abandoned",
    text: "Only running or failed executions can be abandoned. Check get_execution for its current status.",
  },
])("reports the runtime rejection: $error", async ({ error, text }) => {
  replyWith(true, { data: { abandonExecution: { success: false, error } } })
  const { callAbandon } = await connect(true)
  expect(await callAbandon(abandon)).toMatchObject({
    isError: true,
    content: [{ type: "text", text }],
    structuredContent: { status: "rejected", executionId: "pex-123", error },
  })
})

test.each([
  ...["NotAuthorized", "UNAUTHENTICATED"].map((code) => ({
    mutation: { errors: [{ message: "Access denied", extensions: { code } }] },
    text: "The runtime did not authorize abandoning this Execution.",
  })),
  {
    mutation: new Error("Connection lost"),
    text: "Abandon is unconfirmed. Read the Execution with get_execution before retrying.",
  },
])("reports a failed mutation request: $text", async ({ mutation, text }) => {
  replyWith(true, mutation)
  const { callAbandon } = await connect(true)
  expect(await callAbandon(abandon)).toMatchObject({
    isError: true,
    content: [{ type: "text", text }],
  })
})

test("rejects invalid arguments without sending a mutation", async () => {
  replyWith(true)
  const { callAbandon } = await connect(true)
  for (const args of [
    { executionId: abandon.executionId },
    { ...abandon, confirmed: false },
    { ...abandon, extra: true },
    { ...abandon, executionId: "" },
    { ...abandon, reason: "   " },
    { ...abandon, reason: "x".repeat(1001) },
  ]) {
    expect(await callAbandon(args)).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Invalid tool arguments." }],
    })
  }
  expect(graphQL.mock.calls.map(([operation]) => operation)).not.toContain(
    mutationOperation,
  )
})
