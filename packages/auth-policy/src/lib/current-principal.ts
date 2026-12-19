import { Context, type Effect, Schema } from "effect"
import type { ServiceAccountPrincipal, UserPrincipal } from "./types"

/** Root schema facts scoped to one protected field, including its live checks. */
export interface GraphQLOperationFacts {
  readonly field: string
  readonly kind: "query" | "mutation" | "subscription"
  readonly caller: "aws" | "workload" | "client" | "delegation" | "human"
  readonly clientUserId?: string
}
export const GraphQLOperation = Context.Reference<
  GraphQLOperationFacts | undefined
>("@pf/auth-policy/GraphQLOperation", { defaultValue: () => undefined })

/** A work catalog or form query is inspecting eligibility, not submitting the step. */
export const InspectingStep = Context.Reference<boolean>(
  "@pf/auth-policy/InspectingStep",
  {
    defaultValue: () => false,
  },
)

/** Artifact staging precedes process submission and has no selected target. */
export const StagingArtifact = Context.Reference<boolean>(
  "@pf/auth-policy/StagingArtifact",
  { defaultValue: () => false },
)

/** Supply only after resolving the requested target from authoritative data.
 * Operator lists use project numbers; project registrations use immutable IDs. */
export interface WorkloadTargetFacts {
  readonly projectId: string
  readonly projectNumber: string
  readonly environmentId?: string
  readonly environmentDeleted?: boolean
}
export const WorkloadTarget = Context.Reference<
  WorkloadTargetFacts | undefined
>("@pf/auth-policy/WorkloadTarget", { defaultValue: () => undefined })

/** Organisation-owned resolution of submitted and persisted target identifiers. */
export class DeploymentExecutionAccess extends Context.Service<
  DeploymentExecutionAccess,
  {
    readonly resolve: (
      processPath: string,
      source:
        | { readonly input: unknown }
        | { readonly executionId: string; readonly receipt?: true },
    ) => Effect.Effect<WorkloadTargetFacts | undefined>
  }
>()("@pf/auth-policy/DeploymentExecutionAccess") {}

export interface DatabaseTarget {
  readonly projectId: string
  readonly projectNumber: string
  readonly environmentId: string
}

/** Organisation-owned resolution only. Cedar decides access to the returned target. */
export class DatabaseTransferTargets extends Context.Service<
  DatabaseTransferTargets,
  {
    readonly resolve: (
      project: string,
      environment: string,
    ) => Effect.Effect<DatabaseTarget | undefined>
    readonly resolveStart: (
      processPath: string,
      input: Readonly<Record<string, unknown>>,
      clientId: string,
    ) => Effect.Effect<DatabaseTarget | undefined>
  }
>()("@pf/auth-policy/DatabaseTransferTargets") {}

// Persist the immutable binding in the file's owner key. An ordinary service
// account file (including a recovery snapshot) is never a staged upload.
const uploadPrefix = "database-upload:"
const uploadBinding = Schema.fromJsonString(
  Schema.Tuple([Schema.String, Schema.String, Schema.String]),
)

export const parseDatabaseUploadOwner = (owner: string) =>
  Schema.decodeUnknownOption(uploadBinding)(
    owner.startsWith(uploadPrefix)
      ? owner.slice(uploadPrefix.length)
      : undefined,
  )

export const databaseUploadOwner = (
  clientId: string,
  target: Pick<DatabaseTarget, "projectId" | "environmentId">,
): string =>
  `${uploadPrefix}${JSON.stringify([clientId, target.projectId, target.environmentId])}`

/** Verified request actor; null represents unauthenticated or background work. */
export class CurrentPrincipal extends Context.Service<
  CurrentPrincipal,
  UserPrincipal | ServiceAccountPrincipal | null
>()("@pf/auth-policy/CurrentPrincipal") {}

export const getCurrentPrincipal = (): Effect.Effect<
  UserPrincipal | ServiceAccountPrincipal | null,
  never,
  CurrentPrincipal
> => CurrentPrincipal
