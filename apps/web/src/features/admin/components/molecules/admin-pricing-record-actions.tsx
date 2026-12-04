"use client";
import { CopyIcon, EyeIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { resolveAppMessage } from "@/lib/i18n";
import type { PricingDetailTarget } from "../../types/admin-pricing.types";

// Every pricing record uses the same inspect/copy affordances; completion comes from the page's awaited clipboard result.
export function AdminPricingRecordActions({
  kind,
  id,
  copiedId,
  onInspect,
  onCopyId,
}: {
  kind: PricingDetailTarget["kind"];
  id?: string | null;
  copiedId?: string | null;
  onInspect: () => void;
  onCopyId?: (id: string) => void;
}) {
  const copied = !!id && copiedId === id;
  const copyLabel = resolveAppMessage(
    copied ? "pages.admin.actions.copied" : "pages.admin.pricing.labels.copyId",
  );
  return (
    <div className="flex items-center justify-end gap-1.5">
      <ActionButton
        icon={EyeIcon}
        variant="outline"
        size="sm"
        data-pricing-inspect={kind}
        onClick={onInspect}
      >
        {resolveAppMessage("pages.admin.pricing.labels.inspect")}
      </ActionButton>
      {id && onCopyId ? (
        <ActionButton
          icon={CopyIcon}
          complete={copied}
          variant="ghost"
          size="sm"
          aria-label={`${copyLabel}: ${id}`}
          onClick={() => onCopyId(id)}
        >
          {copyLabel}
        </ActionButton>
      ) : null}
    </div>
  );
}
