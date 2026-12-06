"use client";

import Image from "next/image";
import googleIcon from "@/public/assets/icons/google.svg";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export type LinkedIdentityRowProps = {
  providerLabel: string;
  statusText: string;
  actionLabel: string;
  linkedBadgeLabel: string;
  isLinked: boolean;
  isLoading: boolean;
  isActionDisabled?: boolean;
  onAction: () => void;
};

/**
 * Reusable row displaying a third-party identity status and link CTA inside Account settings (Figma 30).
 */
export function LinkedIdentityRow({
  providerLabel,
  statusText,
  actionLabel,
  linkedBadgeLabel,
  isLinked,
  isLoading,
  isActionDisabled = false,
  onAction,
}: LinkedIdentityRowProps) {
  return (
    // Let localized status and actions wrap within the pane, including long account addresses.
    <div
      className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4"
      data-component="LinkedIdentityRow"
    >
      <div className="flex min-w-0 items-center gap-3">
        <Image
          src={googleIcon}
          alt=""
          width={24}
          height={24}
          className="size-6 shrink-0"
        />
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium text-foreground">{providerLabel}</p>
          {isLoading ? (
            <Skeleton className="h-4 w-44" />
          ) : (
            <p className="text-sm wrap-anywhere text-muted-foreground">
              {statusText}
            </p>
          )}
        </div>
      </div>

      <div>
        {isLoading ? (
          <Skeleton className="h-9 w-40" />
        ) : isLinked ? (
          <Badge
            variant="secondary"
            className="border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            {linkedBadgeLabel}
          </Badge>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={isActionDisabled}
            onClick={onAction}
            size="lg"
            className="px-3"
          >
            {actionLabel}
          </Button>
        )}
      </div>
    </div>
  );
}
