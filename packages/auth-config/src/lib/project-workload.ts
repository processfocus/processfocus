import { Schema, SchemaIssue } from "effect"

export const STANDARD_BACKEND_BASE_URL = "https://backend.processfocus.com"

const text = Schema.String.pipe(Schema.check(Schema.isMinLength(1)))
export const EnvironmentPermissionSchema = Schema.Literals([
  "deploy",
  "database-download",
  "database-upload",
])
export const ProjectWorkloadPermissionSchema = Schema.Literals([
  ...EnvironmentPermissionSchema.literals,
  "create-environment",
  "destroy-environment",
])

export type ProjectWorkloadPermission =
  typeof ProjectWorkloadPermissionSchema.Type

const inputText = Schema.String.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(Schema.isMaxLength(256)),
)
export const ProjectWorkloadInputSchema = Schema.Struct({
  name: inputText,
  repository: inputText.check(
    Schema.isPattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  ),
  branch: inputText.check(
    Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/),
    Schema.makeFilter(
      (branch) =>
        !branch.includes("..") &&
        branch
          .split("/")
          .every(
            (part) =>
              part.length > 0 &&
              !part.startsWith(".") &&
              !part.endsWith(".") &&
              !part.endsWith(".lock"),
          ),
    ),
  ),
  workflow: inputText.check(Schema.isPattern(/^[A-Za-z0-9_.-]+\.ya?ml$/)),
  environment: Schema.optional(inputText),
  permissions: Schema.Array(EnvironmentPermissionSchema).check(
    Schema.isMinLength(1),
  ),
  enabled: Schema.Boolean,
})
export type ProjectWorkloadInput = Schema.Schema.Type<
  typeof ProjectWorkloadInputSchema
>

const workloadFieldMessages = {
  name: "Enter a label of 1–256 characters.",
  repository: "Enter the repository as owner/name.",
  branch: "Enter a valid branch name, such as main or release/v1.",
  workflow:
    "Enter only a workflow filename ending in .yml or .yaml. Use letters, numbers, dots, hyphens or underscores.",
  environment:
    "Enter a GitHub Environment of 1–256 characters or leave it blank.",
  permissions: "Select at least one environment permission.",
  enabled: "Choose whether to enable this identity.",
}

export function workloadValidationError(error: Schema.SchemaError): {
  field?: string
  message: string
} {
  return workloadFieldError(
    SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues[0]
      ?.path?.[0],
  )
}

export function workloadFieldError(field: unknown): {
  field?: string
  message: string
} {
  for (const [key, message] of Object.entries(workloadFieldMessages)) {
    if (key === field) return { field: key, message }
  }
  return { message: "Check the identity settings and try again." }
}

// Also identifies retired project-wide records, which must never fall through
// to configured-client authentication.
export const isProjectOwnedTrust = Schema.is(
  Schema.Struct({ owner: Schema.Literal("project") }),
)

export const pendingProjectIdentity = (now: number) => ({
  kind: "pending" as const,
  expiresAt: now + 48 * 60 * 60 * 1000,
})

/** Runtime-owned OAuth client data. Organisation import must preserve this owner. */
export const ProjectWorkloadSchema = Schema.Struct({
  owner: Schema.Literal("project"),
  // Historical registration metadata is retained on read/write; never grants authority.
  providerUserId: Schema.optional(text),
  providerUserEmail: Schema.optional(text),
  projectId: text,
  targetEnvironmentId: text,
  name: text,
  targetIssuer: text,
  projectNumber: text,
  environmentName: text,
  repository: text,
  ref: text,
  workflowRef: text,
  environment: Schema.optional(text),
  // The disposable-demo seed script grants cleanup of its own environment.
  permissions: Schema.Array(
    Schema.Literals([
      ...EnvironmentPermissionSchema.literals,
      "destroy-environment",
    ]),
  ),
  enabled: Schema.Boolean,
  identity: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("pending"),
      expiresAt: Schema.Int,
    }),
    Schema.Struct({
      kind: Schema.Literal("enrolled"),
      repositoryId: text,
      repositoryOwnerId: text,
    }),
  ]),
})

export type ProjectWorkload = Schema.Schema.Type<typeof ProjectWorkloadSchema>
