import type { MessageKey } from "@lcsp/i18n";
import type { AdminLegalSourceStatusSummary } from "@lcsp/contracts/auth";
import { Skeleton } from "@/components/ui/skeleton";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatLegalLibraryVersionLabel } from "../../utils/legal-library-version-overview";

type AdminLegalSourceStatusCardProps = {
  legalSourceStatus?: AdminLegalSourceStatusSummary | null;
  isLoading?: boolean;
  className?: string;
};

export function AdminLegalSourceStatusCard({
  legalSourceStatus,
  isLoading = false,
  className,
}: AdminLegalSourceStatusCardProps) {
  const title = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.title" as MessageKey,
  );
  const subtitle = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.subtitle" as MessageKey,
  );
  const currentLabel = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.currentLabel" as MessageKey,
  );
  const draftLabel = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.draftLabel" as MessageKey,
  );
  const noPublishedText = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.noPublished" as MessageKey,
  );
  const noDraftText = resolveAppMessage(
    "pages.admin.overview.legalSourceStatus.noDraft" as MessageKey,
  );
  const subtitleTemplate = resolveAppMessage(
    "pages.admin.overview.metrics.legalSourceSubtitle" as MessageKey,
  );

  if (isLoading) {
    return (
      <div
        className={cn(
          "flex min-h-72 w-full flex-col justify-between rounded-xl border border-border bg-card p-5 shadow-xs",
          className,
        )}
      >
        <div className="space-y-1">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-3.5 w-48" />
        </div>
        <div className="space-y-3">
          <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-3 w-36" />
          </div>
          <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-1.5">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-3 w-36" />
          </div>
        </div>
      </div>
    );
  }

  const current = legalSourceStatus?.current;
  const draft = legalSourceStatus?.draft;

  const currentRuleCount =
    current?.ruleCount === null || current?.ruleCount === undefined
      ? "—"
      : String(current.ruleCount);

  const draftRuleCount =
    draft?.ruleCount === null || draft?.ruleCount === undefined
      ? "—"
      : String(draft.ruleCount);

  const hasLegalSourceStatus = legalSourceStatus !== undefined && legalSourceStatus !== null;

  const currentDetails = current
    ? subtitleTemplate
        .replace("{sources}", String(current.sourceCount))
        .replace("{rules}", currentRuleCount)
    : hasLegalSourceStatus
      ? noPublishedText
      : "—";

  const draftDetails = draft
    ? subtitleTemplate
        .replace("{sources}", String(draft.sourceCount))
        .replace("{rules}", draftRuleCount)
    : "—";

  return (
    <div
      className={cn(
        "flex min-h-72 w-full flex-col justify-between rounded-xl border border-border bg-card p-5 shadow-xs",
        className,
      )}
    >
      {/* Header */}
      <div>
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        <p className="text-xs text-muted-foreground mt-0.5">{subtitle}</p>
      </div>

      {/* LegalSource Version Boxes */}
      <div className="space-y-3">
        {/* CURRENT */}
        <div className="rounded-lg border border-border bg-background/50 p-3">
          <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            {currentLabel}
          </span>
          <p className="mt-0.5 text-base font-semibold text-foreground truncate">
            {/* Use the same source version label as the library table. */}
            {current ? formatLegalLibraryVersionLabel(current.version) : "—"}
          </p>
          <p className="text-[10.5px] text-muted-foreground truncate">
            {currentDetails}
          </p>
        </div>

        {/* DRAFT */}
        <div className="rounded-lg border border-border bg-background/50 p-3">
          <span className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            {draftLabel}
          </span>
          <p className="mt-0.5 text-sm font-semibold text-foreground truncate">
            {draft
              ? formatLegalLibraryVersionLabel(draft.version)
              : hasLegalSourceStatus
                ? noDraftText
                : "—"}
          </p>
          <p className="text-[10.5px] text-muted-foreground truncate">
            {draftDetails}
          </p>
        </div>
      </div>
    </div>
  );
}
