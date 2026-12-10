import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { Effect } from "effect"
import type { GraphQLClient } from "graphql-request"
import { abandonExecutionTool, restartExecutionTool } from "./execution-writes"
import { executionTools } from "./executions"
import {
  inspectListForm,
  listWriteTools,
  reportLostListWrite,
} from "./list-writes"
import { listTools } from "./lists"
import type { McpAccess } from "./oauth"
import { callProcessTool, processTools } from "./processes"
import { completeTodoTool, inspectTodoForm, listMyTodos } from "./todos"
import { graphql } from "@/lib/generated/gql"
import { createServerGraphqlClient } from "@/lib/graphql/server-client"

const abandonCapabilityQuery = graphql(`
  query McpAbandonCapability {
    canAbandonExecutions
  }
`)

const readTools = [
  listMyTodos,
  inspectTodoForm,
  ...listTools,
  inspectListForm,
  reportLostListWrite,
  ...executionTools,
]
const tools = [
  ...readTools,
  completeTodoTool,
  ...listWriteTools,
  restartExecutionTool,
]

export const handleMcp = async (
  request: Request,
  access: McpAccess,
  origin: string,
): Promise<Response> => {
  const server = new Server(
    { name: "process-focus", version: "1.0.0" },
    { capabilities: { tools: {} } },
  )
  let graphqlClient: GraphQLClient | undefined
  const getClient = () =>
    (graphqlClient ??= createServerGraphqlClient(access.accessToken))
  const canAbandonExecutions =
    access.canAct &&
    (await Effect.runPromise(
      Effect.tryPromise(() => getClient().request(abandonCapabilityQuery)).pipe(
        Effect.match({
          onSuccess: (result) => result?.canAbandonExecutions === true,
          onFailure: () => false,
        }),
      ),
    ))
  const available = access.canAct
    ? canAbandonExecutions
      ? [...tools, abandonExecutionTool]
      : tools
    : readTools
  const processes = access.canAct
    ? processTools
    : processTools.filter((tool) => tool.annotations?.readOnlyHint)
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [...available.map((tool) => tool.metadata), ...processes],
  }))
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    const tool = available.find((tool) => tool.metadata.name === params.name)
    const input = params.arguments ?? {}
    if (!tool && processes.some((tool) => tool.name === params.name))
      return Effect.runPromise(
        callProcessTool({
          client: getClient(),
          access,
          origin,
          name: params.name,
          input,
        }),
      )
    if (!tool)
      return {
        isError: true,
        content: [{ type: "text", text: "Unknown tool." }],
      }
    return tool.call(
      {
        client: getClient(),
        origin,
        canAbandonExecutions,
      },
      input,
    )
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  })
  await server.connect(transport)
  try {
    return await transport.handleRequest(request)
  } finally {
    await server.close()
  }
}
