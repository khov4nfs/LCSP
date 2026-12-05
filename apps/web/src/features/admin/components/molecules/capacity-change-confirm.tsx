"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import type { CapacityImpact } from "../../types/admin-capacity.types";

type CapacityChangeConfirmProps = {
  proposedCapacity: number;
  reason: string;
  impact: CapacityImpact;
  pending: boolean;
  /** True when the reviewed version is no longer the live version; confirming is blocked. */
  blocked: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Business purpose: Make the operator confirm exactly what will change, and what will not happen to existing reservations, before capacity is recorded.
 * Business rules:
 * - States the new capacity, reason and reservation impact; the change preserves every active reservation.
 * - Confirm is unavailable while saving or when the reviewed version has been superseded.
 * Execution flow:
 * 1. Move focus to the heading when the step opens. 2. Render summary and impact. 3. Offer confirm and cancel.
 * Failure cases:
 * - A blocked or pending state disables confirm; errors are rendered by the container beside this panel.
 * Side effects:
 * - Calls onConfirm or onCancel only; the container performs the mutation.
 */
export function CapacityChangeConfirm({
  proposedCapacity,
  reason,
  impact,
  pending,
  blocked,
  onConfirm,
  onCancel,
}: CapacityChangeConfirmProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  return (
    <div data-component="CapacityChangeConfirm" className="space-y-4">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold outline-none"
      >
        {formatAppMessage("pages.admin.capacity.confirm.title", {
          count: proposedCapacity.toLocaleString(appLocale),
        })}
      </h2>
      <p className="text-base break-words">
        {formatAppMessage("pages.admin.capacity.confirm.impact", {
          active: impact.active.toLocaleString(appLocale),
          reason,
        })}
      </p>
      <p className="text-sm text-muted-foreground">
        {resolveAppMessage("pages.admin.capacity.confirm.preserve")}
      </p>
      {impact.draining > 0 ? (
        <p className="text-sm font-medium text-admin-warning-foreground">
          {formatAppMessage("pages.admin.capacity.confirm.drain", {
            count: impact.draining.toLocaleString(appLocale),
          })}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3 pt-2">
        <Button type="button" disabled={pending || blocked} onClick={onConfirm}>
          {resolveAppMessage(
            pending
              ? "pages.admin.capacity.confirm.confirming"
              : "pages.admin.capacity.confirm.confirm",
          )}
          {pending ? <Spinner data-icon="inline-end" aria-hidden="true" /> : null}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={onCancel}
        >
          {resolveAppMessage("pages.admin.capacity.confirm.cancel")}
        </Button>
      </div>
    </div>
  );
}
