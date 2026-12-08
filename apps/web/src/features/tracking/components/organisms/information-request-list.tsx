import { ChevronRightIcon, SearchIcon } from "lucide-react";

import {
  DataTable,
  DataTableCell,
  DataTableHead,
  DataTableHeaderRow,
  DataTableRow,
} from "@/components/molecules/data-table";
import { RequestStatusBadge } from "@/components/molecules/request-status-badge";
import {
  DATA_TABLE_CELL_TONES,
  DATA_TABLE_ROW_DENSITIES,
} from "@/components/types/data-table.types";
import { TableBody, TableHeader } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatLocaleDateTime } from "@/lib/date-format";
import { appLocale } from "@/lib/locale";

import { trackingMessage } from "../../utils/tracking-display";
import { TrackingEmptyState } from "../molecules/tracking-empty-state";
import { TrackingPagination } from "../molecules/tracking-pagination";

export const REQUEST_STATUS_FILTERS = {
  all: "all",
  open: "open",
  resolved: "resolved",
} as const;

export type RequestStatusFilter =
  (typeof REQUEST_STATUS_FILTERS)[keyof typeof REQUEST_STATUS_FILTERS];

export interface InformationRequestRow {
  requestId: string;
  assessmentId: string;
  assessmentName: string;
  assessmentRuleId: string;
  question: string;
  unresolvedFact: string;
  createdAt: string;
  open: boolean;
  destinationUrl: string;
}

/**
 * Business purpose: Render the `Request history` table (`Data table / requests` `1682:2979`) with search, status filter, `LCSP Data / Table row / requests` (`1682:1286`), and pagination.
 * Business rules:
 * - Filters and search are controlled by the parent dashboard so empty states and pagination stay synchronized.
 * - Open rows highlight `Needs information` (`RequestStatusBadge`) and `Answer`; resolved rows show `Completed` and `View answer`.
 * Execution flow:
 * 1. Render card header with `View all` reset action, search input, and status select.
 * 2. Render table header and rows (or `TrackingEmptyState` when empty).
 * 3. Render footer count and `TrackingPagination`.
 * Failure cases:
 * - Empty `rows` renders a clear empty state without broken table chrome.
 * Side effects:
 * - Invokes `onSelectRequest(row)` when a row action is activated.
 */
export function InformationRequestList({
  rows,
  totalCount,
  search,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  onViewAll,
  offset,
  limit,
  onPageChange,
  onSelectRequest,
}: {
  rows: readonly InformationRequestRow[];
  totalCount: number;
  search: string;
  onSearchChange: (value: string) => void;
  statusFilter: RequestStatusFilter;
  onStatusFilterChange: (value: RequestStatusFilter) => void;
  onViewAll: () => void;
  offset: number;
  limit: number;
  onPageChange: (nextOffset: number) => void;
  onSelectRequest: (row: InformationRequestRow) => void;
}) {
  const hasFilters =
    search.trim().length > 0 || statusFilter !== REQUEST_STATUS_FILTERS.all;

  return (
    <Card className="overflow-hidden rounded-xl border-border bg-card shadow-xs">
      <CardHeader className="gap-4 border-b border-border pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="text-lg">
              {trackingMessage("requestsHistoryTitle")}
            </CardTitle>
            <CardDescription className="mt-1 text-xs">
              {trackingMessage("requestsHistorySubtitle")}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!hasFilters}
            onClick={onViewAll}
          >
            {trackingMessage("requestsViewAll")}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-60 flex-1 sm:max-w-xs">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label={trackingMessage("requestsSearchPlaceholder")}
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={trackingMessage("requestsSearchPlaceholder")}
              className="h-9 pl-9"
            />
          </div>

          <Select
            items={[
              {
                value: REQUEST_STATUS_FILTERS.all,
                label: trackingMessage("requestsAllStatuses"),
              },
              {
                value: REQUEST_STATUS_FILTERS.open,
                label: trackingMessage("statusNeedsInfo"),
              },
              {
                value: REQUEST_STATUS_FILTERS.resolved,
                label: trackingMessage("statusCompleted"),
              },
            ]}
            value={statusFilter}
            onValueChange={(value) =>
              onStatusFilterChange(
                (value as RequestStatusFilter) ?? REQUEST_STATUS_FILTERS.all,
              )
            }
          >
            <SelectTrigger
              aria-label={trackingMessage("colStatus")}
              className="h-9 w-44"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={REQUEST_STATUS_FILTERS.all}>
                  {trackingMessage("requestsAllStatuses")}
                </SelectItem>
                <SelectItem value={REQUEST_STATUS_FILTERS.open}>
                  {trackingMessage("statusNeedsInfo")}
                </SelectItem>
                <SelectItem value={REQUEST_STATUS_FILTERS.resolved}>
                  {trackingMessage("statusCompleted")}
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {rows.length === 0 ? (
          <div className="p-6">
            <TrackingEmptyState>
              <span className="font-medium text-foreground">
                {trackingMessage("requestsEmptyTitle")}
              </span>{" "}
              <span>{trackingMessage("requestsEmptyBody")}</span>
            </TrackingEmptyState>
          </div>
        ) : (
          <DataTable
            className="rounded-none border-0"
            tableClassName="min-w-160"
          >
            <TableHeader>
              <DataTableHeaderRow>
                <DataTableHead>
                  {trackingMessage("requestsColQuestion")}
                </DataTableHead>
                <DataTableHead>{trackingMessage("colAssessment")}</DataTableHead>
                <DataTableHead>
                  {trackingMessage("requestsColUpdated")}
                </DataTableHead>
                <DataTableHead>{trackingMessage("colStatus")}</DataTableHead>
                <DataTableHead className="text-right">
                  {trackingMessage("requestsColAction")}
                </DataTableHead>
              </DataTableHeaderRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <DataTableRow
                  key={row.requestId}
                  density={DATA_TABLE_ROW_DENSITIES.compact}
                >
                  <DataTableCell
                    tone={DATA_TABLE_CELL_TONES.primary}
                    className="max-w-sm"
                  >
                    <p className="truncate">
                      {row.unresolvedFact || row.question}
                    </p>
                  </DataTableCell>
                  <DataTableCell tone={DATA_TABLE_CELL_TONES.muted}>
                    <p className="truncate">{row.assessmentName}</p>
                  </DataTableCell>
                  <DataTableCell tone={DATA_TABLE_CELL_TONES.muted}>
                    {formatLocaleDateTime(row.createdAt)}
                  </DataTableCell>
                  <DataTableCell>
                    <RequestStatusBadge open={row.open} />
                  </DataTableCell>
                  <DataTableCell
                    tone={DATA_TABLE_CELL_TONES.action}
                    className="text-right"
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => onSelectRequest(row)}
                      className="h-auto gap-1 px-0 text-sm font-medium text-brand-deep hover:bg-transparent hover:text-brand hover:underline"
                    >
                      <span>
                        {row.open
                          ? trackingMessage("requestsActionAnswer")
                          : trackingMessage("requestsActionViewAnswer")}
                      </span>
                      <ChevronRightIcon
                        className="size-3.5"
                        aria-hidden="true"
                      />
                    </Button>
                  </DataTableCell>
                </DataTableRow>
              ))}
            </TableBody>
          </DataTable>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
          <p className="text-xs text-muted-foreground">
            {trackingMessage("requestsShowingCount")
              .replace("{shown}", rows.length.toLocaleString(appLocale))
              .replace("{total}", totalCount.toLocaleString(appLocale))}
          </p>
          <TrackingPagination
            total={totalCount}
            limit={limit}
            offset={offset}
            hasMore={offset + rows.length < totalCount}
            onOffsetChange={onPageChange}
            alwaysShow
          />
        </div>
      </CardContent>
    </Card>
  );
}
