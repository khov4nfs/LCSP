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
 * Reusable row displaying a third-party identity status and link CTA inside Account settings.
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
    <div
      className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/80 bg-card px-5 py-4"
      data-component="LinkedIdentityRow"
    >
      <div className="flex items-center gap-3.5">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/60">
          <Image
            src={googleIcon}
            alt=""
            width={20}
            height={20}
            className="size-5 shrink-0"
          />
        </div>
        <div className="space-y-0.5">
          <p className="text-sm font-semibold text-foreground">
            {providerLabel}
          </p>
          {isLoading ? (
            <Skeleton className="h-4 w-48" />
          ) : (
            <p className="text-sm text-muted-foreground">{statusText}</p>
          )}
        </div>
      </div>

      <div>
        {isLoading ? (
          <Skeleton className="h-9 w-36" />
        ) : isLinked ? (
          <Badge
            variant="secondary"
            className="border border-emerald-200 bg-emerald-50 px-3 py-1 text-sm font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            {linkedBadgeLabel}
          </Badge>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={isActionDisabled}
            onClick={onAction}
            className="h-9 px-4 text-sm font-medium transition-[background-color,border-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          >
            {actionLabel}
          </Button>
        )}
      </div>
    </div>
  );
}
