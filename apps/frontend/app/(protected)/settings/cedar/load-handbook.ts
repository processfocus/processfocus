import type { TFunction } from "i18next"
import "server-only"

import { getFrontendJwt } from "@pf/auth-session"
import { evaluateWithArtifacts } from "./cedar-authorize"
import { genericPrincipalId, orgUnitFromRole } from "./cedar-helpers"
import { cedarLoadError } from "./cedar-load-error"
import type {
  AuthorizationCedar,
  AuthorizationEvalInput,
  HandbookData,
  HandbookPicture,
} from "./cedar-types"
import { fetchAuthorizationProcesses } from "./org-data"
import { getSessionWithTokenAndExpiry } from "@/lib/auth/session"
import { fetchCedarPolicies } from "@/lib/graphql/queries"
import { createServerGraphqlClient } from "@/lib/graphql/server-client"
import { fetchAllRoles } from "@/lib/graphql/user-queries"

type HandbookPrincipal =
  | { kind: "role"; path: string }
  | { kind: "service"; id: string }
  | { kind: "public-link" }

const principalInput = (
  cedar: AuthorizationCedar,
  who: HandbookPrincipal,
  action: string,
  resourceType: string,
  resourceId: string,
  attrValues: Record<string, boolean | string>,
  processPath: string | null = null,
  completionContext?: AuthorizationEvalInput["completionContext"],
): AuthorizationEvalInput => {
  const principal =
    who.kind === "role"
      ? { type: "PF::ProviderUser", id: genericPrincipalId(who.path) }
      : who.kind === "service"
        ? { type: "PF::ServiceAccount", id: who.id }
        : { type: "PF::PublicLink", id: "handbook-todo" }
  return {
    principal,
    roles: who.kind === "role" ? [who.path] : [],
    orgUnitId: who.kind === "role" ? orgUnitFromRole(who.path) : "/",
    action,
    resource: { type: resourceType, id: resourceId },
    processPath,
    entity:
      cedar.entities.find((item) => item.typeName === resourceType) ?? null,
    attrValues,
    ...(completionContext ? { completionContext } : {}),
  }
}

const isAllow = (
  policies: string,
  schema: string,
  input: AuthorizationEvalInput,
): boolean =>
  evaluateWithArtifacts(policies, schema, input, false).decision === "allow"

const pictureForPrincipal = (
  t: TFunction,
  cedar: AuthorizationCedar,
  policies: string,
  schema: string,
  who: HandbookPrincipal,
  otherRolePath: string | null,
  processes: {
    name: string
    path: string
    startStepPath: string
    startRolePath: string | null
    startEmbedded: boolean
  }[],
): HandbookPicture => {
  const ADMIN_ACTIONS = [
    { id: "administerUsers", label: t("Manage users and roles") },
    { id: "administerOAuthProviders", label: t("Manage sign-in providers") },
    { id: "showProcessState", label: t("Inspect process state") },
    { id: "viewAuthorization", label: t("View authorisation") },
    {
      id: "administerProjectStageConfig",
      label: t("Manage project stage config"),
    },
    { id: "databaseShell", label: t("Database shell") },
  ] as const

  const check = (
    action: string,
    resourceType: string,
    resourceId: string,
    attrValues: Record<string, boolean | string>,
    processPath: string | null = null,
    completionContext?: AuthorizationEvalInput["completionContext"],
  ) =>
    isAllow(
      policies,
      schema,
      principalInput(
        cedar,
        who,
        action,
        resourceType,
        resourceId,
        attrValues,
        processPath,
        completionContext,
      ),
    )

  const started = processes.filter((process) =>
    check(
      "complete",
      "PF::Step",
      process.startStepPath,
      {
        startsProcess: true,
        embedded: process.startEmbedded,
        ...(process.startRolePath
          ? { role: process.startRolePath }
          : { role: false }),
      },
      process.path,
    ),
  )
  const rolelessStarts = processes.filter(
    (process) =>
      process.startRolePath === null &&
      check(
        "complete",
        "PF::Step",
        process.startStepPath,
        { startsProcess: true, embedded: process.startEmbedded, role: false },
        process.path,
      ),
  )
  return {
    groups: [
      {
        title: t("Sign-in"),
        items: [
          {
            label: t("Sign in"),
            allow: check("login", "PF::Application", "default", {}),
            details: [],
          },
          {
            label: t("Switch to a role they hold"),
            allow:
              who.kind === "role" &&
              check("requestRole", "PF::Role", who.path, {}),
            details: [],
          },
          {
            label: t("Switch to any role"),
            allow: otherRolePath
              ? check("requestRole", "PF::Role", otherRolePath, {})
              : false,
            details: [],
          },
        ],
      },
      {
        title: t("Processes"),
        items: [
          {
            label:
              who.kind === "service" && who.id === "frontend"
                ? t("Start an embedded process")
                : t("Start a process"),
            allow: started.length > 0,
            details: started.map((process) => process.name),
          },
          {
            label: t("Start a role-less process"),
            allow: rolelessStarts.length > 0,
            details: rolelessStarts.map((process) => process.name),
          },
          {
            label: t("Complete the linked todo"),
            allow:
              who.kind === "public-link" &&
              check(
                "complete",
                "PF::Step",
                "/prototype/Complete",
                {
                  role: false,
                },
                null,
                { todoId: "handbook-todo" },
              ),
            details: [],
          },
          {
            label: t("Complete a todo for their role"),
            allow:
              who.kind === "role" &&
              check(
                "complete",
                "PF::Step",
                "/prototype/Complete",
                {
                  role: true,
                },
                null,
                {
                  todoId: "handbook-todo",
                  assignedTo: genericPrincipalId(who.path),
                },
              ),
            details: [],
          },
          {
            label: t("Complete a todo assigned to someone else"),
            allow:
              who.kind === "role" &&
              check(
                "complete",
                "PF::Step",
                "/prototype/Complete",
                {
                  role: true,
                },
                null,
                {
                  todoId: "handbook-todo-other",
                  assignedTo: "someone-else@prototype.local",
                },
              ),
            details: [],
          },
        ],
      },
      {
        title: t("Process executions"),
        items: [
          {
            label: t("View an execution they started"),
            allow: check("view", "PF::Execution", "handbook-exec", {
              startedBy: true,
            }),
            details: [],
          },
          {
            label: t("View any execution"),
            allow: check("view", "PF::Execution", "handbook-exec-any", {
              startedBy: false,
            }),
            details: [],
          },
          {
            label: t("Restart an execution they started"),
            allow: check("restart", "PF::Execution", "handbook-exec", {
              startedBy: true,
            }),
            details: [],
          },
        ],
      },
      {
        title: t("Lists"),
        items: [
          {
            label: t("View a list allowed for their role"),
            allow: check("view", "PF::List", "handbook-list", { roles: true }),
            details: [],
          },
          {
            label: t("View a list allowed for another role"),
            allow: otherRolePath
              ? check("view", "PF::List", "handbook-list-other", {
                  roles: otherRolePath,
                })
              : false,
            details: [],
          },
          {
            label: t("Update a list allowed for their role"),
            allow: check("update", "PF::List", "handbook-list", {
              roles: true,
            }),
            details: [],
          },
        ],
      },
      {
        title: t("Files"),
        items: [
          {
            label: t("Download their own file"),
            allow: check("download", "PF::File", "handbook-file", {
              owner: true,
            }),
            details: [],
          },
          {
            label: t("Download someone else's file"),
            allow: check("download", "PF::File", "handbook-file-other", {
              owner: false,
            }),
            details: [],
          },
        ],
      },
      {
        title: t("Admin"),
        items: [
          ...ADMIN_ACTIONS.filter((item) =>
            cedar.actions.some((action) => action.id === item.id),
          ).map((item) => ({
            label: item.label,
            allow: check(item.id, "PF::Application", "default", {}),
            details: [],
          })),
          {
            label: t("Act on behalf of another user"),
            allow: check(
              "actOnBehalfOf",
              "PF::ProviderUser",
              "other@example.com",
              {},
            ),
            details: [],
          },
        ],
      },
    ],
  }
}

export const loadHandbookData = async (
  cedar: AuthorizationCedar,
  t: TFunction,
): Promise<HandbookData> => {
  const session = await getSessionWithTokenAndExpiry()
  const frontendJwt = getFrontendJwt()
  if (!session) {
    return { roles: [], pictures: {}, error: t("Not signed in") }
  }
  if (!frontendJwt) {
    return {
      roles: [],
      pictures: {},
      error: t("FRONTEND_JWT_TOKEN is not configured"),
    }
  }

  try {
    const userClient = createServerGraphqlClient(session.accessToken)
    const policyClient = createServerGraphqlClient(frontendJwt)
    const [roles, processes, cedarData] = await Promise.all([
      fetchAllRoles(userClient),
      fetchAuthorizationProcesses(userClient),
      fetchCedarPolicies(policyClient),
    ])

    if (!cedarData) {
      return {
        roles: [],
        pictures: {},
        error: t("cedarPolicies query returned no data"),
      }
    }

    const policies = cedarData.policies.join("\n\n")
    const pictures: Record<string, HandbookPicture> = {}
    const nav = [
      ...roles.map((role) => ({
        id: `role:${role.path}`,
        label: role.path,
        group: "Roles" as const,
      })),
      {
        id: "service:frontend",
        label: "frontend",
        group: "Service accounts" as const,
      },
      ...cedar.scheduledStarts.map((request) => ({
        id: request.principal.id,
        label: `${request.principal.type}::${request.principal.id}`,
        group: "Trigger start" as const,
        trigger: {
          step: `${request.action} → ${request.resource.type}::${request.resource.id}`,
          decision: evaluateWithArtifacts(
            policies,
            cedarData.schema,
            request,
            false,
          ).decision,
        },
      })),
      { id: "public-link", label: t("Public link"), group: "Public" as const },
    ]

    const principals: { id: string; who: HandbookPrincipal }[] = [
      ...roles.map((role) => ({
        id: `role:${role.path}`,
        who: { kind: "role" as const, path: role.path },
      })),
      { id: "service:frontend", who: { kind: "service", id: "frontend" } },
      { id: "public-link", who: { kind: "public-link" } },
    ]

    for (const item of principals) {
      const otherRole = roles.find(
        (role) => item.who.kind !== "role" || role.path !== item.who.path,
      )
      pictures[item.id] = pictureForPrincipal(
        t,
        cedar,
        policies,
        cedarData.schema,
        item.who,
        otherRole?.path ?? null,
        processes,
      )
    }

    return {
      roles: nav,
      pictures,
      error: null,
    }
  } catch (error) {
    return {
      roles: [],
      pictures: {},
      error: cedarLoadError(t, "handbook", error),
    }
  }
}
