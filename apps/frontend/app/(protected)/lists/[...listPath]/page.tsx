import { Effect } from "effect"
import { Suspense } from "react"
import { ListProcessDialog } from "../lib/list-process-dialog"
import {
  ListControlsClient,
  ListDataError,
  ListLoadError,
  ListNotFound,
  ListTableClient,
} from "./list-page-client"
import { getSessionWithToken } from "@/lib/auth/session"
import { withSessionRetry } from "@/lib/auth/with-session-retry"
import { BasePage, runEffect } from "@/lib/effect/runtime"
import { GraphQLService } from "@/lib/effect/services/graphql"
import {
  type AvailableList,
  type ListSortInput,
  availableListsQuery,
  buildListQueryVariables,
  fetchListData,
  parseListPageNumber,
  parseListPageSize,
  parseListSort,
} from "@/lib/graphql/list-queries"
import { createServerGraphqlClient } from "@/lib/graphql/server-client"

// The authenticated shell can omit this page while checking the session.
export const instant = false

interface PageProps {
  readonly params: Promise<{ readonly listPath: readonly string[] }>
  readonly searchParams: Promise<{
    readonly page?: string
    readonly limit?: string
    readonly filter?: string
    readonly sort?: string
    readonly dir?: string
  }>
}

interface ListDataSectionProps {
  readonly currentList: AvailableList
  readonly listPath: string
  readonly page: number
  readonly limit: number
  readonly filter: string
  readonly sort: ListSortInput | null
}

function ListDataSkeleton() {
  "use memo"

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
      <div className="space-y-3">
        <div className="h-9 w-full animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
        <div className="h-12 w-full animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
        <div className="h-12 w-full animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
        <div className="h-12 w-full animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
      </div>
    </div>
  )
}

function ListControlsSkeleton({
  currentList,
}: {
  readonly currentList: AvailableList
}) {
  "use memo"

  return (
    <>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">
          {currentList.name}
        </h1>
        {currentList.purpose ? (
          <p className="mt-1 text-slate-500 dark:text-slate-400">
            {currentList.purpose}
          </p>
        ) : null}
      </div>
      <div className="mb-6 h-10 max-w-md animate-pulse rounded bg-slate-100 dark:bg-slate-800" />
    </>
  )
}

const ListDataSection = withSessionRetry(async function ListDataSection({
  currentList,
  listPath,
  page,
  limit,
  filter,
  sort,
}: ListDataSectionProps) {
  "use memo"
  const session = await runEffect(
    getSessionWithToken.pipe(
      Effect.catchTags({
        NoAccessTokenError: () => Effect.succeed(null),
        JWTVerificationError: () => Effect.succeed(null),
      }),
    ),
  )

  if (!session) {
    return <ListDataError missingSession />
  }

  try {
    // Nested Server Components render outside BasePage's Effect context, so
    // they need their own authenticated GraphQL client.
    const client = createServerGraphqlClient(session.accessToken)
    const listResult = await fetchListData(
      client,
      currentList,
      buildListQueryVariables({ page, limit, filter, sort }),
    )

    return (
      <ListTableClient
        currentList={currentList}
        listPath={listPath}
        listResult={listResult}
        filter={filter}
        sort={sort}
      />
    )
  } catch (error) {
    console.error("Failed to load list data", error)
    return <ListDataError />
  }
})

const ListPage = Effect.fn("ListPage")(function* (props: PageProps) {
  const [{ listPath: listPathArray }, searchParams] = yield* Effect.all([
    Effect.promise(() => props.params),
    Effect.promise(() => props.searchParams),
  ])
  const graphql = yield* GraphQLService
  const listPath = `/${listPathArray.join("/")}`
  const page = parseListPageNumber(searchParams.page, 1)
  const limit = parseListPageSize(searchParams.limit, 20)
  const filter = searchParams.filter ?? ""
  const availableLists = yield* graphql
    .request<{ readonly availableLists: readonly AvailableList[] }>(
      availableListsQuery,
    )
    .pipe(
      Effect.map((data) => data.availableLists),
      Effect.catch((error) =>
        Effect.sync(() => {
          console.error("Failed to load available lists", error)
          return null
        }),
      ),
    )

  if (!availableLists) {
    return <ListLoadError />
  }

  const currentList = availableLists.find((list) => list.path === listPath)

  if (!currentList) {
    return <ListNotFound listPath={listPath} />
  }

  // A saved URL can outlive the column it sorts by.
  const sort = currentList.outputColumns.some(
    (column) => column.sortable && column.field === searchParams.sort,
  )
    ? parseListSort(searchParams.sort ?? null, searchParams.dir ?? null)
    : null

  return (
    <div className="container mx-auto py-6">
      <Suspense fallback={null}>
        <ListProcessDialog listPath={listPath} />
      </Suspense>
      {/* ListControlsClient reads URL state with useSearchParams. */}
      <Suspense fallback={<ListControlsSkeleton currentList={currentList} />}>
        <ListControlsClient
          key={listPath}
          currentList={currentList}
          listPath={listPath}
          filter={filter}
          sort={sort}
        />
      </Suspense>

      <Suspense key={listPath} fallback={<ListDataSkeleton />}>
        <ListDataSection
          currentList={currentList}
          listPath={listPath}
          page={page}
          limit={limit}
          filter={filter}
          sort={sort}
        />
      </Suspense>
    </div>
  )
})

export default BasePage.build(ListPage)
