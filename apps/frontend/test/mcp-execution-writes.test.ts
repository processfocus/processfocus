import {
  CallToolResultSchema,
  JSONRPCResultResponseSchema,
  ListToolsResultSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Schema } from "effect"
import { mockBackendHttp } from "./support/mock-backend-http"
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"

mock.module("server-only", () => ({}))
mockBackendHttp()

const { handleMcp } = await import("../lib/mcp/server")
const origin = "https://dashboard.example.test"
const accessToken = "delegated-test-token"
const abandon = { executionId: "pex-123", confirmed: true }
const capabilityOperation = "McpAbandonCapability"
const abandonOperation = "AbandonExecution"
const restartOperation = "RestartExecution"
const graphQL =
  mock<
    (
      operation: string,
      variables: unknown,
      authorization: string | null,
    ) => Response
  >()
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
    return graphQL(
      operationName,
      variables,
      new Headers(init?.headers).get("Authorization"),
    )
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
      { canAct, accessToken, generationId: "generation" },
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
    callTool: async (name: string, args: object) => {
      const response = await rpc({
        id: 3,
        method: "tools/call",
        params: { name, arguments: args },
      })
      const { result } = JSONRPCResultResponseSchema.parse(
        await response.json(),
      )
      return CallToolResultSchema.parse(result)
    },
  }
}

function replyWith(
  capability: boolean | Error,
  mutation?: { operation: string; result: object | Error },
) {
  graphQL.mockImplementation((operation) => {
    if (operation === capabilityOperation) {
      if (capability instanceof Error) throw capability
      return Response.json({ data: { canAbandonExecutions: capability } })
    }
    if (operation === mutation?.operation) {
      if (mutation.result instanceof Error) throw mutation.result
      return Response.json(mutation.result)
    }
    throw new Error(`Unexpected GraphQL operation: ${operation}`)
  })
}

function replyToAbandon(result: object | Error) {
  replyWith(true, { operation: abandonOperation, result })
}

function replyToRestart(result: object | Error) {
  replyWith(false, { operation: restartOperation, result })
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
  const { listTools, callTool } = await connect(canAct)
  expect((await listTools()).map((tool) => tool.name)).not.toContain(
    "abandon_execution",
  )
  expect(await callTool("abandon_execution", abandon)).toMatchObject({
    isError: true,
    content: [{ type: "text", text: "Unknown tool." }],
  })
  const operations = graphQL.mock.calls.map(([operation]) => operation)
  expect(operations).not.toContain(abandonOperation)
  if (!canAct) expect(operations).toEqual([])
})

test("abandons through the runtime mutation and reports the exact Execution", async () => {
  replyToAbandon({
    data: { abandonExecution: { success: true, error: null } },
  })
  const { callTool } = await connect(true)
  expect(
    await callTool("abandon_execution", {
      ...abandon,
      reason: "  No longer needed  ",
    }),
  ).toMatchObject({
    structuredContent: {
      status: "abandoned",
      executionId: "pex-123",
      reason: "No longer needed",
      executionUrl: `${origin}/executions/pex-123`,
    },
  })
  expect(graphQL).toHaveBeenLastCalledWith(
    abandonOperation,
    { executionId: "pex-123", reason: "No longer needed" },
    `Bearer ${accessToken}`,
  )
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
  replyToAbandon({ data: { abandonExecution: { success: false, error } } })
  const { callTool } = await connect(true)
  expect(await callTool("abandon_execution", abandon)).toMatchObject({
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
  replyToAbandon(mutation)
  const { callTool } = await connect(true)
  expect(await callTool("abandon_execution", abandon)).toMatchObject({
    isError: true,
    content: [{ type: "text", text }],
  })
})

test("rejects invalid arguments without sending a mutation", async () => {
  replyWith(true)
  const { callTool } = await connect(true)
  for (const args of [
    { executionId: abandon.executionId },
    { ...abandon, confirmed: false },
    { ...abandon, extra: true },
    { ...abandon, executionId: "" },
    { ...abandon, reason: "   " },
    { ...abandon, reason: "x".repeat(1001) },
  ]) {
    expect(await callTool("abandon_execution", args)).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Invalid tool arguments." }],
    })
  }
  expect(graphQL.mock.calls.map(([operation]) => operation)).not.toContain(
    abandonOperation,
  )
})

const restart = { executionId: "pex-456", confirmed: true }
const restartToolName = "restart_execution"

test("lists restart for an acting client even without abandon permission", async () => {
  replyWith(false)
  const { listTools } = await connect(true)
  expect(
    (await listTools()).find((tool) => tool.name === restartToolName),
  ).toMatchObject({
    description: expect.stringContaining("get_execution"),
    inputSchema: {
      properties: {
        executionId: { type: "string" },
        confirmed: { const: true },
      },
      required: ["executionId", "confirmed"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, idempotentHint: false },
  })
})

test("hides restart from View work and rejects a direct call before reaching GraphQL", async () => {
  const { listTools, callTool } = await connect(false)
  expect((await listTools()).map((tool) => tool.name)).not.toContain(
    restartToolName,
  )
  expect(await callTool(restartToolName, restart)).toMatchObject({
    isError: true,
    content: [{ type: "text", text: "Unknown tool." }],
  })
  expect(graphQL).not.toHaveBeenCalled()
})

test("rejects restart without an exact ID and explicit confirmation", async () => {
  replyWith(false)
  const { callTool } = await connect(true)
  for (const args of [
    { confirmed: true },
    { ...restart, executionId: "" },
    { ...restart, executionId: " " },
    { ...restart, executionId: ["pex-456", "pex-789"] },
    { executionId: restart.executionId },
    { ...restart, confirmed: false },
    { ...restart, confirmed: "true" },
    { ...restart, reason: "extra field" },
  ]) {
    expect(await callTool(restartToolName, args)).toMatchObject({
      isError: true,
      content: [{ type: "text", text: "Invalid tool arguments." }],
    })
  }
  expect(graphQL.mock.calls.map(([operation]) => operation)).not.toContain(
    restartOperation,
  )
})

test.each([0, 2])(
  "returns the original Execution and runtime count %i using delegated access",
  async (restartedCount) => {
    replyToRestart({
      data: {
        restartExecution: { success: true, restartedCount, error: null },
      },
    })
    const { callTool } = await connect(true)
    expect(await callTool(restartToolName, restart)).toMatchObject({
      structuredContent: {
        status: "restarted",
        executionId: restart.executionId,
        executionUrl: `${origin}/executions/${restart.executionId}`,
        restartedCount,
      },
    })
    expect(
      graphQL.mock.calls.filter(
        ([operation]) => operation !== capabilityOperation,
      ),
    ).toEqual([
      [
        restartOperation,
        { executionId: restart.executionId },
        `Bearer ${accessToken}`,
      ],
    ])
  },
)

test.each([
  "Not authorized to restart this execution",
  "No failed todos found for this execution",
  "Execution not found: pex-456",
])("reports the runtime's restart rejection: %s", async (error) => {
  replyToRestart({
    data: { restartExecution: { success: false, restartedCount: 0, error } },
  })
  const { callTool } = await connect(true)
  expect(await callTool(restartToolName, restart)).toMatchObject({
    isError: true,
    content: [{ type: "text", text: error }],
    structuredContent: {
      status: "rejected",
      executionId: restart.executionId,
      error,
    },
  })
})

test.each(["NotAuthorized", "UNAUTHENTICATED"])(
  "reports a GraphQL authorization failure (%s)",
  async (code) => {
    replyToRestart({
      errors: [{ message: "Access denied", extensions: { code } }],
    })
    const { callTool } = await connect(true)
    expect(await callTool(restartToolName, restart)).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "The runtime did not authorize restarting this Execution.",
        },
      ],
    })
  },
)

test.each([
  { name: "the connection drops", result: new Error("Connection lost") },
  {
    name: "GraphQL reports an unexpected error",
    result: { errors: [{ message: "Internal error" }] },
  },
  {
    name: "the runtime does not return a count",
    result: {
      data: { restartExecution: { success: true, restartedCount: null } },
    },
  },
])(
  "asks the client to inspect before retrying when $name",
  async ({ result }) => {
    replyToRestart(result)
    const { callTool } = await connect(true)
    expect(await callTool(restartToolName, restart)).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "Restart is unconfirmed. Read the Execution with get_execution before retrying.",
        },
      ],
    })
    expect(
      graphQL.mock.calls.filter(
        ([operation]) => operation === restartOperation,
      ),
    ).toHaveLength(1)
  },
)
