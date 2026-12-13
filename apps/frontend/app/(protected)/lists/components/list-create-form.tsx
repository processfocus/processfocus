"use client"

import { useQuery } from "@tanstack/react-query"
import { useContext } from "react"
import type { FieldError, FormActionsContext } from "@pf/form"
import { Button } from "@pf/shadcn-components"
import { ListSchemaForm } from "./list-schema-form"
import { useListRefresh } from "@/app/(protected)/lists/lib/list-refresh-provider"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { DevFormRevision } from "@/lib/dev/form-revision"
import { submissionErrors } from "@/lib/errors/get-display-error-message"
import { useGraphqlClient } from "@/lib/graphql/client-provider"
import {
  assertGraphqlName,
  listCreateFormMetadataQuery,
} from "@/lib/graphql/list-queries"
import { LookupClientProvider } from "@/lib/graphql/lookup-provider"

function objectValue(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

export function ListCreateButton({
  listPath,
  name,
  open,
  onOpenChange,
}: {
  listPath: string
  name: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = usePlatformTranslator()
  return (
    <>
      <Button onClick={() => onOpenChange(true)}>{t("Create record")}</Button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("Create {{name}}", { name })}</DialogTitle>
          </DialogHeader>
          {open ? (
            <ListCreateForm
              listPath={listPath}
              onClose={() => onOpenChange(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}

function ListCreateForm({
  listPath,
  onClose,
}: {
  listPath: string
  onClose: () => void
}) {
  const t = usePlatformTranslator()
  const client = useGraphqlClient()
  const refreshState = useListRefresh()
  const formRevision = useContext(DevFormRevision)
  const metadata = useQuery({
    queryKey: ["list-create-form", listPath, formRevision],
    queryFn: async () =>
      (await client.request(listCreateFormMetadataQuery, { listPath }))
        .listCreateFormMetadata,
  })
  if (metadata.isPending) return <p>{t("Loading form…")}</p>
  if (metadata.isError)
    return (
      <p role="alert">
        {t("Could not load the form.")}{" "}
        <Button onClick={() => metadata.refetch()}>{t("Retry")}</Button>
      </p>
    )
  if (!metadata.data)
    return <p role="alert">{t("You cannot create records in this List.")}</p>
  const data = metadata.data
  const options = {
    draftId: `list-create-${listPath}`,
    defaultValues: objectValue(data.defaultValues),
    handleSubmit: async (
      values: Record<string, unknown>,
    ): Promise<FieldError[] | undefined> => {
      assertGraphqlName(data.createMutationName, "mutation name")
      assertGraphqlName(data.createInputTypeName, "input type name")
      try {
        await client.request(
          `mutation CreateListItem($input: ${data.createInputTypeName}!) { ${data.createMutationName}(input: $input) }`,
          { input: values },
        )
        refreshState.invalidate(listPath)
        onClose()
        return undefined
      } catch (error) {
        return submissionErrors(
          error,
          t("Could not create the record. Please try again."),
          t,
        )
      }
    },
    renderActions: ({ formState, clearLocalStorage }: FormActionsContext) => (
      <div className="flex justify-end gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            clearLocalStorage()
            onClose()
          }}
          disabled={formState.isSubmitting}
        >
          {t("Cancel")}
        </Button>
        <Button type="submit" disabled={formState.isSubmitting}>
          {formState.isSubmitting ? t("Creating…") : t("Create")}
        </Button>
      </div>
    ),
  }
  const formPath = `${listPath}/create`
  return (
    <LookupClientProvider listCreate>
      <ListSchemaForm
        formPath={formPath}
        draftId={options.draftId}
        defaultValues={options.defaultValues ?? {}}
        onSubmit={options.handleSubmit}
      >
        {options.renderActions}
      </ListSchemaForm>
    </LookupClientProvider>
  )
}
