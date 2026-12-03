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
      className="flex w-full items-center justify-between pt-4"
    >
      {/* Left: Page Status */}
      <span className="text-[11.5px] text-muted-foreground">
        {pageOfTemplate
          .replace("{page}", String(page))
          .replace("{totalPages}", String(Math.max(1, totalPages)))}
      </span>

      {/* Right: Prev & Next Buttons */}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          onClick={() => onPageChange(page - 1)}
          disabled={!canPrevious}
          className="h-9 w-30 rounded-[10px] border-border bg-secondary text-[12.5px] font-medium text-secondary-foreground hover:bg-secondary/80 shadow-xs disabled:opacity-40"
        >
          <ChevronLeftIcon className="size-4 mr-1" />
          {previousLabel}
        </Button>

        <Button
          type="button"
          variant="outline"
          onClick={() => onPageChange(page + 1)}
          disabled={!canNext}
          className="h-9 w-32.5 rounded-[10px] border-border bg-secondary text-[12.5px] font-medium text-secondary-foreground hover:bg-secondary/80 shadow-xs disabled:opacity-40"
        >
          {nextLabel}
          <ChevronRightIcon className="size-4 ml-1" />
        </Button>
      </div>
    </div>
  );
}
