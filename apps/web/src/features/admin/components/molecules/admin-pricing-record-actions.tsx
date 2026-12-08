"use client";
import { BanIcon, CheckIcon, CopyIcon, EyeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { resolveAppMessage } from "@/lib/i18n";
import type { AdminPricingRecordActionsProps } from "../../types/admin-pricing.types";

// Rationale (Why): Render icon-only row actions paired with accessible shadcn Tooltips and aria-labels so tables stay compact without losing action clarity.
export function AdminPricingRecordActions({
  kind,
  id,
  copiedId,
  onInspect,
  onCopyId,
  onCancel,
}: AdminPricingRecordActionsProps) {
  const inspectLabel = resolveAppMessage("pages.admin.pricing.labels.inspect");
  const copied = !!id && copiedId === id;
  const copyLabel = resolveAppMessage(
    copied ? "pages.admin.actions.copied" : "pages.admin.pricing.labels.copyId",
  );

  return (
    <TooltipProvider>
      <div className="flex items-center justify-end gap-1.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                data-pricing-inspect={kind}
                aria-label={inspectLabel}
                onClick={onInspect}
              >
                <EyeIcon aria-hidden="true" />
              </Button>
            }
          />
          <TooltipContent>{inspectLabel}</TooltipContent>
        </Tooltip>
        {/* Cancellation is offered only when the history container supplies a future-period action. */}
        {onCancel ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-destructive"
                  aria-label={resolveAppMessage(
                    "pages.admin.pricing.labels.cancelSchedule",
                  )}
                  onClick={onCancel}
                >
                  <BanIcon aria-hidden="true" />
                </Button>
              }
            />
            <TooltipContent>
              {resolveAppMessage("pages.admin.pricing.labels.cancelSchedule")}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {id && onCopyId ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${copyLabel}: ${id}`}
                  onClick={() => onCopyId(id)}
                >
                  {copied ? (
                    <CheckIcon aria-hidden="true" />
                  ) : (
                    <CopyIcon aria-hidden="true" />
                  )}
                </Button>
              }
            />
            <TooltipContent>{copyLabel}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </TooltipProvider>
  );
}
