"use client"

import { ClientError, gql } from "graphql-request"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useCallback, useEffect, useState } from "react"
import { EffectSchemaForm } from "@pf/form/effect-schema-form"
import { publicCompletionCorrectionForm } from "@pf/form-schema"
import { Button } from "@pf/shadcn-components"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { useGraphqlClient } from "@/lib/graphql/client-provider"

interface PublicCompletionCorrection {
  todoId: string
  processName: string
  stepName: string
  correctedEmail: string
  failureReason: string | null
}

interface CorrectionQueryResult {
  publicCompletionCorrection: PublicCompletionCorrection | null
}

interface CorrectionMutationResult {
  submitPublicCompletionCorrection: PublicCompletionCorrection
}

const correctionQuery = gql`
  query PublicCompletionCorrection($todoId: ID!) {
    publicCompletionCorrection(todoId: $todoId) {
      todoId
      processName
      stepName
      correctedEmail
      failureReason
    }
  }
`

const correctionMutation = gql`
  mutation SubmitPublicCompletionCorrection(
    $todoId: ID!
    $correctedEmail: String!
  ) {
    submitPublicCompletionCorrection(
      todoId: $todoId
      correctedEmail: $correctedEmail
    ) {
      todoId
      processName
      stepName
      correctedEmail
      failureReason
    }
  }
`

const validationErrorsFromClientError = (
  error: ClientError,
  t: ReturnType<typeof usePlatformTranslator>,
): string | null => {
  const gqlError = error.response.errors?.[0]
  if (gqlError?.extensions?.["code"] !== "InputValidationError") {
    return gqlError?.message ?? null
  }

  const errors = gqlError.extensions["errors"]
  if (!Array.isArray(errors)) return gqlError.message

  const correctedEmailError = errors.find(
    (item): item is { field: string; message: string } =>
      typeof item === "object" &&
      item !== null &&
      "field" in item &&
      item.field === "correctedEmail" &&
      "message" in item &&
      typeof item.message === "string",
  )

  const message = correctedEmailError?.message ?? gqlError.message
  switch (message) {
    case "Enter a valid email address.":
      return t("Enter a valid email address.")
    case "Correction did not produce a process-state patch.":
      return t("Correction did not produce a process-state patch.")
    case "The corrected process state does not resolve to this email address.":
      return t(
        "The corrected process state does not resolve to this email address.",
      )
    default:
      return message
  }
}

export function CorrectionBreadcrumb() {
  const t = usePlatformTranslator()
  return (
    <div className="mb-6 flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
      <Link
        href="/to-dos"
        prefetch={false}
        className="hover:text-slate-700 dark:hover:text-slate-200"
      >
        {t("To-dos")}
      </Link>
      <span>/</span>
      <span>{t("Correction")}</span>
    </div>
  )
}

export function PublicCompletionCorrectionForm({
  todoId,
  fallbackStepName,
}: {
  todoId: string | undefined
  fallbackStepName: string
}) {
  const graphqlClient = useGraphqlClient()
  const t = usePlatformTranslator()
  const router = useRouter()
  const [correction, setCorrection] =
    useState<PublicCompletionCorrection | null>(null)
  const [isLoading, setIsLoading] = useState(Boolean(todoId))
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    async function loadCorrection() {
      if (!todoId) {
        setError(t("No todo id was provided."))
        setIsLoading(false)
        return
      }

      try {
        const result = await graphqlClient.request<CorrectionQueryResult>(
          correctionQuery,
          { todoId },
        )
        if (!cancelled) {
          if (!result.publicCompletionCorrection) {
            setError(t("This todo is no longer available for correction."))
          } else {
            setCorrection(result.publicCompletionCorrection)
          }
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : t("Unable to load correction details."),
          )
        }
      }
      if (!cancelled) setIsLoading(false)
    }

    void loadCorrection()

    return () => {
      cancelled = true
    }
  }, [graphqlClient, todoId, t])

  const handleSubmit = useCallback(
    async (values: Record<string, unknown>) => {
      if (!todoId) return

      setError(null)
      try {
        await graphqlClient.request<CorrectionMutationResult>(
          correctionMutation,
          { todoId, correctedEmail: values["correctedEmail"] },
        )
        router.push("/to-dos")
        return undefined
      } catch (submitError) {
        const message =
          submitError instanceof ClientError
            ? (validationErrorsFromClientError(submitError, t) ??
              t("Unable to submit correction."))
            : submitError instanceof Error
              ? submitError.message
              : t("Unable to submit correction.")
        return [{ field: "correctedEmail", message }]
      }
    },
    [graphqlClient, router, todoId, t],
  )

  if (isLoading) {
    return (
      <p className="text-sm text-slate-500">{t("Loading correction...")}</p>
    )
  }

  if (error && !correction) {
    return <p className="text-sm text-rose-600">{error}</p>
  }

  const title = correction?.stepName ?? fallbackStepName

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
          {correction?.processName ?? t("Public completion")}
        </p>
        <h1 className="mt-2 text-3xl font-semibold text-slate-900 dark:text-slate-50">
          {title}
        </h1>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          {t(
            "Correct the recipient email. The external participant will receive a new invitation after submission.",
          )}
        </p>
      </div>

      {correction?.failureReason && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {correction.failureReason}
        </p>
      )}

      {error && <p className="text-sm text-rose-600">{error}</p>}

      <EffectSchemaForm
        schema={publicCompletionCorrectionForm}
        requestData={{
          presentation: {
            correctedEmail: {
              label: t("Corrected email"),
              description: t("A valid email address"),
            },
          },
          originalValues: {},
          inaccessible: [],
        }}
        draftId={`todo-correction-${todoId}`}
        defaultValues={{ correctedEmail: correction?.correctedEmail ?? "" }}
        onSubmit={handleSubmit}
      >
        {({ formState }) => (
          <div className="flex justify-end gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={() => router.push("/to-dos")}
            >
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={formState.isSubmitting || !todoId}>
              {formState.isSubmitting
                ? t("Sending...")
                : t("Send new invitation")}
            </Button>
          </div>
        )}
      </EffectSchemaForm>
    </div>
  )
}
