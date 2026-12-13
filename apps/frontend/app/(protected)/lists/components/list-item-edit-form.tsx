"use client"

import { useCallback, useState } from "react"
import type { FieldError, FormActionsContext } from "@pf/form"
import { Button } from "@pf/shadcn-components"
import { ListSchemaForm } from "./list-schema-form"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { submissionErrors } from "@/lib/errors/get-display-error-message"
import { useGraphqlClient } from "@/lib/graphql/client-provider"

interface ListItemEditFormProps {
  itemId: string
  listName: string
  listPath: string
  updateMutationName: string | null
  updateInputTypeName: string | null
  deleteMutationName: string | null
  defaultValues: Record<string, unknown> | null
  /** Column field names from the list output (for response field selection) */
  outputFields: string[]
  /** Called when form is cancelled or submitted successfully */
  onClose: () => void
  /** Called after a successful save so the caller can refresh data */
  onSaved?: () => void
  /** Called after a successful delete so the caller can refresh data */
  onDeleted?: () => void
}

/**
 * Edit a List item using its organisation-owned executable schema.
 * The caller owns navigation and post-save data refresh.
 */
export function ListItemEditForm({
  itemId,
  listName,
  listPath,
  updateMutationName,
  updateInputTypeName,
  deleteMutationName,
  defaultValues,
  outputFields,
  onClose,
  onSaved,
  onDeleted,
}: ListItemEditFormProps) {
  const t = usePlatformTranslator()
  const graphqlClient = useGraphqlClient()
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const handleSubmit = useCallback(
    async (
      values: Record<string, unknown>,
    ): Promise<FieldError[] | undefined> => {
      if (!updateMutationName || !updateInputTypeName) {
        return [{ field: "", message: t("This item is read-only.") }]
      }

      const fieldsSelection = outputFields.join("\n            ")

      const mutation = `mutation UpdateListItem($id: String!, $input: ${updateInputTypeName}!) {
          ${updateMutationName}(id: $id, input: $input) {
            ${fieldsSelection}
          }
        }`

      try {
        await graphqlClient.request(mutation, { id: itemId, input: values })
        if (onSaved !== undefined) {
          onSaved()
        }
        onClose()
        return
      } catch (error) {
        return submissionErrors(
          error,
          t("An error occurred while saving. Please try again."),
          t,
        )
      }
    },
    [
      t,
      graphqlClient,
      itemId,
      updateMutationName,
      updateInputTypeName,
      outputFields,
      onClose,
      onSaved,
    ],
  )

  const handleDelete = useCallback(async () => {
    if (!deleteMutationName) return

    setIsDeleting(true)
    setDeleteError(null)

    const mutation = `mutation DeleteListItem($id: String!) {
        ${deleteMutationName}(id: $id)
      }`

    let deleteFailed = false
    let deleteFailure: unknown
    try {
      await graphqlClient.request(mutation, { id: itemId })
      setShowDeleteDialog(false)
      if (onDeleted !== undefined) {
        onDeleted()
      }
      onClose()
    } catch (error) {
      deleteFailed = true
      deleteFailure = error
    }
    if (deleteFailed) {
      console.error("Delete error:", deleteFailure)
      const message =
        deleteFailure instanceof Error
          ? deleteFailure.message
          : t("An error occurred while deleting. Please try again.")
      setDeleteError(message)
    }
    setIsDeleting(false)
  }, [t, deleteMutationName, graphqlClient, itemId, onClose, onDeleted])

  const renderActions = useCallback(
    (context: FormActionsContext) => {
      const { isSubmitting } = context.formState

      return (
        <div className="flex justify-between gap-3">
          <div className="flex gap-3">
            {deleteMutationName && (
              <Button
                type="button"
                variant="outline"
                className="border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-900/20 dark:hover:text-rose-300"
                onClick={() => setShowDeleteDialog(true)}
                disabled={isSubmitting}
              >
                {t("Delete")}
              </Button>
            )}
          </div>
          {updateMutationName && updateInputTypeName ? (
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "..." : t("Save")}
            </Button>
          ) : null}
        </div>
      )
    },
    [t, deleteMutationName, updateInputTypeName, updateMutationName],
  )

  const formPath = `${listPath}/edit`
  const form = (
    <ListSchemaForm
      formPath={formPath}
      draftId={`list-item-edit-${listPath}-${itemId}`}
      defaultValues={defaultValues ?? {}}
      onSubmit={handleSubmit}
    >
      {renderActions}
    </ListSchemaForm>
  )

  return (
    <>
      {form}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Confirm Delete")}</DialogTitle>
            <DialogDescription asChild>
              <div>
                <p>
                  {t("Delete item {{itemId}} from {{listName}}?", {
                    itemId,
                    listName,
                  })}
                </p>
                <p>{t("This action cannot be undone.")}</p>
              </div>
            </DialogDescription>
          </DialogHeader>
          {deleteError && (
            <div className="rounded-md bg-rose-50 p-3 text-sm text-rose-600 dark:bg-rose-900/20 dark:text-rose-400">
              {deleteError}
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowDeleteDialog(false)}
              disabled={isDeleting}
            >
              {t("Cancel")}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="border-rose-200 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:border-rose-800 dark:text-rose-400 dark:hover:bg-rose-900/20 dark:hover:text-rose-300"
              onClick={handleDelete}
              disabled={isDeleting}
            >
              {isDeleting ? t("Deleting…") : t("Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
