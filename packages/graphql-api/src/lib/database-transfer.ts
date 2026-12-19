import { randomUUID } from "node:crypto"
import {
  type DocumentStoreError,
  DocumentStoreService,
} from "@processfocus/runtime"
import { Clock, Effect, Option } from "effect"
import type { SqlError } from "effect/sql/SqlError"
import {
  Application,
  type AuthorizationError,
  AuthorizationService,
  DatabaseTransferTargets,
  FileRef,
  type ProviderUserPrincipal,
  type ServiceAccountPrincipal,
  WorkloadTarget,
  databaseUploadOwner,
  parseDatabaseUploadOwner,
} from "@pf/auth-policy"
import { FileOperations } from "@pf/graphql-db-operations"
import {
  DocumentStoreNotFoundError,
  InputValidationError,
  type NoProviderUserID,
  NotAuthorized,
} from "@pf/graphql-schema"
import type { RequestTime } from "@pf/request-time"
import { buildPrincipal } from "./authorization"
import { rejectUnsupportedDelegationHandoff } from "./session-guards"
import type { UserContext } from "./types"

const DATABASE_TRANSFER_DOCUMENT_STORE_PATH = "/database-transfer"
const DATABASE_TRANSFER_DEFAULT_CONTENT_TYPE = "application/vnd.sqlite3"
const DATABASE_TRANSFER_ACCEPTED_CONTENT_TYPES = new Set([
  "application/vnd.sqlite3",
  "application/x-sqlite3",
  "application/octet-stream",
])

type DatabaseTransferStatus = "READY_FOR_UPLOAD"

type DatabaseTransferTarget = {
  readonly project: string
  readonly env: string
}

export type DatabaseTransferUploadArgs = DatabaseTransferTarget & {
  readonly contentType?: string | null
  readonly filename?: string | null
}

export type DatabaseTransferUploadRequest = {
  readonly operationId: string
  readonly target: DatabaseTransferTarget
  readonly fileId: string
  readonly documentStore: string
  readonly uploadUrl: string
  readonly expiresAt: string
  readonly status: DatabaseTransferStatus
}

const validateTarget = (target: DatabaseTransferTarget) => {
  const project = target.project.trim()
  const env = target.env.trim()
  const errors = [
    ...(project === ""
      ? [{ field: "project", message: "Project is required" }]
      : []),
    ...(env === ""
      ? [{ field: "env", message: "Environment is required" }]
      : []),
  ]

  if (errors.length > 0) {
    return Effect.fail(new InputValidationError({ errors }))
  }

  return Effect.succeed({
    project,
    env,
  })
}

const validateContentType = (contentType: string) => {
  if (DATABASE_TRANSFER_ACCEPTED_CONTENT_TYPES.has(contentType)) {
    return Effect.succeed(contentType)
  }

  return Effect.fail(
    new InputValidationError({
      errors: [
        {
          field: "contentType",
          message: `Unsupported database transfer content type: ${contentType}`,
        },
      ],
    }),
  )
}

const checkDatabaseTransferAuthorization = (
  principal: ProviderUserPrincipal | ServiceAccountPrincipal,
): Effect.Effect<
  void,
  AuthorizationError | NotAuthorized,
  AuthorizationService | RequestTime
> =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    const canTransfer = yield* auth.canAccessFeature(
      principal,
      new Application("default"),
      "databaseTransfer",
    )

    if (!canTransfer) {
      return yield* new NotAuthorized({
        action: "databaseTransfer",
        resource: "default",
        message: `User ${principal.uid.id} is not authorized to coordinate database transfers`,
      })
    }
  })

const databaseTransferStore = Effect.gen(function* () {
  const fileOps = yield* FileOperations
  const store = yield* fileOps.getDocumentStoreByPath(
    DATABASE_TRANSFER_DOCUMENT_STORE_PATH,
  )

  if (!store) {
    return yield* new DocumentStoreNotFoundError({
      path: DATABASE_TRANSFER_DOCUMENT_STORE_PATH,
    })
  }

  return store
})

export const requestDatabaseUploadUrl = (
  args: DatabaseTransferUploadArgs,
  context: UserContext,
): Effect.Effect<
  DatabaseTransferUploadRequest,
  | DocumentStoreError
  | DocumentStoreNotFoundError
  | InputValidationError
  | NoProviderUserID
  | NotAuthorized
  | AuthorizationError
  | SqlError,
  FileOperations | DocumentStoreService | AuthorizationService | RequestTime
> =>
  Effect.gen(function* () {
    yield* rejectUnsupportedDelegationHandoff(
      context.jwt?.properties,
      "database transfer",
    )
    const fileOps = yield* FileOperations
    const docStoreService = yield* DocumentStoreService
    const principal = yield* buildPrincipal(context)
    const target = yield* validateTarget(args)
    let owner = principal.uid.id
    if (principal.uid.type === "PF::ServiceAccount") {
      const targets = yield* Effect.serviceOption(DatabaseTransferTargets)
      const resolved = Option.isSome(targets)
        ? yield* targets.value.resolve(target.project, target.env)
        : undefined
      const auth = yield* AuthorizationService
      if (
        !resolved ||
        !(yield* auth
          .canAccessFeature(
            principal,
            new Application("default"),
            "requestDatabaseUploadUrl",
          )
          .pipe(Effect.provideService(WorkloadTarget, resolved)))
      )
        return yield* new NotAuthorized({
          action: "requestDatabaseUploadUrl",
          resource: "upload",
          message: "Project environment not authorized",
        })
      owner = databaseUploadOwner(principal.uid.id, resolved)
    } else {
      yield* checkDatabaseTransferAuthorization(principal)
    }
    const store = yield* databaseTransferStore
    const contentType = yield* validateContentType(
      args.contentType ?? DATABASE_TRANSFER_DEFAULT_CONTENT_TYPE,
    )
    const fileId = yield* fileOps.createFile(store.id, contentType, owner)

    const deadline = context.jwt?.properties.workload
      ? Math.min(
          context.jwt.properties.workload.expiresAt,
          context.jwt.exp * 1000,
        )
      : undefined
    const upload = yield* docStoreService.requestUploadUrl({
      fileId,
      storePrefix: store.name,
      contentType,
      ...(args.filename != null && { filename: args.filename }),
      ...(deadline !== undefined && { expiresAt: deadline }),
    })
    if (
      deadline !== undefined &&
      (!Number.isFinite(Date.parse(upload.expiresAt)) ||
        Date.parse(upload.expiresAt) > deadline ||
        Date.parse(upload.expiresAt) <= (yield* Clock.currentTimeMillis))
    )
      return yield* new NotAuthorized({
        action: "databaseTransfer",
        resource: "upload",
        message: "Upload capability exceeds workload deadline",
      })

    return {
      // Correlation-only operation ID; no durable transfer operation exists yet.
      operationId: randomUUID(),
      target,
      fileId: upload.fileId,
      documentStore: DATABASE_TRANSFER_DOCUMENT_STORE_PATH,
      uploadUrl: upload.uploadUrl,
      expiresAt: upload.expiresAt,
      status: "READY_FOR_UPLOAD",
    }
  })

export const canDeleteDatabaseUpload = (
  principal: ProviderUserPrincipal | ServiceAccountPrincipal,
  file: FileRef,
) =>
  Effect.gen(function* () {
    const auth = yield* AuthorizationService
    if (
      principal.uid.type !== "PF::ServiceAccount" ||
      file.documentStore !== DATABASE_TRANSFER_DOCUMENT_STORE_PATH
    )
      return yield* auth.canDeleteFile(principal, file)
    const binding = parseDatabaseUploadOwner(file.owner.id)
    const targets = yield* Effect.serviceOption(DatabaseTransferTargets)
    if (Option.isNone(binding) || Option.isNone(targets)) return false
    const [clientId, projectId, environmentId] = binding.value
    const target = yield* targets.value.resolve(projectId, environmentId)
    if (
      !target ||
      target.projectId !== projectId ||
      target.environmentId !== environmentId
    )
      return false
    return yield* auth
      .canDeleteFile(
        principal,
        new FileRef(
          file.uid.id,
          `service-account:${clientId}`,
          file.orgUnit.id,
          file.documentStore,
        ),
      )
      .pipe(Effect.provideService(WorkloadTarget, target))
  })
