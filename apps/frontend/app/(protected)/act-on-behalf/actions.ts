"use server"

import { Effect, Exit, Schema } from "effect"
import {
  CreateDelegation,
  DelegationList,
  DelegationMetadata,
  IssuedDelegation,
  UpdateDelegation,
} from "@/lib/auth/delegations"
import { getSessionWithToken } from "@/lib/auth/session"
import { getGraphqlEndpoint } from "@/lib/graphql/endpoint"

type Result<T> =
  | { kind: "success"; data: T }
  | IssuanceError
  | { kind: "verification_required" }
  | typeof sessionDenied

type IssuanceError = { kind: "error"; message: string; blocked?: true }

const sessionDenied = {
  kind: "denied",
  message: "Your session is unavailable or has expired. Log in again.",
} as const

const delegationSession = getSessionWithToken.pipe(
  Effect.catchTags({
    NoAccessTokenError: () => Effect.succeed(null),
    JWTVerificationError: () => Effect.succeed(null),
  }),
)

function parseErrorCode(body: unknown): string | null {
  return typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "string"
    ? body.error
    : null
}

const unavailable = {
  kind: "error",
  message: "Connecting apps is temporarily unavailable. Try again shortly.",
} satisfies IssuanceError

function issuanceDenial(
  body: unknown,
): IssuanceError | { kind: "verification_required" } {
  const code =
    typeof body === "object" && body !== null && "reason" in body
      ? body.reason
      : parseErrorCode(body)
  switch (code) {
    case "policy_denied":
      return {
        kind: "error",
        blocked: true,
        message:
          "Your organisation has not granted your account permission to connect apps. Ask your administrator to check your access.",
      }
    case "owner_denied":
      return {
        kind: "error",
        blocked: true,
        message: "You can only connect an app for your own account.",
      }
    case "human_session_required":
    case "forbidden": // Older Backends reported workload denial as "forbidden".
      return {
        kind: "error",
        blocked: true,
        message: "Sign in with your own account to connect this app.",
      }
    case "delegation_unavailable":
      return unavailable
    case "verification_required":
      return { kind: "verification_required" }
    case "unsupported_authentication":
      return {
        kind: "error",
        blocked: true,
        message:
          "Your sign-in method cannot verify token creation. Ask your administrator for a supported sign-in method or token issuance permission.",
      }
    case "issuance_denied":
      return {
        kind: "error",
        blocked: true,
        message:
          "Token creation was not permitted. Ask your administrator to check your access.",
      }
    default:
      return {
        kind: "error",
        message:
          "Token creation was not permitted. Ask your administrator to check your access.",
      }
  }
}

type IssuanceEligibility =
  | { kind: "eligible" }
  | Exclude<Result<null>, { kind: "success" }>

export async function getDelegationIssuanceEligibility(): Promise<IssuanceEligibility> {
  try {
    const session = await Effect.runPromise(delegationSession)
    if (session === null) return sessionDenied
    const url = new URL(
      "/delegations?eligibility=issuance",
      getGraphqlEndpoint(),
    )
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      cache: "no-store",
      redirect: "error",
    })
    if (response.status === 401) return sessionDenied
    if (response.status === 403)
      return issuanceDenial(await response.json().catch(() => null))
    if (!response.ok) return unavailable
    Schema.decodeUnknownSync(Schema.Struct({ eligible: Schema.Literal(true) }))(
      await response.json(),
    )
    return { kind: "eligible" }
  } catch {
    return unavailable
  }
}

export async function listDelegations(
  ownerUserId?: string,
): Promise<
  | ({ kind: "success" } & typeof DelegationList.Type)
  | { kind: "error"; message: string }
  | { kind: "denied"; message: string }
> {
  try {
    const session = await Effect.runPromise(delegationSession)
    if (session === null) return sessionDenied
    const url = new URL("/delegations", getGraphqlEndpoint())
    if (ownerUserId !== undefined)
      url.searchParams.set(
        "ownerUserId",
        Schema.decodeUnknownSync(Schema.NonEmptyString)(ownerUserId),
      )
    const response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${session.accessToken}` },
      cache: "no-store",
      redirect: "error",
    })
    if (response.status === 401) return sessionDenied
    if (!response.ok)
      return {
        kind: response.status === 403 ? "denied" : "error",
        message:
          response.status === 403
            ? "You are not permitted to inspect this owner's Delegation Tokens."
            : "Unable to load delegated access.",
      } as const
    const data = Schema.decodeUnknownSync(DelegationList)(await response.json())
    return { kind: "success", ...data } as const
  } catch {
    return {
      kind: "error",
      message: "Unable to load delegated access.",
    } as const
  }
}

export async function createDelegation(
  input: unknown,
  ownerUserId?: string,
): Promise<Result<typeof IssuedDelegation.Type>> {
  const parsed = Schema.decodeUnknownExit(CreateDelegation)(input)
  if (Exit.isFailure(parsed)) {
    return {
      kind: "error",
      message: "Enter a name and select 1, 7, or 14 days.",
    } as const
  }
  try {
    const session = await Effect.runPromise(delegationSession)
    if (session === null) return sessionDenied
    const url = new URL("/delegations", getGraphqlEndpoint())
    if (ownerUserId !== undefined)
      url.searchParams.set(
        "ownerUserId",
        Schema.decodeUnknownSync(Schema.NonEmptyString)(ownerUserId),
      )
    const response = await fetch(url.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(parsed.value),
      cache: "no-store",
      redirect: "error",
    })
    if (response.status === 401) return sessionDenied
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null)
      if (response.status === 403) return issuanceDenial(body)
      if (
        response.status === 503 &&
        parseErrorCode(body) === "delegation_unavailable"
      )
        return unavailable
      const code = parseErrorCode(body)
      const message =
        code === "submission_replayed"
          ? "This request was already completed. Reload your token list; its secret cannot be shown again."
          : response.status === 409
            ? "An active token already uses this name. Choose another name."
            : "Unable to create the secret. Check your token list before retrying."
      return { kind: "error", message } as const
    }
    // Decode only the allowed response fields; never report the payload on failure.
    const data = Schema.decodeUnknownSync(IssuedDelegation)(
      await response.json(),
    )
    return { kind: "success", data } as const
  } catch {
    return {
      kind: "error",
      message:
        "Unable to create the secret. Check your token list before retrying.",
    } as const
  }
}

export async function updateDelegation(
  input: unknown,
  ownerUserId?: string,
): Promise<
  | {
      kind: "success"
      data: typeof DelegationMetadata.Type | typeof IssuedDelegation.Type
    }
  | { kind: "error"; message: string; reloadRequired: boolean }
  | { kind: "verification_required" }
  | typeof sessionDenied
> {
  const parsed = Schema.decodeUnknownExit(UpdateDelegation)(input)
  if (Exit.isFailure(parsed)) {
    return {
      kind: "error",
      message: "Enter a name and select 1, 7, or 14 days for a new secret.",
      reloadRequired: false,
    }
  }
  try {
    const session = await Effect.runPromise(delegationSession)
    if (session === null) return sessionDenied
    const url = new URL("/delegations", getGraphqlEndpoint())
    if (ownerUserId !== undefined)
      url.searchParams.set(
        "ownerUserId",
        Schema.decodeUnknownSync(Schema.NonEmptyString)(ownerUserId),
      )
    const response = await fetch(url.toString(), {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(parsed.value),
      cache: "no-store",
      redirect: "error",
    })
    if (response.status === 401) return sessionDenied
    if (!response.ok) {
      const code = parseErrorCode(await response.json())
      if (response.status === 403 && code === "verification_required")
        return { kind: "verification_required" }
      if (response.status === 403 && code === "unsupported_authentication")
        return {
          kind: "error",
          message:
            "Your sign-in method cannot verify token replacement. Ask your administrator for a supported sign-in method or token issuance permission.",
          reloadRequired: false,
        }
      if (response.status === 409 && code === "name_conflict")
        return {
          kind: "error",
          message:
            "An active token already uses this name. Choose another name.",
          reloadRequired: false,
        }
      if (response.status === 409 && code === "stale_delegation")
        return {
          kind: "error",
          message:
            "This token changed elsewhere. Reload the token list before trying again.",
          reloadRequired: true,
        }
      if (response.status === 403 && code === "issuance_denied")
        return {
          kind: "error",
          message:
            "Token replacement is not permitted by your organisation. Ask your administrator to check your access.",
          reloadRequired: false,
        }
      if (response.status === 403)
        return {
          kind: "error",
          message:
            "This operation is no longer permitted. Reload the token list to see available actions.",
          reloadRequired: true,
        }
      if (response.status === 404)
        return {
          kind: "error",
          message: "This token is no longer available. Reload the token list.",
          reloadRequired: true,
        }
      return {
        kind: "error",
        message:
          "Unable to update the token. Reload the token list before retrying.",
        reloadRequired: true,
      }
    }
    const body: unknown = await response.json()
    const data =
      parsed.value.operation === "replace"
        ? Schema.decodeUnknownSync(IssuedDelegation)(body)
        : Schema.decodeUnknownSync(DelegationMetadata)(body)
    return { kind: "success", data }
  } catch {
    return {
      kind: "error",
      message:
        "Unable to update the token. Reload the token list before retrying.",
      reloadRequired: true,
    }
  }
}
