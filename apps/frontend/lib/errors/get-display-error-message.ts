import { ClientError } from "graphql-request"
import { type FieldError, validationMessage } from "@pf/form"
import type { Translate } from "@pf/shadcn-components"

export function getDisplayErrorMessage(
  error: unknown,
  fallback: string,
  t: Translate,
  context: "form" | "submission" | "processState" = "form",
): string {
  if (error instanceof ClientError) {
    const gqlError = error.response.errors?.[0]
    const code = gqlError?.extensions?.["code"]

    const executionId = gqlError?.extensions?.["executionId"]
    if (code === "ExecutionIdConflictError" && typeof executionId === "string")
      return t(
        "executionId is already used for a different process start: {{executionId}}",
        { executionId },
      )
    if (code === "ProcessStateNotFound") return t("Process state not found")
    const path = gqlError?.extensions?.["path"]
    if (code === "DocumentStoreNotFoundError" && typeof path === "string")
      return t("Document store not found: {{path}}", { path })
    const listPath = gqlError?.extensions?.["listPath"]
    if (code === "ListNotFoundError" && typeof listPath === "string")
      return t("List not found: {{listPath}}", { listPath })
    if (code === "DATABASE_ERROR") return t("Database operation failed")
    if (
      code === "INTERNAL_ERROR" &&
      gqlError?.message === "Internal server error"
    )
      return t("Internal server error")
    if (code === "NotAuthorized") {
      if (context === "processState") return t("Not authorised")
      const message = gqlError?.message ?? ""
      if (message === "Process start is not available")
        return t("Process start is not available")
      if (message === "Not authorized to complete step")
        return t("Not authorized to complete step")
      if (message === "Not authorized to skip scheduled waits for this process")
        return t("Not authorized to skip scheduled waits for this process")
      const storeMismatch =
        /^Step (.+) does not reference document store (.+)$/.exec(message)
      if (storeMismatch?.[1] && storeMismatch[2])
        return t(
          "Step {{stepPath}} does not reference document store {{store}}",
          {
            stepPath: storeMismatch[1],
            store: storeMismatch[2],
          },
        )
      const listDenial =
        /^User (.+) is not authorized to (access|create|update|delete from) list (.+)$/.exec(
          message,
        )
      if (listDenial?.[1] && listDenial[3]) {
        const user = listDenial[1]
        const listPath = listDenial[3]
        // Each action needs a complete literal key so Dutch can reorder the sentence.
        switch (listDenial[2]) {
          case "access":
            return t(
              "User {{user}} is not authorized to access list {{listPath}}",
              { user, listPath },
            )
          case "create":
            return t(
              "User {{user}} is not authorized to create list {{listPath}}",
              { user, listPath },
            )
          case "update":
            return t(
              "User {{user}} is not authorized to update list {{listPath}}",
              { user, listPath },
            )
          case "delete from":
            return t(
              "User {{user}} is not authorized to delete from list {{listPath}}",
              { user, listPath },
            )
        }
      }
      const target = /^User is not authorized to act on behalf of (.+)$/.exec(
        message,
      )?.[1]
      if (target)
        return t("User is not authorized to act on behalf of {{target}}", {
          target,
        })
      const field =
        /^Provider user target for field (.+) is not authorized$/.exec(
          message,
        )?.[1]
      if (field)
        return t("Provider user target for field {{field}} is not authorized", {
          field,
        })
      const deniedField = /^User is not authorized to modify field (.+)$/.exec(
        message,
      )?.[1]
      if (deniedField)
        return t("User is not authorized to modify field {{field}}", {
          field: deniedField,
        })
      const requiredField =
        /^Provider user field (.+) requires a non-empty value$/.exec(
          message,
        )?.[1]
      if (requiredField)
        return t("Provider user field {{field}} requires a non-empty value", {
          field: requiredField,
        })
      // A submission can fail for a specific action even when the form is accessible.
      if (
        context === "submission" &&
        message &&
        message !== "You do not have permission to access this form."
      )
        return message
      return t("You do not have permission to access this form.")
    }

    if (code === "StepCompletionConflictError")
      return t(
        "The process changed while completing this step. Refresh and try again.",
      )
    if (code === "UNAUTHENTICATED")
      return t("Your session has expired. Sign in again.")
    // The raw state inspector is a debugging view. Keep unmapped diagnostics
    // there, without exposing them as user-facing form or submission errors.
    if (context === "processState" && gqlError?.message) return gqlError.message
    console.error("GraphQL error shown with fallback message", {
      code,
      message: gqlError?.message,
    })
  }

  if (context === "processState" && error instanceof Error && error.message) {
    // Fetch has no standard network error code. Match only known browser
    // messages so unrelated TypeErrors and unfamiliar diagnostics stay intact.
    if (
      error instanceof TypeError &&
      (error.message === "Failed to fetch" ||
        error.message === "NetworkError when attempting to fetch resource." ||
        error.message === "Load failed")
    )
      return t("Failed to fetch data. Check your connection and try again.")
    return error.message
  }
  return fallback
}

function isFieldError(value: unknown): value is FieldError {
  return (
    typeof value === "object" &&
    value !== null &&
    "field" in value &&
    typeof value.field === "string" &&
    "message" in value &&
    typeof value.message === "string"
  )
}

export function submissionErrors(
  error: unknown,
  fallback: string,
  t: Translate,
): FieldError[] {
  if (error instanceof ClientError) {
    const extensions = error.response.errors?.[0]?.extensions
    const errors = extensions?.["errors"]
    const platform = extensions?.["platformErrorIndexes"]
    if (
      extensions?.["code"] === "InputValidationError" &&
      Array.isArray(errors) &&
      errors.length &&
      errors.every(isFieldError)
    ) {
      return errors.map((item, index) =>
        Array.isArray(platform) && platform.includes(index)
          ? { ...item, message: validationMessage(item.message, t) }
          : item,
      )
    }
    return [
      {
        field: "",
        message: getDisplayErrorMessage(
          error,
          error.response.errors?.[0]?.message || fallback,
          t,
          "submission",
        ),
      },
    ]
  }
  console.error("Form submission error:", error)
  return [
    {
      field: "",
      message:
        error instanceof Error && error.message.trim()
          ? error.message
          : t("An unexpected error occurred. Please try again."),
    },
  ]
}
