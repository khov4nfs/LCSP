import type { RootCapacityHistoryEntry } from "@lcsp/contracts/assessment-domain";
import { Badge } from "@/components/ui/badge";
import { formatLocaleDateTimeWithYear } from "@/lib/date-format";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";

type CapacityHistoryProps = {
  entries: readonly RootCapacityHistoryEntry[];
  className?: string;
};

/**
 * Business purpose: Show who changed capacity, from what to what, why and when, so every change is accountable.
 * Business rules:
 * - Lists the audited receipts in the order the API returned (newest first); the newest entry is marked current, others historical.
 * - Receipts without an operator are controller decisions and are labelled as the system.
 * Execution flow:
 * 1. Render the empty state when there are no receipts. 2. Otherwise render one row per receipt with its value change, reason, actor and time.
 * Failure cases:
 * - No entries renders a localized empty message rather than invented rows.
 * Side effects:
 * - Pure presentation.
 */
export function CapacityHistory({
  entries,
  className,
}: CapacityHistoryProps) {
  return (
    <section
      aria-labelledby="capacity-history-title"
      data-component="CapacityHistory"
      className={cn("rounded-xl border border-border bg-card p-5", className)}
    >
      <h2
        id="capacity-history-title"
        className="border-b border-border pb-3 text-xl font-semibold"
      >
        {resolveAppMessage("pages.admin.capacity.history.title")}
      </h2>
      {entries.length === 0 ? (
        <p className="pt-4 text-sm text-muted-foreground">
          {resolveAppMessage("pages.admin.capacity.history.empty")}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {entries.map((entry, index) => {
            const isCurrent = index === 0;
            return (
              <li
                key={entry.id}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <p className="text-base font-medium">
                    {formatAppMessage("pages.admin.capacity.history.entry", {
                      previous: entry.previous.toLocaleString(appLocale),
                      desired: entry.desired.toLocaleString(appLocale),
                    })}
                  </p>
                  <p className="text-sm break-words text-muted-foreground">
                    {entry.operatorReason ??
                      resolveAppMessage("pages.admin.capacity.history.noReason")}
                  </p>
                  <p className="text-xs break-all text-muted-foreground">
                    {entry.actorId
                      ? formatAppMessage("pages.admin.capacity.history.actor", {
                          actor: entry.actorId,
                        })
                      : resolveAppMessage(
                          "pages.admin.capacity.history.systemActor",
                        )}
                    {" · "}
                    <time dateTime={entry.createdAt}>
                      {formatLocaleDateTimeWithYear(entry.createdAt)}
                    </time>
                  </p>
                </div>
                <Badge
                  variant="outline"
                  className="w-fit shrink-0 rounded-sm border-admin-warning-border bg-admin-warning-surface text-admin-warning-foreground"
                >
                  {resolveAppMessage(
                    isCurrent
                      ? "pages.admin.capacity.history.current"
                      : "pages.admin.capacity.history.historical",
                  )}
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
