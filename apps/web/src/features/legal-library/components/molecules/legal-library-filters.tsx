import { SearchIcon } from "lucide-react";
import type { MessageKey } from "@lcsp/i18n";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
  status,
  statusOptions,
  onSearchChange,
  onStatusChange,
}: {
  search: string;
  status: string;
  statusOptions: readonly string[];
  onSearchChange: (value: string) => void;
  onStatusChange: (value: string) => void;
}) {
  const all = t("allStatuses");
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
      <Select
        value={status}
        onValueChange={(value) => onStatusChange(String(value))}
      >
        <SelectTrigger
          aria-label={t("statusFilterLabel")}
          className="w-full bg-card text-foreground shadow-xs data-[size=default]:h-9 sm:w-48"
        >
          <SelectValue>
            {status === LEGAL_STATUS_FILTER_ALL ? all : status}
          </SelectValue>
        </SelectTrigger>
        <SelectContent
          alignItemWithTrigger={false}
          className="w-auto max-w-80 min-w-(--anchor-width)"
        >
          <SelectItem value={LEGAL_STATUS_FILTER_ALL}>{all}</SelectItem>
          {statusOptions.map((option) => (
            <SelectItem key={option} value={option}>
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
