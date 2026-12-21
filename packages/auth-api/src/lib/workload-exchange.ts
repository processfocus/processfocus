import { Clock, DateTime, Effect, Option, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { createLocalJWKSet, jwtVerify } from "jose"
import {
  ProjectWorkloadPermissionSchema,
  ProjectWorkloadSchema,
  WorkloadTrustConfigSchema,
  isProjectOwnedTrust,
} from "@pf/auth-config/runtime"
import { type ServiceAccountSession, subjects } from "@pf/auth-session"
import {
  ClientRegistryService,
  type IssuerCallbacks,
  KeyManagementService,
  OAuthEndpointError,
} from "@pf/openauth"
import { AuthenticationDatabase } from "./authentication-database.js"
import { handleM2MUserToken } from "./provider/confidential-client.js"
import { decodeRoleScopes } from "./role-scope.js"
import { workloadDeploymentAuthorityVersion } from "./workload-deployment-authority.js"

const githubIssuer = "https://token.actions.githubusercontent.com"
const text = Schema.String.pipe(Schema.check(Schema.isMinLength(1)))
const Claims = Schema.Struct({
  sub: text,
  aud: text,
  repository_id: text,
  repository_owner_id: text,
  repository: Schema.optional(text),
  workflow_ref: text,
  job_workflow_ref: Schema.optional(text),
  ref: text,
  event_name: Schema.optional(Schema.String),
  environment: Schema.optionalKey(text),
  sha: text,
  run_id: text,
  run_attempt: text,
})
const Keys = Schema.Struct({
  keys: Schema.Array(
    Schema.Struct({
      kty: Schema.String,
      kid: Schema.String,
      n: Schema.optionalKey(Schema.String),
      e: Schema.optionalKey(Schema.String),
      alg: Schema.optionalKey(Schema.String),
      use: Schema.optionalKey(Schema.String),
    }),
  ),
})
const rejected = () =>
  new OAuthEndpointError({
    error: "invalid_grant",
    description: "Token exchange rejected",
    statusCode: 400,
  })

/** Capture real operations and HTTP services at composition, never credentials in diagnostics. */
export const makeWorkloadExchange: Effect.Effect<
  NonNullable<IssuerCallbacks["Service"]["exchange"]>,
  never,
  | AuthenticationDatabase
  | HttpClient.HttpClient
  | ClientRegistryService
  | KeyManagementService
> = Effect.gen(function* () {
  const db = yield* AuthenticationDatabase
  const http = yield* HttpClient.HttpClient
  const registry = yield* ClientRegistryService
  const keysService = yield* KeyManagementService
  return (input) =>
    Effect.gen(function* () {
      if (
        input.assertionType === "urn:ietf:params:oauth:token-type:access_token"
      ) {
        const keys = yield* keysService.allSigningKeys
        const now = yield* DateTime.now
        const { payload } = yield* Effect.tryPromise({
          try: () =>
            jwtVerify(
              input.assertion,
              async (header) => {
                const key = keys.find(
                  (key) => key.id === header.kid && key.alg === header.alg,
                )
                if (!key) throw new Error("Unknown signing key")
                return key.public
              },
              {
                issuer: input.issuer,
                requiredClaims: ["exp", "sub", "aud"],
                currentDate: DateTime.toDateUtc(now),
              },
            ),
          catch: () => rejected(),
        })
        if (
          payload["mode"] !== "access" ||
          payload["type"] !== "user" ||
          typeof payload.aud !== "string" ||
          payload.exp === undefined ||
          (input.audience !== undefined && input.audience !== payload.aud)
        )
          return yield* rejected()
        const scope = input.scope?.split(/\s+/).filter(Boolean) ?? []
        const parsed = yield* Effect.promise(async () =>
          subjects.user["~standard"].validate(payload["properties"]),
        )
        const selectedScope = scope[0]
        if (
          parsed.issues ||
          scope.length !== 1 ||
          !selectedScope?.startsWith("role:") ||
          (input.clientId !== undefined &&
            input.clientId !== parsed.value.clientId)
        )
          return yield* rejected()
        const machine = parsed.value
        const workload = machine.workload
        if (!workload) return yield* rejected()
        const expiresAt = Math.min(payload.exp * 1000, workload.expiresAt)
        if (expiresAt <= DateTime.toEpochMillis(now)) return yield* rejected()
        const roles = decodeRoleScopes([selectedScope])
        if (Option.isNone(roles)) return yield* rejected()
        const result = yield* handleM2MUserToken(
          machine.clientId,
          roles.value,
        ).pipe(Effect.provideService(AuthenticationDatabase, db))
        if (result instanceof Response || result.type !== "user")
          return yield* rejected()
        // A prepared role exchange issues a role-only credential.
        const { oauthScope: _scope, ...provenance } = workload
        return {
          type: result.type,
          properties: {
            ...result.properties,
            workload: { ...provenance, expiresAt },
          },
          subject: `user:${machine.userId}`,
          clientId: machine.clientId,
          audience: payload.aud,
          expiresAt,
        }
      }
      const purpose = input.scope
      if (
        purpose !== undefined &&
        !Schema.is(ProjectWorkloadPermissionSchema)(purpose)
      )
        return yield* rejected()
      // Fixed trusted URL, no discovery or redirects derived from assertion headers/claims.
      const response = yield* http.get(`${githubIssuer}/.well-known/jwks`)
      if (response.status !== 200) return yield* rejected()
      const keys = yield* HttpClientResponse.schemaBodyJson(Keys)(response)
      const now = yield* DateTime.now
      const { payload } = yield* Effect.tryPromise({
        try: () =>
          jwtVerify(
            input.assertion,
            createLocalJWKSet({ keys: [...keys.keys] }),
            {
              algorithms: ["RS256"],
              issuer: githubIssuer,
              requiredClaims: ["iss", "aud", "sub", "iat", "nbf", "exp"],
              maxTokenAge: "10m",
              clockTolerance: 30,
              currentDate: DateTime.toDateUtc(now),
            },
          ),
        catch: rejected,
      })
      const claims = yield* Schema.decodeUnknownEffect(Claims)(payload)
      const clients = yield* db.findAllOAuthClients()
      const projectMatches = []
      for (const client of clients) {
        const decoded = Schema.decodeUnknownOption(ProjectWorkloadSchema)(
          client.workloadTrust,
        )
        if (Option.isNone(decoded)) continue
        const registration = decoded.value
        if (
          claims.aud !== input.issuer ||
          registration.targetIssuer !== input.issuer ||
          (input.project !== undefined &&
            input.project !== registration.projectNumber &&
            input.project !== registration.projectId) ||
          (input.environment !== undefined &&
            input.environment !== registration.environmentName &&
            input.environment !== registration.targetEnvironmentId) ||
          claims.repository !== registration.repository ||
          claims.workflow_ref !== registration.workflowRef ||
          claims.ref !== registration.ref ||
          claims.environment !== registration.environment ||
          // Direct jobs may include a self-reference; a different reusable
          // workflow still requires separate trust and must be rejected.
          (claims.job_workflow_ref !== undefined &&
            claims.job_workflow_ref !== registration.workflowRef)
        )
          continue
        projectMatches.push({ client, registration })
      }
      const matches = []
      for (const client of clients) {
        if (client.workloadTrust == null || client.secretHash !== "") continue
        // Legacy project-wide registrations are invalid, not configured clients.
        if (isProjectOwnedTrust(client.workloadTrust)) continue
        const config = yield* Schema.decodeUnknownEffect(
          WorkloadTrustConfigSchema,
        )(client.workloadTrust)
        for (const binding of config.bindings) {
          if (
            binding.issuer === githubIssuer &&
            binding.targetIssuer === input.issuer &&
            binding.assertionAudience === claims.aud &&
            binding.repositoryId === claims.repository_id &&
            binding.repositoryOwnerId === claims.repository_owner_id &&
            binding.workflowRef === claims.workflow_ref &&
            binding.jobWorkflowRef === claims.job_workflow_ref &&
            binding.refs.includes(claims.ref) &&
            binding.environment === claims.environment
          )
            matches.push({
              client,
              binding,
              deploymentProjects: config.deploymentProjects,
              databaseTransferProjects: config.databaseTransferProjects,
            })
        }
      }
      const project = projectMatches[0]
      if (project) {
        const { client, registration } = project
        if (
          projectMatches.length !== 1 ||
          matches.length !== 0 ||
          !registration.enabled ||
          client.secretHash !== "" ||
          registry.staticClients.has(client.clientId) ||
          (input.clientId !== undefined &&
            input.clientId !== client.clientId) ||
          (input.audience !== undefined &&
            input.audience !== client.audience) ||
          !purpose ||
          !registration.permissions.some((permission) => permission === purpose)
        )
          return yield* rejected()
        const identity = registration.identity
        let trust = client.workloadTrust
        let commit: Effect.Effect<void, OAuthEndpointError> = Effect.void
        if (identity.kind === "pending") {
          if (
            identity.expiresAt <= (yield* Clock.currentTimeMillis) ||
            !Schema.is(Schema.Record(Schema.String, Schema.Unknown))(trust)
          )
            return yield* rejected()
          const expected = trust
          const { events: _events, ...persisted } = expected
          const validated = {
            ...persisted,
            identity: {
              kind: "enrolled",
              repositoryId: claims.repository_id,
              repositoryOwnerId: claims.repository_owner_id,
            },
          }
          // Keep pending trust intact if machine creation or token signing fails.
          commit = Effect.gen(function* () {
            if (
              identity.expiresAt <= (yield* Clock.currentTimeMillis) ||
              !(yield* db.enrollProjectWorkload(
                client.clientId,
                expected,
                validated,
              ))
            )
              return yield* rejected()
          }).pipe(Effect.mapError(rejected))
          // Live authorization checks the version written by the winning exchange.
          trust = validated
        } else if (
          identity.repositoryId !== claims.repository_id ||
          identity.repositoryOwnerId !== claims.repository_owner_id
        )
          return yield* rejected()
        const userId = yield* db.upsertM2MUser(client.clientId, now)
        const expiresAt = DateTime.toEpochMillis(now) + 15 * 60_000
        return {
          commit,
          type: "user",
          properties: {
            userId,
            clientId: client.clientId,
            roles: [],
            workload: {
              bindingId: client.clientId,
              oauthScope: purpose,
              deploymentAuthorityVersion:
                workloadDeploymentAuthorityVersion(trust),
              repositoryId: claims.repository_id,
              repositoryOwnerId: claims.repository_owner_id,
              workflowRef: claims.workflow_ref,
              ref: claims.ref,
              event: claims.event_name,
              environment: claims.environment,
              sha: claims.sha,
              runId: claims.run_id,
              runAttempt: claims.run_attempt,
              expiresAt,
            },
          },
          subject: `user:${userId}`,
          clientId: client.clientId,
          audience: client.audience,
          expiresAt,
        }
      }
      const match = matches[0]
      if (
        matches.length !== 1 ||
        !match ||
        // Static registrations take precedence during ordinary client authentication.
        // A workload identity must not also select that authentication method.
        registry.staticClients.has(match.client.clientId) ||
        (input.clientId !== undefined &&
          input.clientId !== match.client.clientId) ||
        (input.audience !== undefined &&
          input.audience !== match.client.audience)
      )
        return yield* rejected()
      const { client, binding, deploymentProjects } = match
      // Configured clients grant deployment through their explicit project list.
      if (
        purpose !== undefined &&
        !(purpose === "deploy"
          ? deploymentProjects?.length
          : (purpose === "database-download" ||
              purpose === "database-upload") &&
            match.databaseTransferProjects?.length)
      )
        return yield* rejected()
      const expiresAt =
        (yield* Clock.currentTimeMillis) + binding.lifetimeSeconds * 1000
      const userId = yield* db.upsertM2MUser(client.clientId, now)
      const properties: ServiceAccountSession = {
        userId,
        clientId: client.clientId,
        roles: [],
        workload: {
          bindingId: binding.id,
          ...(purpose !== undefined
            ? {
                oauthScope: purpose,
                deploymentAuthorityVersion: workloadDeploymentAuthorityVersion(
                  client.workloadTrust,
                ),
              }
            : {}),
          repositoryId: claims.repository_id,
          repositoryOwnerId: claims.repository_owner_id,
          workflowRef: claims.workflow_ref,
          ...(claims.job_workflow_ref
            ? { jobWorkflowRef: claims.job_workflow_ref }
            : {}),
          ref: claims.ref,
          event: claims.event_name,
          environment: binding.environment,
          sha: claims.sha,
          runId: claims.run_id,
          runAttempt: claims.run_attempt,
          expiresAt,
        },
      }
      return {
        type: "user",
        properties,
        subject: `user:${userId}`,
        clientId: client.clientId,
        audience: client.audience,
        expiresAt,
      }
    }).pipe(Effect.mapError(rejected))
})
