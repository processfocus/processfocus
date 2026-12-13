"use client"

import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@pf/shadcn-components"
import { usePlatformTranslator } from "@/components/platform-locale-context"

export interface PaginationProps {
  page: number
  totalCount: number
  limit: number
  hasNextPage: boolean
  onPageChange: (page: number) => void
}

export function Pagination({
  page,
  totalCount,
  limit,
  hasNextPage,
  onPageChange,
}: PaginationProps) {
  const t = usePlatformTranslator()
  const totalPages = Math.ceil(totalCount / limit)
  const hasPreviousPage = page > 1

  return (
    <div className="flex items-center justify-between px-2 py-4">
      <div className="text-sm text-slate-500 dark:text-slate-400">
        {totalCount > 0
          ? t("Showing {{start}} - {{end}} of {{count}}", {
              start: (page - 1) * limit + 1,
              end: Math.min(page * limit, totalCount),
              count: totalCount,
              defaultValue_one: "Showing {{start}} - {{end}} of {{count}}",
              defaultValue_other: "Showing {{start}} - {{end}} of {{count}}",
            })
          : t("No items")}
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(page - 1)}
          disabled={!hasPreviousPage}
        >
          <ChevronLeft className="h-4 w-4" />
          {t("Previous")}
        </Button>
        <span className="text-sm text-slate-600 dark:text-slate-300">
          {t("Page {{page}} of {{pages}}", { page, pages: totalPages || 1 })}
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(page + 1)}
          disabled={!hasNextPage}
        >
          {t("Next")}
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}
