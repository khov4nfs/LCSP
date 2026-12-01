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
    <div
      className="flex flex-wrap items-center justify-between gap-4 pt-1"
      data-component="LinkedIdentityRow"
    >
      <div className="flex items-center gap-3.5">
        <Image
          src={googleIcon}
          alt=""
          width={24}
          height={24}
          className="size-6 shrink-0"
        />
        <div className="space-y-0.5">
          <p className="text-[15px] font-medium text-foreground">
            {providerLabel}
          </p>
          {isLoading ? (
            <Skeleton className="h-4 w-44" />
          ) : (
            <p className="text-[13px] text-muted-foreground">{statusText}</p>
          )}
        </div>
      </div>

      <div>
        {isLoading ? (
          <Skeleton className="h-9 w-[210px]" />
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
            className="h-9 min-w-[210px] rounded-[7px] border-border bg-background px-4 text-sm font-medium shadow-xs hover:bg-muted/40"
          >
            {actionLabel}
          </Button>
        )}
      </div>
    </div>
  );
}
