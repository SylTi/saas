"use client"

import { Button } from "@saas/ui/button"
import { useI18n } from "@/contexts/i18n-context"
import type { PageMeta } from "@/lib/api"

interface PaginationControlsProps {
  meta: PageMeta
  onPageChange: (page: number) => void
}

export function PaginationControls({
  meta,
  onPageChange,
}: PaginationControlsProps): React.ReactElement | null {
  const { t } = useI18n("skeleton")
  const { currentPage, lastPage, total } = meta

  if (lastPage <= 1 && currentPage <= 1) {
    return null
  }

  return (
    <nav
      aria-label={t("common.pagination.label")}
      className="flex items-center justify-between pt-4"
    >
      <p className="text-sm text-muted-foreground">
        {t("common.pagination.status", { page: currentPage, pages: lastPage, total })}
      </p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(currentPage - 1)}
          disabled={currentPage <= 1}
        >
          {t("common.pagination.previous")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onPageChange(currentPage + 1)}
          disabled={currentPage >= lastPage}
        >
          {t("common.pagination.next")}
        </Button>
      </div>
    </nav>
  )
}
