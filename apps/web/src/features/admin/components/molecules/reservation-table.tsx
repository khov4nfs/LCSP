import type { RootCapacityReservation } from "@lcsp/contracts/assessment-domain";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatLocaleDateTimeWithYear } from "@/lib/date-format";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";
import {
  RESERVATION_DISPLAY_STATUSES,
  RESERVATION_STATUS_MESSAGE_KEYS,
} from "../../config/admin-capacity.config";
import { resolveReservationStatus } from "../../utils/admin-capacity";

type ReservationTableProps = {
  reservations: readonly RootCapacityReservation[];
  /** Exact number of open reservations, which may exceed the rows shown. */
  total: number;
  truncated: boolean;
  className?: string;
};

/**
 * Business purpose: Let an operator inspect which runs currently hold processing slots, so the active-reservation count can be checked against real work.
 * Business rules:
 * - Strictly read-only: no row offers release, cancel or edit, because inspecting capacity must never mutate reservations.
 * - Rows are shown as the API returned them (oldest first); when the list is bounded the exact total and a truncation notice are shown.
 * Execution flow:
 * 1. Render the empty message when nothing is reserved.
 * 2. Otherwise render one row per reservation with run, assessment, status and reserved-since time.
 * 3. Render the truncation notice when the API capped the list.
 * Failure cases:
 * - No reservations renders a localized empty state rather than placeholder rows.
 * Side effects:
 * - None: pure presentation.
 */
export function ReservationTable({
  reservations,
  total,
  truncated,
  className,
}: ReservationTableProps) {
  return (
    <section
      aria-labelledby="capacity-reservations-title"
      data-component="ReservationTable"
      className={cn("rounded-xl border border-border bg-card p-5", className)}
    >
      <div className="space-y-1 border-b border-border pb-3">
        <h2 id="capacity-reservations-title" className="text-xl font-semibold">
          {resolveAppMessage("pages.admin.capacity.reservations.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.capacity.reservations.description")}
        </p>
      </div>
      {reservations.length === 0 ? (
        <p className="pt-4 text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.capacity.reservations.empty")}
        </p>
      ) : (
        <>
          <Table
            aria-label={resolveAppMessage(
              "pages.admin.capacity.reservations.caption",
            )}
          >
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {resolveAppMessage(
                    "pages.admin.capacity.reservations.columns.run",
                  )}
                </TableHead>
                <TableHead scope="col">
                  {resolveAppMessage(
                    "pages.admin.capacity.reservations.columns.assessment",
                  )}
                </TableHead>
                <TableHead scope="col">
                  {resolveAppMessage(
                    "pages.admin.capacity.reservations.columns.status",
                  )}
                </TableHead>
                <TableHead scope="col">
                  {resolveAppMessage(
                    "pages.admin.capacity.reservations.columns.reservedSince",
                  )}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reservations.map((reservation) => {
                const status = resolveReservationStatus(reservation.startedAt);
                return (
                  <TableRow key={reservation.runId}>
                    <TableCell className="font-mono text-xs break-all">
                      {reservation.runId}
                    </TableCell>
                    <TableCell className="font-mono text-xs break-all">
                      {reservation.assessmentId}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className={cn(
                          "rounded-sm",
                          status === RESERVATION_DISPLAY_STATUSES.running
                            ? "border-admin-status-active-border bg-admin-status-active-surface text-admin-status-active-foreground"
                            : "border-admin-warning-border bg-admin-warning-surface text-admin-warning-foreground",
                        )}
                      >
                        {resolveAppMessage(
                          RESERVATION_STATUS_MESSAGE_KEYS[status],
                        )}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <time dateTime={reservation.admittedAt}>
                        {formatLocaleDateTimeWithYear(reservation.admittedAt)}
                      </time>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {truncated ? (
            <p className="pt-3 text-sm text-muted-foreground">
              {formatAppMessage("pages.admin.capacity.reservations.truncated", {
                shown: reservations.length.toLocaleString(appLocale),
                total: total.toLocaleString(appLocale),
              })}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
