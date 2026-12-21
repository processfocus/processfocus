import { type Option, Schema } from "effect"

// Role paths are URI-encoded inside the space-delimited OAuth scope.
const Role = Schema.StringFromUriComponent.check(Schema.isMinLength(1))
const decodeRoles = Schema.decodeUnknownOption(
  Schema.mutable(Schema.Array(Role)),
)
export const decodeRoleScopes = (
  parts: readonly string[],
): Option.Option<string[]> =>
  decodeRoles(
    parts
      .filter((part) => part.startsWith("role:"))
      .map((part) => part.slice(5)),
  )
