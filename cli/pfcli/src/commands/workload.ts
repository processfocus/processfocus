import { Console, Effect } from "effect"
import { CliError } from "../errors"
import { graphqlRequestWithCredentials } from "../utils/graphql-client"

const fields = `clientId targetEnvironmentId name enabled status repository ref workflowRef environment permissions
  targetIssuer assertionAudience expiresAt repositoryId repositoryOwnerId workflowExample`

export const runWorkloadList = (
  projectId: string,
  targetEnvironmentId: string,
  clientId?: string,
) =>
  Effect.gen(function* () {
    const result = yield* graphqlRequestWithCredentials<{
      projectWorkloads: readonly { clientId: string }[]
    }>(
      `query($projectId: String!, $targetEnvironmentId: String!) { projectWorkloads(projectId: $projectId, targetEnvironmentId: $targetEnvironmentId) { ${fields} } }`,
      { projectId, targetEnvironmentId },
    )
    const selected = clientId
      ? result.projectWorkloads.find((item) => item.clientId === clientId)
      : result.projectWorkloads
    if (!selected)
      return yield* new CliError({
        message: "Federated identity not found in environment",
      })
    yield* Console.log(JSON.stringify(selected, null, 2))
  })

export const runWorkloadSave = (
  projectId: string,
  targetEnvironmentId: string,
  clientId: string | undefined,
  input: {
    name: string
    repository: string
    branch: string
    workflow: string
    environment?: string | undefined
    permissions: readonly string[]
    enabled: boolean
  },
) =>
  Effect.gen(function* () {
    const result = yield* graphqlRequestWithCredentials<{
      saveProjectWorkload: unknown
    }>(
      `mutation($projectId: String!, $targetEnvironmentId: String!, $clientId: String, $input: ProjectWorkloadInput!) {
      saveProjectWorkload(projectId: $projectId, targetEnvironmentId: $targetEnvironmentId, clientId: $clientId, input: $input) { ${fields} }
    }`,
      { projectId, targetEnvironmentId, clientId, input },
    )
    yield* Console.log(JSON.stringify(result.saveProjectWorkload, null, 2))
  })

export const runWorkloadRemove = (
  projectId: string,
  targetEnvironmentId: string,
  clientId: string,
) =>
  Effect.gen(function* () {
    yield* graphqlRequestWithCredentials(
      `mutation($projectId: String!, $targetEnvironmentId: String!, $clientId: String!) { removeProjectWorkload(projectId: $projectId, targetEnvironmentId: $targetEnvironmentId, clientId: $clientId) }`,
      { projectId, targetEnvironmentId, clientId },
    )
    yield* Console.log("Federated identity removed.")
  })
