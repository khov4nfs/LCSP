import { SearchIcon } from "lucide-react";
import type { MessageKey } from "@lcsp/i18n";

import { Input } from "@/components/ui/input";
import { resolveAppMessage } from "@/lib/i18n";

/** Value of the "all statuses" entry; every other value is a recorded source effect status. */
export const LEGAL_STATUS_FILTER_ALL = "ALL";

const t = (key: string) =>
  resolveAppMessage(`pages.legalLibrary.${key}` as MessageKey);

/**
 * Business purpose: Give the customer the Figma `25` Legal library controls (search plus a second filter) to find a document without changing the library itself.
 * Business rules:
 * - Filters only change which documents are listed.
 * - The status options come from the documents' recorded source effect statuses; this molecule never invents values.
 * Execution flow:
 * 1. Render the labelled search input.
 * 2. Render the status select with an "All statuses" entry and one entry per recorded status.
 * Failure cases:
 * - With no recorded statuses only "All statuses" is offered.
 * Side effects:
 * - Invokes the change callbacks only; no persistence.
 */
export function LegalLibraryFilters({
  search,
  onSearchChange,
}: {
  search: string;
  status?: string;
  statusOptions?: readonly string[];
  onSearchChange: (value: string) => void;
  onStatusChange?: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="relative min-w-64 flex-1 sm:max-w-md">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          aria-label={t("searchTitlePlaceholder")}
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={t("searchTitlePlaceholder")}
          className="h-9 pl-9"
        />
      </div>
      {/* Why: Omit the "All statuses" dropdown filter per UI cleanup request while keeping props compatible. */}
    </div>
  );
}
