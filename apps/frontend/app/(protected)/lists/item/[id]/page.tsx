import { Suspense } from "react"
import ListDetailClient, { LoadingState } from "./client"

export const instant = false

interface PageProps {
  params: Promise<{ id: string }>
  searchParams: Promise<{ list?: string }>
}

async function Content({ params, searchParams }: PageProps) {
  const { id } = await params
  const { list: listPath } = await searchParams
  const itemId = decodeURIComponent(id)
  const decodedListPath = listPath ? decodeURIComponent(listPath) : ""
  return <ListDetailClient listPath={decodedListPath} itemId={itemId} />
}

export default function ListDetailPage(props: PageProps) {
  return (
    <Suspense fallback={<LoadingState />}>
      <Content {...props} />
    </Suspense>
  )
}
