import { createHash } from "node:crypto"
import { Effect, Option, Schema } from "effect"
import {
  ProjectWorkloadSchema,
  WorkloadTrustConfigSchema,
  isProjectOwnedTrust,
} from "@pf/auth-config/runtime"
import type { ServiceAccountSession, WorkloadGrants } from "@pf/auth-session"
import {
  AuthenticationDatabase,
  type DatabaseQueryError,
} from "./authentication-database"

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, canonical(entry)]),
    )
  return value
}

/** Bind deployment credentials to the trust and explicit grants that issued them. */
export const workloadDeploymentAuthorityVersion = (trust: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(canonical(trust)))
    .digest("hex")

/** Protected boundaries re-read authority; any grant/trust change requires fresh OIDC. */
export const resolveWorkloadGrants = (
  session: Pick<ServiceAccountSession, "clientId" | "workload">,
): Effect.Effect<
  WorkloadGrants | undefined,
  DatabaseQueryError,
  AuthenticationDatabase
> =>
  Effect.gen(function* () {
    const version = session.workload?.deploymentAuthorityVersion
    if (!version) return undefined
    const db = yield* AuthenticationDatabase
    const client = yield* db.findOAuthClientById(session.clientId)
    if (Option.isNone(client) || client.value.secretHash !== "")
      return undefined
    const trust = client.value.workloadTrust
    if (!trust || version !== workloadDeploymentAuthorityVersion(trust))
      return undefined
    if (isProjectOwnedTrust(trust)) {
      if (
        !Schema.is(ProjectWorkloadSchema)(trust) ||
        trust.identity.kind !== "enrolled"
      )
        return undefined
      const { owner, projectId, targetEnvironmentId, permissions, enabled } =
        trust
      return { owner, projectId, targetEnvironmentId, permissions, enabled }
    }
    if (!Schema.is(WorkloadTrustConfigSchema)(trust)) return undefined
    return {
      owner: "operator" as const,
      deploymentProjects: trust.deploymentProjects ?? [],
      databaseTransferProjects: trust.databaseTransferProjects ?? [],
    }
  })

export const checkWorkloadDeploymentAuthority = (
  session: Pick<ServiceAccountSession, "clientId" | "workload">,
): Effect.Effect<boolean, DatabaseQueryError, AuthenticationDatabase> =>
  resolveWorkloadGrants(session).pipe(
    Effect.map((grants) => grants !== undefined),
  )
