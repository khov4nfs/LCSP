"use client";

import Image from "next/image";
import { OAUTH_LINK_OUTCOMES } from "@lcsp/contracts/auth";
import googleIcon from "@/public/assets/icons/google.svg";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

// Canonical UI variants for Google account association outcome cards.
export const ASSOCIATION_RESULT_VARIANTS = {
  pending: "AUTHORIZATION_PENDING",
  linked: OAUTH_LINK_OUTCOMES.success,
  conflict: OAUTH_LINK_OUTCOMES.conflict,
  cancelled: OAUTH_LINK_OUTCOMES.cancelled,
  error: OAUTH_LINK_OUTCOMES.failed,
} as const;

export type AssociationResultVariant =
  (typeof ASSOCIATION_RESULT_VARIANTS)[keyof typeof ASSOCIATION_RESULT_VARIANTS];

const BADGE_CLASS_BY_VARIANT: Record<AssociationResultVariant, string> = {
  [ASSOCIATION_RESULT_VARIANTS.pending]:
    "border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  [ASSOCIATION_RESULT_VARIANTS.linked]:
    "border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
  [ASSOCIATION_RESULT_VARIANTS.conflict]:
    "border border-destructive/30 bg-destructive/10 text-destructive",
  [ASSOCIATION_RESULT_VARIANTS.cancelled]:
    "border border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  [ASSOCIATION_RESULT_VARIANTS.error]:
    "border border-destructive/30 bg-destructive/10 text-destructive",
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
 * Reusable association outcome card matching Figma 118 Pending / Linked / Conflict / Cancelled states.
 * Uses strict 3-size typographic scale and never renders synthetic callback simulation buttons in production.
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
      className="space-y-5"
      data-component="AssociationResult"
      data-variant={variant}
      data-testid={testId}
    >
      <div className="space-y-4 rounded-xl border border-border/80 bg-card p-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/60">
              <Image
                src={googleIcon}
                alt=""
                width={20}
                height={20}
                className="size-5 shrink-0"
              />
            </div>
            <h3 className="text-base font-semibold tracking-tight text-foreground">
              {title}
            </h3>
          </div>

          <Badge
            variant="secondary"
            className={`px-3 py-1 text-sm font-medium ${BADGE_CLASS_BY_VARIANT[variant]}`}
          >
            {badgeLabel}
          </Badge>
        </div>

        <p className="max-w-[65ch] text-sm leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant={primaryVariant}
          onClick={onPrimaryAction}
          className="h-10 px-5 text-sm font-medium transition-[background-color,border-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        >
          {primaryActionLabel}
        </Button>
        {secondaryActionLabel && onSecondaryAction ? (
          <Button
            type="button"
            variant="outline"
            onClick={onSecondaryAction}
            className="h-10 px-5 text-sm font-medium transition-[background-color,border-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          >
            {secondaryActionLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
