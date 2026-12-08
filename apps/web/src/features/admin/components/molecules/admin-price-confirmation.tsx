"use client";
import { useEffect, useRef } from "react";
import { ArrowLeftIcon, SaveIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { AdminPriceConfirmationProps } from "../../types/admin-pricing.types";
import { AdminPriceComparison } from "./admin-price-comparison";

// Reuse the current dialog as a second step; only its explicit confirm action can invoke the price mutation.
export function AdminPriceConfirmation({
  review,
  currentRates,
  pending,
  onBack,
  onConfirm,
}: AdminPriceConfirmationProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Save starts near the bottom of the editor; land at the review heading so the compared prices are not skipped.
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, []);
  return (
    <section
      data-testid="pricing-price-confirmation"
      className="min-w-0 space-y-4"
    >
      <h3
        ref={heading}
        tabIndex={-1}
        className="text-base font-semibold outline-none"
      >
        {resolveAppMessage("pages.admin.aiConfiguration.comparePrices")}
      </h3>
      <p className="text-sm text-muted-foreground">
        {resolveAppMessage(
          "pages.admin.aiConfiguration.confirmPriceDescription",
        )}
      </p>
      <div className="space-y-1 rounded-md border border-border px-3 py-2">
        <p className="break-words font-semibold">{review.modelName}</p>
        <p className="break-words text-sm text-muted-foreground">
          {review.request.provider} · {review.request.resolvedModel}
        </p>
      </div>
      <AdminPriceComparison
        currentRates={currentRates}
        draft={review.data}
        newRates={review.request}
      />
      {/* A bounded edit cannot silently look open-ended while preserving a scheduled successor. */}
      {review.request.effectiveTo ? (
        <p className="text-sm text-muted-foreground">
          {formatAppMessage("pages.admin.aiConfiguration.priceEndsAt", {
            time: new Intl.DateTimeFormat(getAppLocaleSnapshot(), {
              dateStyle: "medium",
              timeStyle: "short",
              timeZone: "UTC",
            }).format(new Date(review.request.effectiveTo)),
          })}
        </p>
      ) : null}
      {!review.data.applyImmediately ? (
        <p className="text-xs text-muted-foreground">
          {formatAppMessage("pages.admin.aiConfiguration.localTimezone", {
            zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          })}
        </p>
      ) : null}
      <div className="space-y-1 text-sm">
        <h3 className="font-medium">
          {resolveAppMessage("pages.admin.aiConfiguration.reason")}
        </h3>
        <p className="break-words text-muted-foreground">
          {review.data.auditReason}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        <ActionButton
          icon={ArrowLeftIcon}
          variant="outline"
          type="button"
          disabled={pending}
          onClick={onBack}
        >
          {resolveAppMessage("pages.admin.aiConfiguration.backToEditing")}
        </ActionButton>
        <ActionButton
          icon={SaveIcon}
          type="button"
          busy={pending}
          busyLabel={resolveAppMessage("pages.admin.actions.saving")}
          disabled={pending}
          onClick={onConfirm}
        >
          {resolveAppMessage(
            review.data.applyImmediately
              ? "pages.admin.aiConfiguration.confirmPriceUpdate"
              : "pages.admin.aiConfiguration.confirmPriceSchedule",
          )}
        </ActionButton>
      </div>
    </section>
  );
}
