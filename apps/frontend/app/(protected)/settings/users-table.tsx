"use client"
import { DateTimeDisplay } from "@pf/shadcn-components/date-time-display"
import {
  CollectionTableCard,
  type CollectionTableColumn,
} from "@/components/collections/collection-table-card"
import { usePlatformTranslator } from "@/components/platform-locale-context"
import { Checkbox } from "@/components/ui/checkbox"
import type { AllUsersQuery } from "@/lib/generated/gql/graphql"

type UserPage = AllUsersQuery["allUsers"]
type User = UserPage["items"][number]

interface UsersTableProps {
  data: UserPage
  onPageChange: (page: number) => void
}

export function UsersTable({ data, onPageChange }: UsersTableProps) {
  "use memo"

  const t = usePlatformTranslator()
  const columns: CollectionTableColumn<User>[] = [
    {
      key: "email",
      label: t("Email"),
      cellClassName: "text-slate-600 dark:text-slate-400",
      render: (user) => user.providerUserEmail || "-",
    },
    {
      key: "providerUser",
      label: t("Provider User"),
      render: (user) => (
        <div className="flex items-center gap-2">
          <Checkbox checked={user.isProviderUser} disabled />
          {user.providerUserName && (
            <span className="text-sm text-slate-500 dark:text-slate-400">
              {user.providerUserName}
            </span>
          )}
        </div>
      ),
    },
    {
      key: "provider",
      label: t("Provider"),
      cellClassName: "font-medium",
      render: (user) => user.provider,
    },
    {
      key: "sub",
      label: t("Subject"),
      cellClassName:
        "max-w-[200px] truncate text-slate-600 dark:text-slate-400",
      render: (user) => user.sub,
    },
    {
      key: "lastLoggedIn",
      label: t("Last Login"),
      cellClassName: "text-slate-500 dark:text-slate-400",
      render: (user) =>
        user.lastLoggedIn ? (
          <DateTimeDisplay kind="timestamp" value={user.lastLoggedIn} />
        ) : (
          t("Never")
        ),
    },
  ]

  return (
    <CollectionTableCard
      columns={columns}
      items={data.items}
      page={data.page}
      totalCount={data.totalCount}
      limit={data.limit}
      hasNextPage={data.hasNextPage}
      onPageChange={onPageChange}
      getRowKey={(user) => user.id}
      getRowHref={(user) =>
        user.isProviderUser ? `/settings/users/${user.id}` : null
      }
      emptyMessage={t("No users found")}
    />
  )
}
