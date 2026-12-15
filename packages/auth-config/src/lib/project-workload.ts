import { Schema } from "effect"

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

// Also identifies retired project-wide records, which must never fall through
// to configured-client authentication.
export const isProjectOwnedTrust = Schema.is(
  Schema.Struct({ owner: Schema.Literal("project") }),
)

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
  assertionAudience: text,
  repository: text,
  ref: text,
  workflowRef: text,
  environment: Schema.optional(text),
  events: Schema.Array(
    Schema.Literals(["push", "workflow_dispatch", "schedule"]),
  ),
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
      enrollmentAudience: text,
    }),
    Schema.Struct({
      kind: Schema.Literal("enrolled"),
      repositoryId: text,
      repositoryOwnerId: text,
    }),
  ]),
})

export type ProjectWorkload = Schema.Schema.Type<typeof ProjectWorkloadSchema>
