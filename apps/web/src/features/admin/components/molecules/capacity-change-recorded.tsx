"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import type { CapacityChangeReceipt } from "../../types/admin-capacity.types";

type CapacityChangeRecordedProps = {
  receipt: CapacityChangeReceipt;
  onBack: () => void;
};

/**
 * Business purpose: Tell the operator the server accepted the change and what it recorded, so the outcome is never ambiguous.
 * Business rules:
 * - Only rendered after the API acknowledged the change; it states previous value, new value and the reservations left untouched.
 * Execution flow:
 * 1. Move focus to the heading. 2. Render the receipt. 3. Offer a way back to the editable capacity view.
 * Failure cases:
 * - None; failed changes never reach this component.
 * Side effects:
 * - Calls onBack only.
 */
export function CapacityChangeRecorded({
  receipt,
  onBack,
}: CapacityChangeRecordedProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  return (
    <div data-component="CapacityChangeRecorded" className="space-y-4">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="text-xl font-semibold outline-none"
      >
        {resolveAppMessage("pages.admin.capacity.recorded.title")}
      </h2>
      <p className="text-base">
        {formatAppMessage("pages.admin.capacity.recorded.body", {
          previous: receipt.previous.toLocaleString(appLocale),
          next: receipt.next.toLocaleString(appLocale),
          active: receipt.active.toLocaleString(appLocale),
        })}
      </p>
      <p className="text-sm text-muted-foreground">
        {resolveAppMessage("pages.admin.capacity.recorded.history")}
      </p>
      <Button type="button" onClick={onBack}>
        {resolveAppMessage("pages.admin.capacity.recorded.back")}
      </Button>
    </div>
  );
}
