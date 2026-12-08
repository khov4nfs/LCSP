"use client";

import Image from "next/image";
import googleIcon from "@/public/assets/icons/google.svg";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

// Local UI-only variants for Google account association outcome cards.
export const ASSOCIATION_RESULT_VARIANTS = {
  pending: "pending",
  linked: "linked",
  conflict: "conflict",
  cancelled: "cancelled",
  error: "error",
} as const;

export type AssociationResultVariant =
  (typeof ASSOCIATION_RESULT_VARIANTS)[keyof typeof ASSOCIATION_RESULT_VARIANTS];

const BADGE_CLASS_BY_VARIANT: Record<AssociationResultVariant, string> = {
  [ASSOCIATION_RESULT_VARIANTS.pending]:
    "border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  [ASSOCIATION_RESULT_VARIANTS.linked]:
    "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
  [ASSOCIATION_RESULT_VARIANTS.conflict]:
    "border border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300",
  [ASSOCIATION_RESULT_VARIANTS.cancelled]:
    "border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  [ASSOCIATION_RESULT_VARIANTS.error]:
    "border border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300",
};

export type AssociationResultProps = {
  variant: AssociationResultVariant;
  title: string;
  description: string;
  badgeLabel: string;
  primaryActionLabel: string;
  onPrimaryAction: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  primaryVariant?: "default" | "outline";
  testId?: string;
};

/**
 * Reusable association outcome card matching Figma 118 Pending / Linked / Conflict / Cancelled specs
 * (12px radius card, 150x22 centered status pill, 258x36 primary action button below card).
 */
export function AssociationResult({
  variant,
  title,
  description,
  badgeLabel,
  primaryActionLabel,
  onPrimaryAction,
  secondaryActionLabel,
  onSecondaryAction,
  primaryVariant = "default",
  testId,
}: AssociationResultProps) {
  return (
    <div
      className="space-y-6"
      data-component="AssociationResult"
      data-state={variant}
      data-testid={testId}
    >
      <div className="space-y-4 rounded-lg border border-border bg-card p-6">
        <div className="flex items-center gap-3">
          <Image
            src={googleIcon}
            alt=""
            width={22}
            height={22}
            className="size-5 shrink-0"
          />
          <h3 className="text-lg font-semibold text-foreground">{title}</h3>
        </div>

        <p className="text-sm text-muted-foreground">{description}</p>

        <div>
          <Badge
            variant="secondary"
            className={`inline-flex h-[22px] min-w-[150px] items-center justify-center rounded-[6px] px-2 text-xs font-medium ${BADGE_CLASS_BY_VARIANT[variant]}`}
          >
            {badgeLabel}
          </Badge>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant={primaryVariant}
          className="h-9 min-w-[258px] rounded-[7px] px-4 text-sm font-medium"
          onClick={onPrimaryAction}
        >
          {primaryActionLabel}
        </Button>
        {secondaryActionLabel && onSecondaryAction ? (
          <Button
            type="button"
            variant="outline"
            className="h-9 rounded-[7px] bg-background px-4 text-sm font-medium"
            onClick={onSecondaryAction}
          >
            {secondaryActionLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
