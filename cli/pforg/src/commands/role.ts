import { Console, Effect, Schema } from "effect"
import type { HttpClient } from "effect/http"
import { CliError } from "../errors"
import { graphqlRequest } from "../utils/graphql-client"

const RoleChange = Schema.Struct({
  success: Schema.Boolean,
  email: Schema.String,
  rolePath: Schema.String,
  unchanged: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

const invalidResponse = () =>
  new CliError({ message: "GraphQL role response has an invalid payload" })

export const runRoleChange = (
  operation: "grant" | "revoke",
  input: { readonly email: string; readonly rolePath: string },
): Effect.Effect<void, CliError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const grant = operation === "grant"
    const field = grant ? "grantProviderUserRole" : "revokeProviderUserRole"
    const unchanged = grant ? "alreadyHadRole" : "didNotHaveRole"
    const data = yield* graphqlRequest(
      `mutation($email: String!, $rolePath: String!) {
        result: ${field}(email: $email, rolePath: $rolePath) {
          success email rolePath unchanged: ${unchanged} error
        }
      }`,
      { variables: input },
    )
    const result = yield* Schema.decodeUnknownEffect(RoleChange)(
      data["result"],
    ).pipe(Effect.mapError(invalidResponse))

    if (!result.success) {
      let message: string
      switch (result.error) {
        case "PROVIDER_USER_NOT_FOUND":
          message = `Provider user not found: ${input.email.trim()}`
          break
        case "ROLE_NOT_FOUND":
          message = `Role not found: ${input.rolePath}`
          break
        case "OWN_ADMINISTRATOR_ROLE":
          message = "Cannot revoke your own /Administrator role."
          break
        case "LAST_ADMINISTRATOR_ROLE":
          message = "Cannot revoke the last /Administrator role."
          break
        default:
          message = `Could not ${operation} the role.`
      }
      return yield* new CliError({ message })
    }

    const action = grant
      ? result.unchanged
        ? "already had role"
        : "granted"
      : result.unchanged
        ? "did not have role"
        : "revoked"
    yield* Console.log(`${result.email}: ${action} ${result.rolePath}`)
  })

export const runRoleList = (
  email: string,
): Effect.Effect<void, CliError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const data = yield* graphqlRequest(
      `query($email: String!) { providerUserRolePaths(email: $email) }`,
      { variables: { email } },
    )
    const paths = yield* Schema.decodeUnknownEffect(
      Schema.NullOr(Schema.Array(Schema.String)),
    )(data["providerUserRolePaths"]).pipe(Effect.mapError(invalidResponse))
    if (paths === null)
      return yield* new CliError({
        message: `Provider user not found: ${email.trim()}`,
      })
    yield* Console.log(JSON.stringify(paths))
  })
