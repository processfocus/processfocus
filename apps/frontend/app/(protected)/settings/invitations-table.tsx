"use client"
import Link from "next/link"
import { Button, DateTimeDisplay } from "@pf/shadcn-components"
import {
  CollectionTableCard,
  type CollectionTableColumn,
} from "@/components/collections/collection-table-card"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import type {
  AllInvitationsQuery,
  InvitationLifecycleStatus,
} from "@/lib/generated/gql/graphql"

type InvitationPage = AllInvitationsQuery["allInvitations"]
type Invitation = InvitationPage["items"][number]

interface InvitationsTableProps {
  data: InvitationPage
  status: InvitationLifecycleStatus
  onPageChange: (page: number) => void
  onStatusChange: (status: InvitationLifecycleStatus) => void
}

export function InvitationsTable({
  data,
  status,
  onPageChange,
  onStatusChange,
}: InvitationsTableProps) {
  "use memo"

  const t = usePlatformTranslator()
  const statusLabel: Record<InvitationLifecycleStatus, string> = {
    PENDING: t("Pending"),
    ACCEPTED: t("Accepted"),
    LEGACY_CLOSED: t("Legacy closed"),
  }

  const columns: CollectionTableColumn<Invitation>[] = [
    {
      key: "email",
      label: t("Email"),
      cellClassName: "font-medium",
      render: (invitation) => invitation.email,
    },
    {
      key: "roles",
      label: t("Roles"),
      cellClassName: "text-slate-600 dark:text-slate-400",
      render: (invitation) =>
        invitation.roles.map((role) => role.name).join(", ") || "—",
    },
    {
      key: "status",
      label: t("Status"),
      cellClassName: "text-slate-600 dark:text-slate-400",
      render: (invitation) => statusLabel[invitation.status],
    },
    {
      key: "registrationLink",
      label: t("Registration link"),
      cellClassName: "text-slate-600 dark:text-slate-400",
      render: (invitation) => {
        if (invitation.status !== "PENDING") {
          return "—"
        }
        const linkStatus = invitation.registrationLinkStatus
        if (linkStatus === "NOT_GENERATED") {
          return t("Not generated")
        }
        if (linkStatus === "ACTIVE") {
          return (
            <>
              {t("Active · expires")}{" "}
              {invitation.registrationLinkExpiresAt ? (
                <DateTimeDisplay
                  kind="timestamp"
                  value={invitation.registrationLinkExpiresAt}
                  initialMode="browser-local"
                />
              ) : (
                t("Unknown")
              )}
            </>
          )
        }
        if (linkStatus === "EXPIRED") {
          return (
            <>
              {t("Expired ·")}{" "}
              {invitation.registrationLinkExpiresAt ? (
                <DateTimeDisplay
                  kind="timestamp"
                  value={invitation.registrationLinkExpiresAt}
                />
              ) : (
                t("Unknown")
              )}
            </>
          )
        }
        if (linkStatus === "REVOKED") {
          return (
            <>
              {t("Revoked ·")}{" "}
              {invitation.registrationLinkRevokedAt ? (
                <DateTimeDisplay
                  kind="timestamp"
                  value={invitation.registrationLinkRevokedAt}
                />
              ) : (
                t("Unknown")
              )}
            </>
          )
        }
        return "—"
      },
    },
    {
      key: "acceptance",
      label: t("Acceptance"),
      cellClassName: "text-slate-600 dark:text-slate-400",
      render: (invitation) => {
        if (invitation.status === "ACCEPTED") {
          const identity = [
            invitation.acceptedByProvider,
            invitation.acceptedBySubject,
          ]
            .filter(Boolean)
            .join(" / ")
          return (
            <>
              {identity || t("Accepted")}
              {invitation.acceptedAt && (
                <>
                  {" "}
                  ·{" "}
                  <DateTimeDisplay
                    kind="timestamp"
                    value={invitation.acceptedAt}
                  />
                </>
              )}
            </>
          )
        }
        return "—"
      },
    },
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {t(
            "Invite people to join your organisation and track whether they’ve accepted.",
          )}
        </p>

        {status === "PENDING" ? (
          <Button asChild>
            <Link href="/settings/invitations/new">{t("New Invitation")}</Link>
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {(
          [
            "PENDING",
            "ACCEPTED",
          ] as const satisfies readonly InvitationLifecycleStatus[]
        ).map((value) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={status === value ? "default" : "outline"}
            onClick={() => onStatusChange(value)}
          >
            {statusLabel[value]}
          </Button>
        ))}
      </div>

      <CollectionTableCard
        columns={columns}
        items={data.items}
        page={data.page}
        totalCount={data.totalCount}
        limit={data.limit}
        hasNextPage={data.hasNextPage}
        onPageChange={onPageChange}
        getRowKey={(invitation) => invitation.id}
        getRowHref={(invitation) => `/settings/invitations/${invitation.id}`}
        emptyMessage={
          status === "PENDING"
            ? t("No pending invitations")
            : t("No accepted invitations")
        }
      />
    </div>
  )
}
