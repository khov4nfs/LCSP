"use client";

import type { MessageKey } from "@lcsp/i18n";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { AdminPaginationProps } from "@/features/admin/types/admin.types";
import { resolveAppMessage } from "@/lib/i18n";

export function AdminPagination({
  page,
  totalPages,
  onPageChange,
  disabled = false,
}: AdminPaginationProps) {
  const previousLabel = resolveAppMessage(
    "pages.admin.usersList.pagination.previous" as MessageKey,
  );
  const nextLabel = resolveAppMessage(
    "pages.admin.usersList.pagination.next" as MessageKey,
  );
  const pageOfTemplate = resolveAppMessage(
    "pages.admin.usersList.pagination.pageOf" as MessageKey,
  );

  const canPrevious = page > 1 && !disabled;
  const canNext = page < totalPages && !disabled;

  return (
    // Span full container width so pagination controls stay aligned with full-width admin tables.
    <div
      data-figma-node="1701:6622"
      data-figma-name="LCSP Data / Pagination / First page"
      className="flex w-full flex-wrap items-center justify-between gap-3 pt-4"
    >
      {/* Left: Page Status */}
      <span className="text-xs text-muted-foreground">
        {pageOfTemplate
          .replace("{page}", String(page))
          .replace("{totalPages}", String(Math.max(1, totalPages)))}
      </span>

      {/* Wrap the controls at narrow widths instead of forcing the page wider than the viewport. */}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={() => onPageChange(page - 1)}
          disabled={!canPrevious}
          className="min-h-11 rounded-md border-border bg-secondary text-xs font-medium text-secondary-foreground shadow-xs hover:bg-secondary/80 disabled:opacity-40 sm:min-h-9"
        >
          <ChevronLeftIcon className="size-4 mr-1" />
          {previousLabel}
        </Button>

        <Button
          type="button"
          variant="outline"
          onClick={() => onPageChange(page + 1)}
          disabled={!canNext}
          className="min-h-11 rounded-md border-border bg-secondary text-xs font-medium text-secondary-foreground shadow-xs hover:bg-secondary/80 disabled:opacity-40 sm:min-h-9"
        >
          {nextLabel}
          <ChevronRightIcon className="size-4 ml-1" />
        </Button>
      </div>
    </div>
  );
}
