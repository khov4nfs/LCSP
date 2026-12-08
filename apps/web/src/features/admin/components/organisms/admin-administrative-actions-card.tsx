import * as React from "react";
import { AUTH_ACCOUNT_STATUSES } from "@lcsp/contracts/auth";
import type { MessageKey } from "@lcsp/i18n";

import { STATUS_BADGE_TONES, StatusBadge } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { resolveAppMessage } from "@/lib/i18n";
import type { AdminAdministrativeActionsCardProps } from "@/features/admin/types/admin.types";

/**
 * Business purpose: Render status-aware Suspend and Restore actions for an admin-viewed user account.
 * Business rules:
 * - Displays both "Suspend account" and "Restore account" aligned to Figma Frame 46 (1697:4575).
 * - Disables "Suspend account" when already suspended, and disables "Restore account" when active.
 * - Disables all transitions when account version metadata is missing (protected/unmanaged).
 * Execution flow:
 * 1. Evaluate account status and version eligibility.
 * 2. Render StatusBadge and side-by-side Suspend/Restore action buttons.
 * Failure cases:
 * - Missing version disables both buttons safely.
 * Side effects:
 * - Triggers parent confirmation modal callbacks without mutating local state.
 */
export function AdminAdministrativeActionsCard({
  user,
  onOpenSuspendModal,
  onRestore,
  isRestoring = false,
}: AdminAdministrativeActionsCardProps) {
  const cardTitle = resolveAppMessage(
    "pages.admin.userDetail.administrativeActionsCard.title" as MessageKey,
  );
  const accountAccessLabel = resolveAppMessage(
    "pages.admin.userDetail.administrativeActionsCard.accountAccessLabel" as MessageKey,
  );
  const activeAccessCopy = resolveAppMessage(
    "pages.admin.userDetail.administrativeActionsCard.activeAccessCopy" as MessageKey,
  );
  const suspendedAccessCopy = resolveAppMessage(
    "pages.admin.userDetail.administrativeActionsCard.suspendedAccessCopy" as MessageKey,
  );
  const suspendAccountLabel = resolveAppMessage(
    "pages.admin.userDetail.administrativeActionsCard.suspendAccount" as MessageKey,
  );
  const restoreLabel = resolveAppMessage(
    (isRestoring
      ? "pages.accountLifecycle.restoring"
      : "pages.admin.suspendModal.confirmRestore") as MessageKey,
  );

  const isSuspended = user.status === AUTH_ACCOUNT_STATUSES.suspended;
  const cannotManage = user.version === undefined;

  return (
    <div
      data-figma-node="1697:4575"
      data-figma-name="Administrative controls"
      className="flex min-h-64 w-full flex-col justify-between rounded-2xl border border-border bg-card p-5 shadow-xs"
    >
      <div>
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          {cardTitle}
        </h2>

        <div className="mt-5 flex items-center justify-between rounded-xl border border-border/70 bg-muted/30 px-3.5 py-2.5">
          <span className="text-sm font-medium text-muted-foreground">
            {accountAccessLabel}
          </span>
          <StatusBadge
            tone={
              isSuspended
                ? STATUS_BADGE_TONES.danger
                : STATUS_BADGE_TONES.success
            }
            // Match the canonical SCREAMING_SNAKE_CASE status keys in pages.admin.usersList.statuses
            // so the badge resolves translated text instead of falling back to the raw key.
            label={resolveAppMessage(
              isSuspended
                ? "pages.admin.usersList.statuses.SUSPENDED"
                : "pages.admin.usersList.statuses.ACTIVE",
            )}
            showDot
          />
        </div>

        <p className="mt-3.5 text-sm leading-relaxed text-muted-foreground">
          {isSuspended ? suspendedAccessCopy : activeAccessCopy}
        </p>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-border pt-4">
        <Button
          type="button"
          variant="destructive"
          size="sm"
          onClick={onOpenSuspendModal}
          disabled={cannotManage || isSuspended || isRestoring}
          className="h-9 px-4 text-sm font-medium shadow-xs"
        >
          {suspendAccountLabel}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void onRestore?.();
          }}
          disabled={cannotManage || !isSuspended || isRestoring || !onRestore}
          className="h-9 px-4 text-sm font-medium shadow-xs"
        >
          {restoreLabel}
          {isRestoring ? <Spinner data-icon="inline-end" aria-hidden="true" /> : null}
        </Button>
      </div>
    </div>
  );
}
