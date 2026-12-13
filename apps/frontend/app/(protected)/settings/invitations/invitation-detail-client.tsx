"use client"
import { useQuery } from "@tanstack/react-query"
import { Schema } from "effect"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { QRCodeSVG } from "qrcode.react"
import { useEffect, useRef, useState } from "react"
import { EffectSchemaForm } from "@pf/form/effect-schema-form"
import { Button } from "@pf/shadcn-components"
import { DateTimeDisplay } from "@pf/shadcn-components/date-time-display"
import { InvitationDetailSkeleton } from "./invitation-detail-skeleton"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { accountError, accountMessage } from "@/lib/account-messages"
import type { LoginAuthProviders } from "@/lib/auth/providers"
import { invitationForm } from "@/lib/forms/invitation"
import { useGraphqlClient } from "@/lib/graphql/client-provider"
import {
  createInvitation,
  deleteInvitation,
  fetchAllInvitationRoles,
  fetchInvitationDetail,
  generateRegistrationLink,
  revealRegistrationLink,
  revokeRegistrationLink,
  rotateRegistrationLink,
  updateInvitation,
} from "@/lib/graphql/settings-queries"

interface InvitationDetailClientProps {
  invitationId?: string
  invitationMethods?: LoginAuthProviders["invitationMethods"]
}

export function InvitationDetailClient(props: InvitationDetailClientProps) {
  return <InvitationEditor key={props.invitationId ?? "new"} {...props} />
}

function InvitationEditor({
  invitationId,
  invitationMethods,
}: InvitationDetailClientProps) {
  const t = usePlatformTranslator()
  const router = useRouter()
  const client = useGraphqlClient()
  const [formReady, setFormReady] = useState(false)
  const operationBusy = useRef(false)
  const visibilityGeneration = useRef(0)
  const [deleting, setDeleting] = useState(false)
  const [linkBusy, setLinkBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [revealedLink, setRevealedLink] = useState<string | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)

  useEffect(() => {
    // Next.js can retain route state in Activity; hiding the page must discard
    // the revealed bearer URL as well as its QR code.
    return () => {
      visibilityGeneration.current++
      setRevealedLink(null)
    }
  }, [])

  const {
    data: invitationDetail,
    isLoading: invitationLoading,
    error: invitationError,
    refetch: refetchInvitation,
  } = useQuery({
    queryKey: ["settings", "invitation", invitationId],
    queryFn: () => fetchInvitationDetail(client, invitationId ?? ""),
    enabled: invitationId !== undefined,
  })

  const {
    data: loadedRoles,
    isLoading: rolesLoading,
    error: rolesError,
    refetch: refetchRoles,
  } = useQuery({
    queryKey: ["settings", "invitation-roles"],
    queryFn: () => fetchAllInvitationRoles(client),
  })

  const roles = loadedRoles ?? []

  useEffect(() => {
    let active = true
    setFormReady(false)
    setDeleteDialogOpen(false)
    setError(null)
    void Promise.all([
      refetchRoles(),
      ...(invitationId === undefined ? [] : [refetchInvitation()]),
    ]).then(() => {
      if (active) setFormReady(true)
    })
    return () => {
      active = false
    }
  }, [invitationId, refetchInvitation, refetchRoles])

  const loading =
    !formReady ||
    rolesLoading ||
    (invitationId !== undefined && invitationLoading)
  const queryError = invitationError || rolesError
  const isImmutable =
    invitationDetail?.status === "ACCEPTED" ||
    invitationDetail?.status === "LEGACY_CLOSED"
  const isReadOnly = isImmutable

  const title = invitationId
    ? isImmutable
      ? t("Invitation History")
      : t("Invitation Details")
    : t("New Invitation")
  const description = invitationId
    ? isImmutable
      ? t("Accepted and legacy-closed invitations are immutable history.")
      : t("Review and update the invitation before the user signs in.")
    : t("Create an invitation and assign the roles it should grant.")

  const schema = invitationForm(
    roles.map((role) => ({
      value: role.id,
      label: role.name,
      description: role.path,
    })),
    isReadOnly,
    t,
  )

  const handleSave = async (values: Record<string, unknown>) => {
    if (isReadOnly || operationBusy.current) {
      return [
        {
          field: "",
          message: t("Wait for the current action to finish before saving."),
        },
      ]
    }
    operationBusy.current = true
    setError(null)
    try {
      const submitted = Schema.decodeUnknownSync(
        Schema.Struct({
          ...schema.fields.invitation.fields,
          ...schema.fields.assignments.fields,
        }),
      )(values)
      const result = invitationId
        ? await updateInvitation(client, invitationId, submitted.email, [
            ...submitted.roleIds,
          ])
        : await createInvitation(client, submitted.email, [
            ...submitted.roleIds,
          ])
      if (result.__typename === "SaveInvitationFailure") {
        return [{ field: "", message: accountMessage(t, result.error) }]
      } else {
        router.push("/settings/invitations")
        router.refresh()
        return undefined
      }
    } catch (saveError) {
      const message = accountError(t, saveError, t("Failed to save invitation"))
      return [{ field: "", message }]
    } finally {
      operationBusy.current = false
    }
  }

  const handleDelete = async () => {
    if (!invitationId || isReadOnly || operationBusy.current) {
      return
    }

    operationBusy.current = true
    try {
      setDeleting(true)
      setError(null)

      const result = await deleteInvitation(client, invitationId)
      if (!result.success) {
        let message = t("Failed to delete invitation")
        if (typeof result.error === "string") {
          message = result.error
        }
        setError(accountMessage(t, message))
      } else {
        setDeleteDialogOpen(false)
        router.push("/settings/invitations")
        router.refresh()
      }
    } catch (deleteError) {
      const message = accountError(
        t,
        deleteError,
        t("Failed to delete invitation"),
      )
      setError(message)
    }
    setDeleting(false)
    operationBusy.current = false
  }

  const registrationLinkStatusLabel = (
    status: string | null | undefined,
  ): string => {
    if (status === "ACTIVE") return t("Active")
    if (status === "EXPIRED") return t("Expired")
    if (status === "REVOKED") return t("Revoked")
    return t("Not generated")
  }

  const copyLinkToClipboard = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      // Clipboard may be unavailable; still surface the revealed URL.
    }
  }

  const handleRegistrationLinkAction = async (
    action: "generate" | "reveal" | "rotate" | "revoke",
  ) => {
    if (!invitationId || isReadOnly || operationBusy.current) {
      return
    }

    operationBusy.current = true
    setLinkBusy(true)
    const generation = visibilityGeneration.current
    setError(null)

    try {
      if (action === "revoke") {
        const result = await revokeRegistrationLink(client, invitationId)
        if (result.__typename === "SaveInvitationFailure") {
          setError(accountMessage(t, result.error))
        } else {
          setRevealedLink(null)
          await refetchInvitation()
        }
        return
      }

      const run =
        action === "generate"
          ? generateRegistrationLink
          : action === "reveal"
            ? revealRegistrationLink
            : rotateRegistrationLink
      const result = await run(client, invitationId)
      if (result.__typename === "RegistrationLinkActionFailure") {
        setError(accountMessage(t, result.error))
      } else {
        if (generation === visibilityGeneration.current) {
          setRevealedLink(result.registrationLinkUrl)
          await copyLinkToClipboard(result.registrationLinkUrl)
        }
        await refetchInvitation()
      }
    } catch (linkError) {
      const message = accountError(
        t,
        linkError,
        t("Registration link action failed"),
      )
      setError(message)
    } finally {
      setLinkBusy(false)
      operationBusy.current = false
    }
  }

  if (loading) {
    return <InvitationDetailSkeleton />
  }

  const queryErrorBanner = queryError ? (
    <div
      role="alert"
      className="rounded-md border border-red-200 bg-red-50 p-4 text-red-700"
    >
      <p className="font-medium">{t("Error")}</p>
      <p className="text-sm">
        {accountError(t, queryError, t("Failed to load invitation data"))}
      </p>
    </div>
  ) : null

  if (
    queryError &&
    ((invitationDetail === undefined && invitationId !== undefined) ||
      loadedRoles === undefined)
  ) {
    return queryErrorBanner
  }

  if (invitationId && !invitationDetail) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 p-4 text-red-700">
        <p className="font-medium">{t("Invitation not found")}</p>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{title}</h1>
          <p className="mt-2 text-slate-600 dark:text-slate-400">
            {description}
          </p>
        </div>

        <Button asChild variant="outline">
          <Link href="/settings/invitations">{t("Back to Invited Users")}</Link>
        </Button>
      </div>

      {!invitationId ? (
        <div className="space-y-2 text-sm text-slate-600 dark:text-slate-400">
          <p>
            <strong>{t("Invitations are not sent automatically.")}</strong>
            {invitationMethods?.sso || invitationMethods?.passkey
              ? ` ${t("After creating the invitation:")}`
              : null}
          </p>
          {invitationMethods?.sso || invitationMethods?.passkey ? (
            <ul className="list-disc space-y-1 pl-5">
              {invitationMethods.sso ? (
                <li>
                  <strong>{t("SSO:")}</strong>{" "}
                  {t(
                    "Ask the person to visit the login page and sign in using the invited email address.",
                  )}
                </li>
              ) : null}
              {invitationMethods.passkey ? (
                <li>
                  <strong>{t("Passkey:")}</strong>{" "}
                  {t(
                    "Generate a registration link and send it to the person yourself.",
                  )}
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}

      {queryErrorBanner}

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 p-4 text-red-700">
          <p className="font-medium">{t("Error")}</p>
          <p className="text-sm">{error}</p>
        </div>
      )}

      <fieldset disabled={deleting || linkBusy} className="space-y-6">
        <EffectSchemaForm
          schema={schema}
          defaultValues={{
            email: invitationDetail?.email ?? "",
            roleIds: [
              ...new Set(invitationDetail?.roles.map((role) => role.id) ?? []),
            ],
          }}
          onSubmit={handleSave}
        >
          {({ formState: { isSubmitting: saving } }) => (
            <>
              {invitationDetail ? (
                <div className="space-y-1 text-sm text-slate-600 dark:text-slate-400">
                  <p>
                    {t("Status:")}{" "}
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {invitationDetail.status === "PENDING"
                        ? t("Pending")
                        : invitationDetail.status === "ACCEPTED"
                          ? t("Accepted")
                          : t("Legacy closed")}
                    </span>
                  </p>
                  {invitationDetail.status === "ACCEPTED" ? (
                    <p>
                      {t("Accepted by {{identity}}", {
                        identity:
                          [
                            invitationDetail.acceptedByProvider,
                            invitationDetail.acceptedBySubject,
                          ]
                            .filter(Boolean)
                            .join(" / ") || t("unknown identity"),
                      })}
                      {invitationDetail.acceptedAt && (
                        <>
                          {" "}
                          ·{" "}
                          <DateTimeDisplay
                            kind="timestamp"
                            value={invitationDetail.acceptedAt}
                          />
                        </>
                      )}
                    </p>
                  ) : null}
                  {invitationDetail.status === "LEGACY_CLOSED" ? (
                    <p>
                      {t("Closed during migration")}
                      {invitationDetail.legacyClosureReason
                        ? ` (${invitationDetail.legacyClosureReason})`
                        : ""}
                      {invitationDetail.legacyClosedAt && (
                        <>
                          {" "}
                          ·{" "}
                          <DateTimeDisplay
                            kind="timestamp"
                            value={invitationDetail.legacyClosedAt}
                          />
                        </>
                      )}
                      {t(
                        ". This does not claim that this invitation created the user or assigned roles.",
                      )}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {invitationDetail && invitationDetail.status === "PENDING" ? (
                <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-700 dark:bg-slate-900">
                  <h2 className="text-lg font-semibold">
                    {t("Registration Link")}
                  </h2>
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    {t(
                      "Passkey Invitation registration requires a seven-day Registration Link. The bulk list never includes the bearer token; generate or reveal it explicitly when you need to share it outside Process Focus.",
                    )}
                  </p>

                  <div className="space-y-1 text-sm text-slate-600 dark:text-slate-400">
                    <p>
                      {t("Status:")}{" "}
                      <span className="font-medium text-slate-900 dark:text-slate-100">
                        {registrationLinkStatusLabel(
                          invitationDetail.registrationLinkStatus,
                        )}
                      </span>
                    </p>
                    {invitationDetail.registrationLinkExpiresAt ? (
                      <p>
                        {t("Expires:")}{" "}
                        <DateTimeDisplay
                          kind="timestamp"
                          value={invitationDetail.registrationLinkExpiresAt}
                          initialMode="browser-local"
                        />
                      </p>
                    ) : null}
                    {invitationDetail.registrationLinkGeneratedAt ? (
                      <p>
                        {invitationDetail.registrationLinkGeneratedBy
                          ? t("Last generated by {{name}}", {
                              name: invitationDetail.registrationLinkGeneratedBy,
                            })
                          : t("Last generated")}
                        {" · "}
                        <DateTimeDisplay
                          kind="timestamp"
                          value={invitationDetail.registrationLinkGeneratedAt}
                        />
                      </p>
                    ) : null}
                    {invitationDetail.registrationLinkRevealedAt ? (
                      <p>
                        {invitationDetail.registrationLinkRevealedBy
                          ? t("Last revealed by {{name}}", {
                              name: invitationDetail.registrationLinkRevealedBy,
                            })
                          : t("Last revealed")}
                        {" · "}
                        <DateTimeDisplay
                          kind="timestamp"
                          value={invitationDetail.registrationLinkRevealedAt}
                        />
                      </p>
                    ) : null}
                    {invitationDetail.registrationLinkRevokedAt ? (
                      <p>
                        {invitationDetail.registrationLinkRevokedBy
                          ? t("Last revoked by {{name}}", {
                              name: invitationDetail.registrationLinkRevokedBy,
                            })
                          : t("Last revoked")}
                        {" · "}
                        <DateTimeDisplay
                          kind="timestamp"
                          value={invitationDetail.registrationLinkRevokedAt}
                        />
                      </p>
                    ) : null}
                  </div>

                  {revealedLink ? (
                    <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950">
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                        {t(
                          "Registration link (copy now; it is not stored in this page after you leave)",
                        )}
                      </p>
                      <code className="block break-all text-sm text-slate-900 dark:text-slate-100">
                        {revealedLink}
                      </code>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => copyLinkToClipboard(revealedLink)}
                      >
                        {t("Copy to clipboard")}
                      </Button>
                      <figure className="space-y-2 pt-2">
                        <QRCodeSVG
                          value={revealedLink}
                          size={256}
                          level="M"
                          marginSize={4}
                          bgColor="#ffffff"
                          fgColor="#000000"
                          role="img"
                          title={t("Registration link QR code")}
                          aria-label={t("Registration link QR code")}
                          className="h-auto max-w-full"
                        />
                        <figcaption className="text-sm text-slate-600 dark:text-slate-400">
                          {t("Scan to register on your phone.")}
                        </figcaption>
                      </figure>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap gap-2">
                    {invitationDetail.registrationLinkStatus ===
                      "NOT_GENERATED" ||
                    invitationDetail.registrationLinkStatus === "EXPIRED" ||
                    invitationDetail.registrationLinkStatus === "REVOKED" ? (
                      <Button
                        type="button"
                        onClick={() => handleRegistrationLinkAction("generate")}
                        disabled={saving || deleting || linkBusy}
                      >
                        {invitationDetail.registrationLinkStatus ===
                        "NOT_GENERATED"
                          ? t("Generate registration link")
                          : t("Generate new registration link")}
                      </Button>
                    ) : null}
                    {invitationDetail.registrationLinkStatus === "ACTIVE" ? (
                      <>
                        <Button
                          type="button"
                          onClick={() => handleRegistrationLinkAction("reveal")}
                          disabled={saving || deleting || linkBusy}
                        >
                          {t("Copy / reveal link")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => handleRegistrationLinkAction("rotate")}
                          disabled={saving || deleting || linkBusy}
                        >
                          {t("Rotate link")}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          onClick={() => handleRegistrationLinkAction("revoke")}
                          disabled={saving || deleting || linkBusy}
                        >
                          {t("Revoke link")}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {roles.length === 0 ? (
                <div className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-700">
                  {t("No roles are available.")}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-3">
                {invitationId && !isReadOnly ? (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => setDeleteDialogOpen(true)}
                    disabled={saving || deleting || linkBusy}
                  >
                    {t("Delete Invitation")}
                  </Button>
                ) : null}

                {!isReadOnly ? (
                  <Button
                    type="submit"
                    // The schema preserves the invitation email contract; the
                    // browser's email constraint accepts a narrower set.
                    formNoValidate
                    className="ml-auto"
                    disabled={
                      saving || deleting || linkBusy || roles.length === 0
                    }
                  >
                    {saving
                      ? t("Saving...")
                      : invitationId
                        ? t("Save")
                        : t("Create Invitation")}
                  </Button>
                ) : (
                  <p className="ml-auto text-sm text-slate-500 dark:text-slate-400">
                    {t(
                      "No bootstrap or edit actions are available for this invitation.",
                    )}
                  </p>
                )}
              </div>

              <Dialog
                open={deleteDialogOpen}
                onOpenChange={setDeleteDialogOpen}
              >
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>{t("Delete Invitation")}</DialogTitle>
                    <DialogDescription>
                      {t("This removes the invitation for {{email}}.", {
                        email: invitationDetail?.email ?? t("this user"),
                      })}
                    </DialogDescription>
                  </DialogHeader>

                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setDeleteDialogOpen(false)}
                      disabled={saving || deleting || linkBusy}
                    >
                      {t("Cancel")}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={handleDelete}
                      disabled={saving || deleting || linkBusy}
                    >
                      {deleting ? t("Deleting...") : t("Delete Invitation")}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </>
          )}
        </EffectSchemaForm>
      </fieldset>
    </div>
  )
}
